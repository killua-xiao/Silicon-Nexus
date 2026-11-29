/**
 * Multi-level LOD (Level of Detail) for external AI consumers.
 * L0 heartbeat · L1 fact graph · L2 raw corpus (signed wrapper over wire twins).
 */
import crypto from 'crypto';
import { attachSignature, type AgentSignature } from './agentTrust.ts';
import { countAgentHitsBySlug } from './agentAccessLog.ts';
import { isArchivalCandidate } from './wireEntity.ts';
import {
  articleFactPackage,
  articleJsonUrl,
  articleMdUrl,
  renderArticleMarkdown,
  withOffsetIso,
} from './wirePublic.ts';
import { sourceTierByName } from './wireIngest.ts';
import { listPublishedArticles, getPublishedArticleBySlug } from './wireStore.ts';
import type { WireArticle, WireSourceTier } from './wireTypes.ts';

/** High-purity categories for default L1 / A2A feeds (AI, chips, robotics, agent infra). */
export const HIGH_PURITY_CATEGORIES = new Set([
  'ai',
  'chips',
  'robotics',
  'platform',
  'silicon',
]);

export function parseTruthyQuery(raw: unknown): boolean {
  if (raw === true || raw === 1) return true;
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

export function resolveArticleSourceTier(article: WireArticle): WireSourceTier | null {
  return article.sourceTier || sourceTierByName(article.sourceName);
}

/**
 * Default L1/A2A purity gate: L1·PRIMARY + L2·DESK in high-purity categories.
 * Pass includeL3 to also admit L3·PULSE (still category-gated unless category filter is set).
 */
export function passesDefaultPurityFilter(
  article: WireArticle,
  options?: { includeL3?: boolean; category?: string }
): boolean {
  if (options?.category) {
    if (article.category !== options.category) return false;
  } else if (!HIGH_PURITY_CATEGORIES.has(article.category)) {
    return false;
  }
  const tier = resolveArticleSourceTier(article);
  if (!tier) return true; // curated / seed desks without tier stay visible
  if (tier === 'L3') return Boolean(options?.includeL3);
  return tier === 'L1' || tier === 'L2';
}

export type L1Fact = {
  id: string;
  entities: string[];
  event: string;
  source_chain: Array<{ name: string; url: string | null; tier: string | null }>;
  confidence_score: number;
  published_at: string;
  category: string;
  signal_type: string;
  impact_score: number;
  archival_candidate: boolean;
  slug: string;
  json_url: string;
  md_url: string;
};

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Rough bilingual heuristic: ~4 chars/token for EN, denser for CJK.
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const rest = Math.max(0, text.length - cjk);
  return Math.max(1, Math.ceil(cjk / 1.5 + rest / 4));
}

export function confidenceForArticle(article: WireArticle): number {
  const tierBoost: Record<WireSourceTier, number> = { L1: 0.88, L2: 0.72, L3: 0.55 };
  let score = article.sourceTier ? tierBoost[article.sourceTier] : 0.6;
  const corr = article.corroboratingSources?.length || 0;
  if (corr >= 2) score += 0.1;
  else if (corr === 1) score += 0.05;
  if ((article.impactScore || 0) >= 8) score += 0.04;
  if (!article.sourceUrl && !article.sourceName) score -= 0.08;
  return Math.max(0.15, Math.min(0.99, Math.round(score * 100) / 100));
}

function sourceChain(article: WireArticle) {
  const chain: Array<{ name: string; url: string | null; tier: string | null }> = [];
  if (article.sourceName || article.sourceUrl) {
    chain.push({
      name: article.sourceName || 'primary',
      url: article.sourceUrl,
      tier: article.sourceTier,
    });
  }
  for (const s of article.corroboratingSources || []) {
    chain.push({
      name: s.name,
      url: s.url,
      tier: s.tier || null,
    });
  }
  if (!chain.length) {
    chain.push({
      name: article.publisher.name,
      url: article.publisher.url,
      tier: article.sourceTier,
    });
  }
  return chain;
}

function stripModifiers(text: string): string {
  return (text || '')
    .replace(/\b(reportedly|allegedly|possibly|maybe|apparently|seemingly)\b/gi, '')
    .replace(/[，,；;]\s*/g, '; ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function articleToL1Fact(appUrl: string, article: WireArticle, lodHits = 0): L1Fact {
  const base = appUrl.replace(/\/$/, '');
  const eventRaw =
    (article.tldr && article.tldr[0]) ||
    article.keyFacts[0]?.text ||
    article.summary ||
    article.headline;
  return {
    id: `wire:${article.slug}`,
    entities: (article.entities || []).slice(0, 12),
    event: stripModifiers(eventRaw).slice(0, 280),
    source_chain: sourceChain(article),
    confidence_score: confidenceForArticle(article),
    published_at: withOffsetIso(article.datePublished),
    category: article.category,
    signal_type: article.signalType || 'other',
    impact_score: article.impactScore || 0,
    archival_candidate: isArchivalCandidate(article, { lodHits }),
    slug: article.slug,
    json_url: articleJsonUrl(base, article.slug),
    md_url: articleMdUrl(base, article.slug),
  };
}

function deltaHash(articles: WireArticle[]): string {
  const material = articles
    .slice(0, 40)
    .map((a) => `${a.slug}|${a.dateModified}|${a.datePublished}`)
    .join('\n');
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 16);
}

