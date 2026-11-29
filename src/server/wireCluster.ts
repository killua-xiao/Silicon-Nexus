/**
 * Lightweight same-event clustering for Wire ingest.
 * Matches by title token Jaccard and/or shared entities within a time window.
 */
import type { WireArticle, WireCorroboratingSource, WireSourceTier } from './wireTypes.ts';

const STOP = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'of',
  'to',
  'in',
  'on',
  'for',
  'with',
  'from',
  'by',
  'at',
  'is',
  'are',
  'was',
  'were',
  'be',
  'as',
  'its',
  'it',
  'this',
  'that',
  'new',
  'how',
  'why',
  'what',
  'into',
  'over',
  'after',
  'about',
  'using',
  'via',
  '的',
  '了',
  '与',
  '和',
  '在',
  '是',
  '为',
  '将',
  '对',
]);

export function normalizeTitleTokens(title: string): string[] {
  const raw = (title || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff\s.-]/g, ' ')
    .replace(/[.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return [];
  const tokens: string[] = [];
  for (const part of raw.split(' ')) {
    if (!part || STOP.has(part)) continue;
    if (/^[\u4e00-\u9fff]+$/.test(part)) {
      // Character bigrams for short Chinese titles.
      if (part.length <= 2) tokens.push(part);
      else {
        for (let i = 0; i < part.length - 1; i++) tokens.push(part.slice(i, i + 2));
      }
      continue;
    }
    if (part.length < 2) continue;
    tokens.push(part);
  }
  return [...new Set(tokens)].slice(0, 48);
}

export function titleJaccard(a: string, b: string): number {
  const ta = new Set(normalizeTitleTokens(a));
  const tb = new Set(normalizeTitleTokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function sharedEntityCount(a: string[], b: string[]): number {
  if (!a?.length || !b?.length) return 0;
  const set = new Set(a.map((x) => x.toLowerCase().trim()).filter(Boolean));
  let n = 0;
  for (const x of b) {
    const k = x.toLowerCase().trim();
    if (k && set.has(k)) n += 1;
  }
  return n;
}

function withinHours(isoA: string, isoB: string, hours: number): boolean {
  const a = Date.parse(isoA);
  const b = Date.parse(isoB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= hours * 60 * 60 * 1000;
}

export type ClusterCandidate = {
  headline: string;
  headlineZh?: string;
  entities?: string[];
  datePublished: string;
  sourceUrl?: string | null;
  sourceName?: string | null;
};

/**
 * Find the best existing article that appears to cover the same event.
 * Threshold: title Jaccard ≥ 0.55, or ≥ 0.4 with ≥2 shared entities, within windowHours.
 */
export function findEventClusterMatch(
  candidate: ClusterCandidate,
  pool: WireArticle[],
  options?: { windowHours?: number }
): WireArticle | null {
  const windowHours = options?.windowHours ?? 24;
  let best: WireArticle | null = null;
  let bestScore = 0;

  for (const art of pool) {
    if (candidate.sourceUrl && art.sourceUrl && candidate.sourceUrl === art.sourceUrl) {
      return art; // exact URL — treat as same item (upsert path)
    }
    if (!withinHours(candidate.datePublished, art.datePublished, windowHours)) continue;

    const jEn = titleJaccard(candidate.headline, art.headline);
    const jZh = candidate.headlineZh
      ? Math.max(titleJaccard(candidate.headlineZh, art.headlineZh || ''), titleJaccard(candidate.headlineZh, art.headline))
      : 0;
    const j = Math.max(jEn, jZh, titleJaccard(candidate.headline, art.headlineZh || ''));
    const ents = sharedEntityCount(candidate.entities || [], art.entities || []);

    let score = 0;
    if (j >= 0.55) score = j + ents * 0.05;
    else if (j >= 0.4 && ents >= 2) score = j + ents * 0.08;
    else if (ents >= 3 && j >= 0.28) score = j + ents * 0.1;
    else continue;

    if (score > bestScore) {
      bestScore = score;
      best = art;
    }
  }
  return best;
}

export function mergeCorroboratingSources(
  existing: WireCorroboratingSource[],
  next: WireCorroboratingSource
): WireCorroboratingSource[] {
  const out = [...(existing || [])];
  const key = `${(next.name || '').toLowerCase()}|${(next.url || '').toLowerCase()}`;
  if (
    out.some(
      (s) => `${(s.name || '').toLowerCase()}|${(s.url || '').toLowerCase()}` === key
    )
  ) {
    return out;
  }
  out.push(next);
  return out.slice(0, 12);
}

export function tierBadgeLabel(tier: WireSourceTier | null | undefined): string | null {
  if (tier === 'L1') return 'L1·PRIMARY';
  if (tier === 'L2') return 'L2·DESK';
  if (tier === 'L3') return 'L3·PULSE';
  return null;
}
