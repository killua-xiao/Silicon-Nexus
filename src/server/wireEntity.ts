/**
 * Entity aggregation helpers — slugify desks/models/labs and match article entities.
 */
import type { WireArticle } from './wireTypes.ts';

/** Normalize an entity label to a URL slug (e.g. OpenAI → openai, MCP → mcp). */
export function entityToSlug(name: string): string {
  const raw = (name || '')
    .trim()
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return raw.slice(0, 64) || 'entity';
}

export function isValidEntitySlug(slug: string): boolean {
  return /^[a-z0-9\u4e00-\u9fff](?:[a-z0-9\u4e00-\u9fff-]{0,62}[a-z0-9\u4e00-\u9fff])?$/.test(
    (slug || '').trim()
  );
}

const ARCHIVAL_IMPACT_MIN = 8;
/** High agent fetch count on the article observation counters. */
const ARCHIVAL_BOT_HITS_MIN = 20;
/** Repeated LOD/A2A pulls of the same slug within the telemetry window. */
const ARCHIVAL_LOD_HITS_MIN = 8;

export type ArchivalHints = {
  /** Extra LOD/A2A hit count for this slug (from agent_access_log). */
  lodHits?: number;
};

/**
 * True when the signal has long-horizon structure: high impact, heavy agent
 * observation, or repeated machine LOD/A2A pulls.
 */
type ArchivalArticle = Pick<WireArticle, 'impactScore'> &
  Partial<Pick<WireArticle, 'observations'>>;

export function isArchivalCandidate(article: ArchivalArticle, hints?: ArchivalHints): boolean {
  if ((article.impactScore || 0) >= ARCHIVAL_IMPACT_MIN) return true;
  if ((article.observations?.bot || 0) >= ARCHIVAL_BOT_HITS_MIN) return true;
  if ((hints?.lodHits || 0) >= ARCHIVAL_LOD_HITS_MIN) return true;
  return false;
}

export function archivalCandidateReasons(
  article: ArchivalArticle,
  hints?: ArchivalHints
): string[] {
  const reasons: string[] = [];
  if ((article.impactScore || 0) >= ARCHIVAL_IMPACT_MIN) {
    reasons.push(`impact_score>=${ARCHIVAL_IMPACT_MIN}`);
  }
  if ((article.observations?.bot || 0) >= ARCHIVAL_BOT_HITS_MIN) {
    reasons.push(`bot_observations>=${ARCHIVAL_BOT_HITS_MIN}`);
  }
  if ((hints?.lodHits || 0) >= ARCHIVAL_LOD_HITS_MIN) {
    reasons.push(`lod_a2a_hits>=${ARCHIVAL_LOD_HITS_MIN}`);
  }
  return reasons;
}

export function articleMatchesEntitySlug(article: WireArticle, entitySlug: string): boolean {
  const needle = entityToSlug(entitySlug);
  if (!needle || needle === 'entity') return false;
  return (article.entities || []).some((e) => entityToSlug(e) === needle);
}

/** Prefer the most common original casing for a slug across a corpus. */
export function resolveEntityDisplayName(
  entitySlug: string,
  articles: WireArticle[]
): string {
  const needle = entityToSlug(entitySlug);
  const counts = new Map<string, number>();
  for (const a of articles) {
    for (const e of a.entities || []) {
      if (entityToSlug(e) !== needle) continue;
      counts.set(e, (counts.get(e) || 0) + 1);
    }
  }
  let best = entitySlug;
  let bestN = 0;
  for (const [name, n] of counts) {
    if (n > bestN) {
      best = name;
      bestN = n;
    }
  }
  return best;
}

export type WireEntityIndexEntry = {
  slug: string;
  name: string;
  count: number;
};

/** Build a frequency-ranked entity index from published articles. */
export function buildEntityIndex(
  articles: WireArticle[],
  limit = 80
): WireEntityIndexEntry[] {
  const bySlug = new Map<string, { name: string; count: number; nameCounts: Map<string, number> }>();
  for (const a of articles) {
    const seen = new Set<string>();
    for (const e of a.entities || []) {
      const slug = entityToSlug(e);
      if (!slug || slug === 'entity' || seen.has(slug)) continue;
      seen.add(slug);
      let row = bySlug.get(slug);
      if (!row) {
        row = { name: e, count: 0, nameCounts: new Map() };
        bySlug.set(slug, row);
      }
      row.count += 1;
      row.nameCounts.set(e, (row.nameCounts.get(e) || 0) + 1);
    }
  }
  const out: WireEntityIndexEntry[] = [];
  for (const [slug, row] of bySlug) {
    let name = row.name;
    let best = 0;
    for (const [n, c] of row.nameCounts) {
      if (c > best) {
        name = n;
        best = c;
      }
    }
    out.push({ slug, name, count: row.count });
  }
  return out.sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug)).slice(0, limit);
}