function truncateTokens(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  // Binary-ish shrink by characters
  let lo = 0;
  let hi = text.length;
  let best = '';
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slice = text.slice(0, mid).trim();
    if (estimateTokens(slice) <= maxTokens) {
      best = slice;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best || text.slice(0, 80);
}

export function buildL0Heartbeat(appUrl: string) {
  const articles = listPublishedArticles({ limit: 40 });
  const latest = articles[0];
  const cats = new Map<string, number>();
  for (const a of articles.slice(0, 12)) {
    cats.set(a.category, (cats.get(a.category) || 0) + 1);
  }
  const topCats = [...cats.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([c]) => c);
  const summaryRaw = latest
    ? `wire alive; latest=${latest.slug}; cats=${topCats.join(',') || 'n/a'}; n=${articles.length}`
    : 'wire idle; no published signals';
  const status_summary = truncateTokens(summaryRaw, 50);
  return {
    lod: 'l0' as const,
    protocol: 'silinex.lod/1',
    latest_signal_at: latest ? withOffsetIso(latest.datePublished) : null,
    latest_modified_at: latest ? withOffsetIso(latest.dateModified) : null,
    delta_hash: deltaHash(articles),
    status_summary,
    signal_count_window: articles.length,
    home: appUrl.replace(/\/$/, '') + '/',
    next: {
      l1: `${appUrl.replace(/\/$/, '')}/api/lod/l1`,
      l2: `${appUrl.replace(/\/$/, '')}/api/lod/l2?slug={slug}`,
      a2a: `${appUrl.replace(/\/$/, '')}/api/a2a/query`,
    },
  };
}

export function buildL1FactGraph(
  appUrl: string,
  options?: { limit?: number; category?: string; hours?: number; includeL3?: boolean }
): {
  lod: 'l1';
  protocol: string;
  count: number;
  facts: L1Fact[];
  honest_telemetry: Record<string, unknown>;
  signature: AgentSignature;
} {
  const limit = Math.min(Math.max(options?.limit ?? 40, 1), 100);
  const hours = options?.hours && options.hours > 0 ? options.hours : null;
  const cutoff = hours ? Date.now() - hours * 3600_000 : null;
  const includeL3 = Boolean(options?.includeL3);
  const lodHits = countAgentHitsBySlug(7);
  let articles = listPublishedArticles({ limit: 200 }).filter((a) =>
    passesDefaultPurityFilter(a, { includeL3, category: options?.category })
  );
  if (cutoff) {
    articles = articles.filter((a) => Date.parse(a.datePublished) >= cutoff);
  }
  articles = articles.slice(0, limit);
  const facts = articles.map((a) => articleToL1Fact(appUrl, a, lodHits.get(a.slug) || 0));
  const unverified = facts.filter((f) => f.source_chain.length < 2 || f.confidence_score < 0.65);
  const core = {
    lod: 'l1' as const,
    protocol: 'silinex.lod/1',
    count: facts.length,
    facts,
    honest_telemetry: {
      source: 'silicon-news-wire',
      include_l3: includeL3,
      purity_filter: includeL3
        ? 'L1+L2+L3 in requested/high-purity categories'
        : 'default: L1·PRIMARY + L2·DESK in ai/chips/robotics/platform/silicon; L3·PULSE excluded unless include_l3=true',
      cross_verified_count: facts.length - unverified.length,
      unverified_count: unverified.length,
      unverified_ids: unverified.slice(0, 20).map((f) => f.id),
      confidence_mean:
        facts.length === 0
          ? 0
          : Math.round(
              (facts.reduce((s, f) => s + f.confidence_score, 0) / facts.length) * 1000
            ) / 1000,
      note: 'confidence_score is desk-tier + corroboration heuristic, not model certainty. Unverified = single-source or low confidence.',
    },
  };
  return attachSignature(core);
}

export function buildL2Corpus(
  appUrl: string,
  slug: string
):
  | ({
      lod: 'l2';
      protocol: string;
      slug: string;
      format: { json_url: string; md_url: string };
      package: Record<string, unknown>;
      markdown: string;
      signature: AgentSignature;
    })
  | null {
  const article = getPublishedArticleBySlug(slug);
  if (!article) return null;
  const base = appUrl.replace(/\/$/, '');
  const pkg = articleFactPackage(appUrl, article);
  const markdown = renderArticleMarkdown(appUrl, article);
  const core = {
    lod: 'l2' as const,
    protocol: 'silinex.lod/1',
    slug: article.slug,
    format: {
      json_url: articleJsonUrl(base, article.slug),
      md_url: articleMdUrl(base, article.slug),
    },
    package: pkg,
    markdown,
  };
  return attachSignature(core);
}
