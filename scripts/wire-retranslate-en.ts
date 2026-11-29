/**
 * One-shot: retranslate English-desk wire articles that have weak/pending Chinese.
 * Uses DeepSeek when DEEPSEEK_API_KEY is set. Limit via WIRE_ENRICH_LIMIT (default 20).
 *
 *   WIRE_ENRICH_LIMIT=20 npx tsx scripts/wire-retranslate-en.ts
 */
import 'dotenv/config';
import { loadPreservedState, closeStore } from '../src/server/store.ts';
import { listWireArticlesForModeration, upsertWireArticle } from '../src/server/wireStore.ts';
import { WIRE_FEED_SOURCES } from '../src/server/wireIngest.ts';
import { composeBilingualBriefs, softExtractPage } from '../src/server/wireBrief.ts';
import { evaluateWireSafety } from '../src/server/wireSafety.ts';
import { resetTranslationRuntimeState, translationChannelReady } from '../src/server/translate.ts';

function needsChineseRetranslate(bodyZh: string, headlineZh: string): boolean {
  const zh = bodyZh || '';
  const pending = /翻译通道暂繁忙|完整英文电讯见默认英文版/i.test(zh);
  const zhChars = (zh.match(/[\u4e00-\u9fff]/g) || []).length;
  const headlineHasHan = /[\u4e00-\u9fff]/.test(headlineZh || '');
  // Only burn DeepSeek on pending stubs or bodies/headlines that still look untranslated.
  // Do not use Latin-heavy ratio checks — product names (CUDA, Gemini, AWS) inflate enChars.
  return pending || zhChars < 40 || !headlineHasHan;
}

async function main() {
  loadPreservedState();
  resetTranslationRuntimeState();
  const ready = await translationChannelReady();
  console.log(`[wire:retranslate-en] channelReady=${ready}`);
  if (!ready) {
    closeStore();
    process.exit(2);
  }

  const limit = Math.min(Math.max(Number(process.env.WIRE_ENRICH_LIMIT || 20), 1), 40);
  const deskByName = new Map(WIRE_FEED_SOURCES.map((s) => [s.name, s]));
  const candidates = listWireArticlesForModeration(300)
    .filter((a) => a.sourceUrl && a.sourceName && a.externalId)
    .filter((a) => {
      const desk = deskByName.get(a.sourceName || '');
      return (desk?.language || desk?.lang) === 'en';
    })
    .filter((a) => needsChineseRetranslate(a.bodyMdZh || '', a.headlineZh || ''))
    .slice(0, limit);

  let enriched = 0;
  let skipped = 0;

  for (const article of candidates) {
    const desk = deskByName.get(article.sourceName || '');
    if (!desk) {
      skipped += 1;
      continue;
    }
    try {
      const pageExtract = await softExtractPage(article.sourceUrl!);
      const rawSummary = (article.summary || article.headline)
        .replace(/^According to public reporting via [^,]+,\s*/i, '')
        .replace(/Silicon News Wire[^.。]*[.。]?/gi, ' ')
        .trim();
      const briefs = await composeBilingualBriefs({
        title: article.headline,
        rssSummary: (rawSummary || article.headline).slice(0, 2400),
        sourceName: desk.name,
        link: article.sourceUrl!,
        sourceLang: 'en',
        pageExtract,
      });
      const post = evaluateWireSafety({
        title: `${briefs.headlineEn} ${briefs.headlineZh}`,
        summary: `${briefs.summaryEn} ${briefs.summaryZh}`,
        link: article.sourceUrl!,
        allowedHosts: desk.allowedHosts,
        topical: true,
      });
      if (post.ok === false) {
        skipped += 1;
        console.log(`skip-safety ${article.slug}`);
        continue;
      }
      const zhChars = (briefs.bodyZh.match(/[\u4e00-\u9fff]/g) || []).length;
      if (zhChars < 40) {
        skipped += 1;
        console.log(`skip-weak-zh ${article.slug} zhChars=${zhChars}`);
        continue;
      }
      upsertWireArticle({
        slug: article.slug,
        headline: briefs.headlineEn,
        summary: briefs.summaryEn,
        bodyMd: briefs.bodyEn,
        keyFacts: briefs.factsEn,
        headlineZh: briefs.headlineZh,
        summaryZh: briefs.summaryZh,
        bodyMdZh: briefs.bodyZh,
        keyFactsZh: briefs.factsZh,
        category: article.category,
        authorName: desk.name,
        authorType: 'Organization',
        authorUrl: article.sourceUrl,
        status: 'published',
        datePublished: article.datePublished,
        dateModified: new Date().toISOString().replace(/Z$/, '+00:00'),
        language: 'en',
        sourceUrl: article.sourceUrl,
        sourceName: desk.name,
        externalId: article.externalId,
        tldr: briefs.tldrEn,
        tldrZh: briefs.tldrZh,
        briefBody: briefs.briefBodyEn,
        briefBodyZh: briefs.briefBodyZh,
        entities: briefs.entities,
        signalType: briefs.signalType,
        impactScore: briefs.impactScore,
        keyMetrics: briefs.keyMetrics,
        sourceTier: desk.tier,
        corroboratingSources: article.corroboratingSources || [],
      });
      enriched += 1;
      console.log(
        `ok ${article.slug} zhChars=${zhChars} headlineZh=${briefs.headlineZh.slice(0, 48)}`
      );
    } catch (err) {
      skipped += 1;
      console.log(`err ${article.slug} ${String(err).slice(0, 160)}`);
    }
  }

  console.log(
    `[wire:retranslate-en] candidates=${candidates.length} enriched=${enriched} skipped=${skipped}`
  );
  closeStore();
}

main().catch((err) => {
  console.error(err);
  try {
    closeStore();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
