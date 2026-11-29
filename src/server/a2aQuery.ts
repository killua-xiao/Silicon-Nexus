/**
 * A2A intent negotiation — keyword/tag/time weighted retrieval + token budget.
 * Optional LLM compress hook reserved via setA2ACompressHook.
 */
import { attachSignature, type AgentSignature } from './agentTrust.ts';
import { countAgentHitsBySlug } from './agentAccessLog.ts';
import {
  articleToL1Fact,
  buildL2Corpus,
  estimateTokens,
  parseTruthyQuery,
  passesDefaultPurityFilter,
  type L1Fact,
} from './lod.ts';
import { listPublishedArticles, searchPublishedArticles } from './wireStore.ts';
import { isWireCategorySlug, type WireArticle } from './wireTypes.ts';

export type A2AQueryInput = {
  intent?: string;
  categories?: string[];
  hours?: number;
  max_tokens?: number;
  lod?: 'l0' | 'l1' | 'l2' | string;
  limit?: number;
  /** When true, admit L3·PULSE desks. Default false. */
  include_l3?: boolean | string | number;
};

export type A2ACompressHook = (
  facts: L1Fact[],
  maxTokens: number,
  intent: string
) => L1Fact[] | Promise<L1Fact[]>;

let compressHook: A2ACompressHook | null = null;

/** Pluggable LLM summary/compress hook. Default is identity (no LLM). */
export function setA2ACompressHook(hook: A2ACompressHook | null): void {
  compressHook = hook;
}

export function getA2ACompressHook(): A2ACompressHook | null {
  return compressHook;
}

function tokenizeIntent(intent: string): string[] {
  return intent
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff+]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 24);
}

function scoreArticle(article: WireArticle, tokens: string[], categories: Set<string>): number {
  let score = 0;
  const hay = [
    article.headline,
    article.summary,
    article.category,
    article.signalType,
    ...(article.entities || []),
    ...(article.tldr || []),
    ...(article.keyFacts || []).map((f) => f.text),
  ]
    .join(' ')
    .toLowerCase();

  for (const t of tokens) {
    if (hay.includes(t)) score += 3;
    if ((article.entities || []).some((e) => e.toLowerCase().includes(t))) score += 4;
    if (article.category === t) score += 5;
    if (article.signalType === t) score += 2;
  }
  if (categories.size && categories.has(article.category)) score += 8;
  // Recency + impact
  const ageH = Math.max(0, (Date.now() - Date.parse(article.datePublished)) / 3600_000);
  score += Math.max(0, 6 - ageH / 24);
  score += (article.impactScore || 0) * 0.4;
  if (article.corroboratingSources?.length) score += article.corroboratingSources.length;
  return score;
}

function trimFactsToBudget(facts: L1Fact[], maxTokens: number): { facts: L1Fact[]; tokens: number } {
  const kept: L1Fact[] = [];
  let used = estimateTokens('"facts":[]');
  for (const fact of facts) {
    const cost = estimateTokens(JSON.stringify(fact));
    if (kept.length && used + cost > maxTokens) break;
    if (!kept.length && cost > maxTokens) {
      // Always return at least a stub event truncated
      kept.push({
        ...fact,
        event: fact.event.slice(0, Math.max(40, Math.floor(maxTokens * 2))),
      });
      used += estimateTokens(JSON.stringify(kept[0]));
      break;
    }
    kept.push(fact);
    used += cost;
  }
  return { facts: kept, tokens: used };
}

export async function executeA2AQuery(
  appUrl: string,
  input: A2AQueryInput
): Promise<Record<string, unknown> & { signature: AgentSignature }> {
  const intent = String(input.intent || '').trim();
  const lod = String(input.lod || 'l1').toLowerCase();
  const maxTokens = Math.min(Math.max(Number(input.max_tokens) || 800, 80), 8000);
  const hours = Number(input.hours);
  const cutoff =
    Number.isFinite(hours) && hours > 0 ? Date.now() - hours * 3600_000 : null;
  const categories = new Set(
    (input.categories || [])
      .map((c) => String(c || '').trim().toLowerCase())
      .filter((c) => isWireCategorySlug(c))
  );
  const limit = Math.min(Math.max(Number(input.limit) || 30, 1), 80);
  const tokens = tokenizeIntent(intent);
  const includeL3 = parseTruthyQuery(input.include_l3);
  const lodHits = countAgentHitsBySlug(7);

  let pool: WireArticle[] = [];
  if (intent && tokens.length) {
    const searchHits = searchPublishedArticles(intent, Math.min(limit, 20));
    const recent = listPublishedArticles({ limit: 120 });
    const byId = new Map<string, WireArticle>();
    for (const a of [...searchHits, ...recent]) byId.set(a.id, a);
    pool = [...byId.values()];
  } else {
    pool = listPublishedArticles({ limit: 120 });
  }

  if (categories.size) {
    pool = pool.filter((a) => categories.has(a.category));
  }
  // Default: L1/L2 high-purity only. Caller categories still drop L3 unless include_l3.
  pool = pool.filter((a) =>
    passesDefaultPurityFilter(a, {
      includeL3,
      category: categories.size ? a.category : undefined,
    })
  );
  if (cutoff) {
    pool = pool.filter((a) => Date.parse(a.datePublished) >= cutoff);
  }

  const ranked = pool
    .map((a) => ({ article: a, score: scoreArticle(a, tokens, categories) }))
    .filter((r) => (tokens.length || categories.size ? r.score > 0 : true))
    .sort((a, b) => b.score - a.score || Date.parse(b.article.datePublished) - Date.parse(a.article.datePublished))
    .slice(0, limit);

  let facts = ranked.map((r) =>
    articleToL1Fact(appUrl, r.article, lodHits.get(r.article.slug) || 0)
  );

  if (compressHook) {
    try {
      facts = await compressHook(facts, maxTokens, intent);
    } catch {
      // fall through to deterministic trim
    }
  }

  const trimmed = trimFactsToBudget(facts, Math.max(60, maxTokens - 120));
  facts = trimmed.facts;

  const unverified = facts.filter((f) => f.source_chain.length < 2 || f.confidence_score < 0.65);

  let l2: unknown = undefined;
  if (lod === 'l2' && facts[0]) {
    l2 = buildL2Corpus(appUrl, facts[0].slug);
  }

  const core: Record<string, unknown> = {
    protocol: 'silinex.a2a/1',
    intent: intent || null,
    lod,
    matched: facts.length,
    tokens_used: trimmed.tokens,
    max_tokens: maxTokens,
    results: lod === 'l2' && l2 ? [l2] : facts,
    honest_telemetry: {
      ranking: 'keyword+category+recency+impact (no LLM unless compress hook set)',
      compress_hook: Boolean(compressHook),
      include_l3: includeL3,
      purity_filter: includeL3
        ? 'L3·PULSE admitted'
        : 'default excludes L3·PULSE; high-purity categories unless categories[] set',
      source_chain_present: facts.every((f) => f.source_chain.length > 0),
      cross_verified_count: facts.length - unverified.length,
      unverified_count: unverified.length,
      unverified_ids: unverified.map((f) => f.id),
      confidence_min: facts.length ? Math.min(...facts.map((f) => f.confidence_score)) : null,
      confidence_max: facts.length ? Math.max(...facts.map((f) => f.confidence_score)) : null,
      note: 'Items with unverified_count>0 lack multi-source corroboration or sit below confidence 0.65.',
    },
  };

  return attachSignature(core);
}
