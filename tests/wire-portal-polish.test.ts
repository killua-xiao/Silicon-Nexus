import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { sanitizeWireSlug, latinSlugTokens } from '../src/server/wireBrief.ts';
import { containsHan, localizeWireArticle } from '../src/server/wireLocalize.ts';
import { classifyCategory, isConsumerGamingPromo } from '../src/server/wireIngest.ts';
import {
  cleanWireHeadline,
  isDeepDispatchCandidate,
  isPlaceholderSummary,
  partitionHomeColumns,
  pickFeaturedDispatch,
  previewTakeaways,
  renderHomePortal,
  FEATURED_RECENCY_DAYS,
} from '../src/server/wirePortalUi.ts';
import type { WireArticle, WireObservations } from '../src/server/wireTypes.ts';
import { WIRE_OBSERVATION_NOTE } from '../src/server/wireTypes.ts';

type FakeArticlePartial = Partial<Omit<WireArticle, 'observations'>> &
  Pick<WireArticle, 'slug' | 'headline'> & { observations?: Partial<WireObservations> };

function fakeArticle(partial: FakeArticlePartial): WireArticle {
  return {
    id: partial.id || `id-${partial.slug}`,
    publisherId: 'pub',
    publisher: {
      id: 'pub',
      slug: 'silicon-nexus',
      name: 'Silicon Nexus',
      url: 'https://silinex.xyz/',
      description: '',
      createdAt: '',
      updatedAt: '',
    },
    slug: partial.slug,
    headline: partial.headline,
    summary: partial.summary || 'English summary with enough substance for featured dispatch selection.',
    bodyMd: partial.bodyMd || '## Wire brief\n\nEnglish body.',
    keyFacts: partial.keyFacts || [{ id: '1', text: 'Fact one' }],
    headlineZh: partial.headlineZh || '',
    summaryZh: partial.summaryZh || '',
    bodyMdZh: partial.bodyMdZh || '',
    keyFactsZh: partial.keyFactsZh || [],
    category: partial.category || 'robotics',
    authorName: partial.authorName || 'Silicon Nexus',
    authorType: 'Organization',
    authorUrl: partial.authorUrl || null,
    status: 'published',
    datePublished: partial.datePublished || '2026-11-08T12:00:00+08:00',
    dateModified: partial.dateModified || '2026-11-08T12:00:00+08:00',
    imageUrl: null,
    language: partial.language || 'en',
    sourceUrl: partial.sourceUrl ?? null,
    sourceName: partial.sourceName ?? null,
    externalId: partial.externalId ?? null,
    tldr: partial.tldr || [],
    tldrZh: partial.tldrZh || [],
    briefBody: partial.briefBody || '',
    briefBodyZh: partial.briefBodyZh || '',
    entities: partial.entities || [],
    signalType: partial.signalType || 'other',
    impactScore: partial.impactScore ?? 0,
    keyMetrics: partial.keyMetrics || [],
    sourceTier: partial.sourceTier ?? null,
    corroboratingSources: partial.corroboratingSources || [],
    createdAt: '',
    updatedAt: '',
    observations: partial.observations
      ? { human: 0, bot: 0, crawlers: [], note: WIRE_OBSERVATION_NOTE, lastSeenAt: null, ...partial.observations }
      : {
          human: 0,
          bot: 0,
          crawlers: [],
          lastSeenAt: null,
          note: WIRE_OBSERVATION_NOTE,
        },
  };
}

describe('wire portal polish', () => {
  test('slug sanitize collapses hyphen runs and prefers latin tokens', () => {
    assert.equal(sanitizeWireSlug('longcat-2-5---1-6'), 'longcat-2-5-1-6');
    assert.deepEqual(latinSlugTokens('LongCat 2.5 发布 1.6 升级'), ['longcat', '2', '5', '1', '6']);
    const tokens = latinSlugTokens('何小鹏：希望小鹏明年能成为第一个在欧洲上线智能辅助驾驶的中国品牌');
    assert.equal(tokens.length, 0);
  });

  test('preview takeaways drop summary duplicates', () => {
    const summary = 'Researchers released a public robotics benchmark.';
    const facts = [
      { text: summary },
      { text: 'Includes success rates and failure logs.' },
      { text: 'Teams compare agents under one protocol.' },
    ];
    const out = previewTakeaways(summary, facts, {
      category: 'robotics',
      sourceName: 'MIT Technology Review',
      datePublished: '2026-11-09T00:00:00+00:00',
    });
    assert.equal(out.length, 2);
    assert.ok(!out.some((t) => t === summary));
  });

  test('preview takeaways drop source-desk boilerplate instead of inventing meta bullets', () => {
    const summary =
      'According to public reporting via Ars Technica, researcher finds 35,000 Grok Build apps wide open.';
    const facts = [
      { text: summary },
      { text: 'Source desk: Ars Technica. This is an original brief, not a verbatim reprint.' },
      { text: 'Full wording and context remain on the origin page.' },
    ];
    const out = previewTakeaways(summary, facts, {
      category: 'ai',
      sourceName: 'Ars Technica',
      datePublished: '2026-11-11T00:00:00+00:00',
    });
    assert.equal(out.length, 0);
    assert.ok(!out.some((t) => /Source desk:/i.test(t)));
  });

  test('cleanWireHeadline strips SpaceXSI artifact', () => {
    assert.equal(
      cleanWireHeadline('Grok Build leaks confidential info, some belonging to SpaceXSI'),
      'Grok Build leaks confidential info, some belonging to SpaceX'
    );
  });

  test('partitionHomeColumns dedupes live feed from deep and excludes placeholders from deep', () => {
    const nowMs = Date.parse('2026-11-13T06:00:00+08:00');
    const hero = fakeArticle({
      slug: 'hero-piece',
      headline: 'Hero',
      summary: 'Hero summary with enough substance for the lead slot.',
      category: 'ai',
      sourceName: 'Ars Technica',
      datePublished: '2026-11-12T20:00:00+08:00',
      impactScore: 9,
      observations: { human: 20, bot: 10, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const deepSource = fakeArticle({
      slug: 'openai-deep',
      headline: 'OpenAI shipping note',
      summary: 'According to public reporting via OpenAI News, teams ship product agents in days.',
      category: 'ai',
      sourceName: 'OpenAI News',
      datePublished: '2026-11-13T04:00:00+08:00',
      impactScore: 4,
      observations: { human: 4, bot: 2, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const placeholder = fakeArticle({
      slug: 'ithome-flash',
      headline: 'Cisco earnings flash',
      summary:
        'Paraphrased Silicon News Wire brief filed from IT Home. Open the Chinese edition (?lang=zh) for the full editorial rewrite.',
      category: 'ai',
      sourceName: 'IT Home',
      datePublished: '2026-11-13T05:11:00+08:00',
    });
    const arch = fakeArticle({
      slug: 'how-to-cite-a-wire-dispatch',
      headline: 'How to cite a wire dispatch',
      summary: 'Canonical HTML at /wire/{slug}.',
      category: 'wire',
      datePublished: '2026-10-30T12:00:00+08:00',
    });
    const part = partitionHomeColumns([hero, deepSource, placeholder, arch], nowMs);
    assert.equal(part.lead?.slug, 'hero-piece');
    assert.ok(part.deepDispatches.some((a) => a.slug === 'openai-deep'));
    assert.ok(!part.deepDispatches.some((a) => a.slug === 'ithome-flash'));
    assert.ok(part.liveFeed.some((a) => a.slug === 'ithome-flash'));
    assert.ok(!part.liveFeed.some((a) => a.slug === 'openai-deep'));
    assert.ok(!part.liveFeed.some((a) => a.slug === 'hero-piece'));
    assert.ok(part.specs.some((a) => a.slug === 'how-to-cite-a-wire-dispatch'));
    assert.equal(isPlaceholderSummary(placeholder.summary), true);
    assert.equal(isDeepDispatchCandidate(placeholder, nowMs), false);
  });

  test('renderHomePortal shows hero summary, architecture specs, and collapsed previews', () => {
    const nowMs = Date.now();
    const hoursAgo = (h: number) => new Date(nowMs - h * 3600000).toISOString();
    const daysAgo = (d: number) => new Date(nowMs - d * 86400000).toISOString();
    const articles = [
      fakeArticle({
        slug: 'hero-piece',
        headline: 'Grok Build coding agent leaks oodles of confidential info, some belonging to SpaceXSI',
        summary:
          'According to public reporting via Ars Technica, researcher finds 35,000 Grok Build apps wide open.',
        keyFacts: [
          {
            id: '1',
            text: 'According to public reporting via Ars Technica, researcher finds 35,000 Grok Build apps wide open.',
          },
          {
            id: '2',
            text: 'Source desk: Ars Technica. This is an original brief, not a verbatim reprint.',
          },
          { id: '3', text: 'Full wording and context remain on the origin page.' },
        ],
        category: 'ai',
        sourceName: 'Ars Technica',
        datePublished: hoursAgo(6),
        impactScore: 9,
        observations: { human: 26, bot: 12, crawlers: [], note: WIRE_OBSERVATION_NOTE },
      }),
      fakeArticle({
        slug: 'openai-deep',
        headline: 'How Amplitude ships with OpenAI',
        summary: 'According to public reporting via OpenAI News, Wave ships product improvements in 1–2 days.',
        category: 'ai',
        sourceName: 'OpenAI News',
        datePublished: hoursAgo(20),
        impactScore: 4,
      }),
      fakeArticle({
        slug: 'how-to-cite-a-wire-dispatch',
        headline: 'How to cite a wire dispatch',
        summary: 'Canonical HTML at /wire/{slug}.',
        category: 'wire',
        datePublished: daysAgo(20),
      }),
    ];
    const html = renderHomePortal({
      appUrl: 'https://silinex.xyz',
      articles,
      locale: 'en',
      observations: { human: 26, bot: 12 },
    });
    assert.match(html, /class="hero-lede"/);
    assert.match(
      html,
      /According to public reporting via Ars Technica, researcher finds 35,000 Grok Build apps wide open/
    );
    assert.match(html, /class="hero-footnote"/);
    assert.match(html, /Source desk: Ars Technica · Original brief/);
    assert.match(html, /belonging to SpaceX</);
    assert.doesNotMatch(html, /SpaceXSI/);
    assert.match(html, /Architecture Specs/);
    assert.match(html, /How to cite a wire dispatch/);
    assert.match(html, /href="\/llms\.txt"/);
    assert.match(html, /inline-preview"[^>]*\bhidden\b/);
    assert.match(html, /class="req-bar"/);
    // Live and deep must not share the same first headline.
    const liveIdx = html.indexOf('Live Wire Feed');
    const deepIdx = html.indexOf('Deep Dispatches');
    assert.ok(liveIdx > 0 && deepIdx > liveIdx);
  });

  test('consumer gaming promos do not classify as Chips or AI', () => {
    assert.equal(
      isConsumerGamingPromo(
        "Shenyang puzzle game 'Hope in the City' released on Steam",
        'Launch special on Steam, join XGP on the first day'
      ),
      true
    );
    assert.equal(
      classifyCategory(
        "Shenyang puzzle game 'Hope in the City' released on Steam",
        'Launch special on Steam, join XGP on the first day',
        'frontier'
      ),
      'frontier'
    );
    assert.equal(
      classifyCategory(
        'Lenovo Legion announces customized Y700 tablet for Where Winds Meet',
        'Lenovo AI tablet Legion Y700 game collaboration',
        'frontier'
      ),
      'frontier'
    );
    assert.notEqual(
      classifyCategory(
        'Lenovo Legion announces customized Y700 tablet for Where Winds Meet',
        'Lenovo AI tablet Legion Y700 game collaboration',
        'ai'
      ),
      'ai'
    );
  });

  test('featured dispatch prefers highest impact within 48h window', () => {
    const nowMs = Date.parse('2026-11-10T12:00:00+08:00');
    const hotterOlder = fakeArticle({
      slug: 'hotter-older',
      headline: 'Hotter but slightly older',
      datePublished: '2026-11-09T12:00:00+08:00',
      impactScore: 8,
      observations: { human: 5, bot: 1, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const fresherQuieter = fakeArticle({
      slug: 'fresher-quieter',
      headline: 'Fresher but quieter',
      sourceUrl: 'https://www.ithome.com/x',
      sourceName: 'IT之家',
      externalId: 'ithome:1',
      datePublished: '2026-11-09T22:00:00+08:00',
      impactScore: 3,
      observations: { human: 1, bot: 0, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const lead = pickFeaturedDispatch([fresherQuieter, hotterOlder], nowMs);
    assert.equal(lead?.slug, 'hotter-older');
  });

  test('featured dispatch falls back to newest outside recency window', () => {
    const nowMs = Date.parse('2026-11-10T12:00:00+08:00');
    const daysOutside = FEATURED_RECENCY_DAYS + 2;
    const older = fakeArticle({
      slug: 'older-scraped',
      headline: 'Older scraped',
      sourceUrl: 'https://www.ithome.com/x',
      sourceName: 'IT之家',
      externalId: 'ithome:old',
      datePublished: new Date(nowMs - daysOutside * 24 * 60 * 60 * 1000).toISOString(),
      observations: { human: 20, bot: 5, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const newer = fakeArticle({
      slug: 'newer-scraped',
      headline: 'Newer scraped',
      sourceUrl: 'https://www.ithome.com/y',
      sourceName: 'IT之家',
      externalId: 'ithome:new',
      datePublished: new Date(nowMs - (daysOutside - 1) * 24 * 60 * 60 * 1000).toISOString(),
      observations: { human: 0, bot: 0, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const lead = pickFeaturedDispatch([older, newer], nowMs);
    assert.equal(lead?.slug, 'newer-scraped');
  });

  test('featured dispatch breaks signal ties by newer datePublished', () => {
    const nowMs = Date.parse('2026-11-10T12:00:00+08:00');
    const tiedOlder = fakeArticle({
      slug: 'tied-older',
      headline: 'Tied older',
      datePublished: '2026-11-08T10:00:00+08:00',
      observations: { human: 2, bot: 2, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const tiedNewer = fakeArticle({
      slug: 'tied-newer',
      headline: 'Tied newer',
      datePublished: '2026-11-09T10:00:00+08:00',
      observations: { human: 2, bot: 2, crawlers: [], note: WIRE_OBSERVATION_NOTE },
    });
    const lead = pickFeaturedDispatch([tiedOlder, tiedNewer], nowMs);
    assert.equal(lead?.slug, 'tied-newer');
  });

  test('English localize never returns Han-mixed fields', () => {
    const article = fakeArticle({
      slug: 'dispatch-mixed',
      headline: '何小鹏谈智驾',
      summary: 'According to public reporting via IT之家, 综合公开报道，小鹏汽车官微宣布。',
      keyFacts: [{ id: '1', text: '综合公开报道，IT之家消息。' }],
      headlineZh: '何小鹏谈智驾',
      summaryZh: '小鹏汽车官微宣布相关进展。',
      keyFactsZh: [{ id: '1', text: '小鹏汽车官微宣布相关进展。' }],
      sourceUrl: 'https://www.ithome.com/x',
      sourceName: 'IT之家',
      externalId: 'ithome:2',
      language: 'zh',
    });
    const view = localizeWireArticle(article, 'en');
    assert.equal(containsHan(view.headline), false);
    assert.equal(containsHan(view.summary), false);
    assert.ok(view.keyFacts.every((f) => !containsHan(f.text)));
    assert.doesNotMatch(view.summary, /综合公开/);
    const zh = localizeWireArticle(article, 'zh');
    assert.ok(containsHan(zh.headline) || containsHan(zh.summary));
  });
});
