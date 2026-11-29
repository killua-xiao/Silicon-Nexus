/**
 * Live Intelligence Agent routes: LOD L0/L1/L2, A2A query, archival export, telemetry glass API.
 */
import type { Express, Request } from 'express';
import { executeA2AQuery, type A2AQueryInput } from './a2aQuery.ts';
import {
  agentAccessPublicPayload,
  recordAgentAccess,
  countAgentHitsBySlug,
} from './agentAccessLog.ts';
import { attachSignature, getAgentTrustIdentity, verifySignedEnvelope } from './agentTrust.ts';
import {
  estimateTokens,
  buildL0Heartbeat,
  buildL1FactGraph,
  buildL2Corpus,
  parseTruthyQuery,
  resolveArticleSourceTier,
} from './lod.ts';
import {
  archivalCandidateReasons,
  isArchivalCandidate,
} from './wireEntity.ts';
import { articleFactPackage, withOffsetIso } from './wirePublic.ts';
import { listPublishedArticles } from './wireStore.ts';
import type { WireArticle } from './wireTypes.ts';

function ua(req: Request): string {
  return (req.get('user-agent') || '').slice(0, 160);
}

function parseLimit(raw: unknown, fallback: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), 1), max);
}

function parseOffset(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(Math.trunc(n), 0);
}

const ARCHIVAL_DEFAULT_LIMIT = 15;
const ARCHIVAL_MAX_LIMIT = 50;

type ArchivalFullCandidate = {
  slug: string;
  archival_candidate: true;
  reasons: string[];
  headline: string;
  category: string;
  impact_score: number;
  confidence_score: number | undefined;
  published_at: string;
  modified_at: string;
  entities: string[];
  source_chain: Array<{ name: string; url: string | null; tier: string | null }>;
  lod_hits_7d: number;
  bot_observations: number;
  human_observations: number;
  urls: { html: string; json: string; md: string; l2: string };
  package: Record<string, unknown>;
};

type ArchivalSlimCandidate = {
  slug: string;
  title: string;
  summary: string;
  category: string;
  tier: string | null;
  published_at: string;
  source_url: string | null;
};

function confidenceForArchival(article: WireArticle, pkg: Record<string, unknown>): number {
  const tier =
    (pkg.source_tier as string | undefined) || resolveArticleSourceTier(article) || null;
  let score = tier === 'L1' ? 0.88 : tier === 'L2' ? 0.72 : tier === 'L3' ? 0.55 : 0.6;
  const corr = Array.isArray(pkg.corroborating_sources)
    ? (pkg.corroborating_sources as unknown[]).length
    : 0;
  if (corr >= 1) score += 0.05;
  if (corr >= 2) score += 0.05;
  return Math.max(0.15, Math.min(0.99, Math.round(score * 100) / 100));
}

function buildFullArchivalCandidate(
  appUrl: string,
  base: string,
  a: WireArticle,
  hits: number
): ArchivalFullCandidate {
  const pkg = articleFactPackage(appUrl, a);
  return {
    slug: a.slug,
    archival_candidate: true,
    reasons: archivalCandidateReasons(a, { lodHits: hits }),
    headline: a.headline,
    category: a.category,
    impact_score: a.impactScore || 0,
    confidence_score: confidenceForArchival(a, pkg),
    published_at: withOffsetIso(a.datePublished),
    modified_at: withOffsetIso(a.dateModified),
    entities: a.entities || [],
    source_chain: [
      ...(a.sourceName || a.sourceUrl
        ? [{ name: a.sourceName || 'primary', url: a.sourceUrl, tier: a.sourceTier }]
        : []),
      ...(a.corroboratingSources || []).map((s) => ({
        name: s.name,
        url: s.url,
        tier: s.tier || null,
      })),
    ],
    lod_hits_7d: hits,
    bot_observations: a.observations.bot,
    human_observations: a.observations.human,
    urls: {
      html: `${base}/wire/${a.slug}`,
      json: `${base}/wire/${a.slug}.json`,
      md: `${base}/wire/${a.slug}.md`,
      l2: `${base}/api/lod/l2?slug=${encodeURIComponent(a.slug)}`,
    },
    package: pkg,
  };
}

function buildSlimArchivalCandidate(a: WireArticle): ArchivalSlimCandidate {
  return {
    slug: a.slug,
    title: a.headline,
    summary: a.summary,
    category: a.category,
    tier: resolveArticleSourceTier(a),
    published_at: withOffsetIso(a.datePublished),
    source_url: a.sourceUrl || null,
  };
}

export function buildArchivalCandidatesPackage(
  appUrl: string,
  options?: { limit?: number; offset?: number; full?: boolean }
) {
  const base = appUrl.replace(/\/$/, '');
  const full = Boolean(options?.full);
  const limit = Math.min(
    Math.max(options?.limit ?? ARCHIVAL_DEFAULT_LIMIT, 1),
    ARCHIVAL_MAX_LIMIT
  );
  const offset = Math.max(options?.offset ?? 0, 0);
  const lodHits = countAgentHitsBySlug(7);
  const all = listPublishedArticles({ limit: 200 }).filter((a) =>
    isArchivalCandidate(a, { lodHits: lodHits.get(a.slug) || 0 })
  );
  const total = all.length;
  const page = all.slice(offset, offset + limit);
  const candidates = full
    ? page.map((a) => buildFullArchivalCandidate(appUrl, base, a, lodHits.get(a.slug) || 0))
    : page.map((a) => buildSlimArchivalCandidate(a));

  const core = {
    protocol: 'silinex.archival/1',
    destination_hint: 'https://archive2050.xyz',
    generated_at: new Date().toISOString(),
    mode: full ? ('full' as const) : ('l1' as const),
    limit,
    offset,
    total,
    count: candidates.length,
    candidates,
    honest_telemetry: {
      selection:
        'impact_score>=8 OR bot_observations>=20 OR lod_a2a_hits>=8 in last 7d',
      note: 'Candidates are suggestions for archive2050.xyz stratum seal — not already sealed.',
      payload:
        full
          ? 'full=1 returns legacy candidate objects; default is L1 slim fields with pagination (limit≤50).'
          : 'Default L1 slim fields: slug,title,summary,category,tier,published_at,source_url. Pass full=1 for legacy pack.',
    },
  };
  return attachSignature(core);
}

export function registerLiveIntelRoutes(app: Express, appUrl: string): void {
  const base = appUrl.replace(/\/$/, '');

  app.get('/api/lod/l0', (req, res) => {
    const body = buildL0Heartbeat(base);
    recordAgentAccess({
      kind: 'lod_l0',
      lod: 'l0',
      tokensEst: estimateTokens(body.status_summary),
      signed: false,
      path: '/api/lod/l0',
      ua: ua(req),
      detail: body.delta_hash ? `hash=${body.delta_hash}` : null,
    });
    res.type('application/json').json(body);
  });

  app.get('/api/lod/l1', (req, res) => {
    const limit = parseLimit(req.query.limit, 40, 100);
    const hours = Number(req.query.hours);
    const category = String(req.query.category || '').trim() || undefined;
    const includeL3 = parseTruthyQuery(req.query.include_l3);
    const body = buildL1FactGraph(base, {
      limit,
      category,
      hours: Number.isFinite(hours) && hours > 0 ? hours : undefined,
      includeL3,
    });
    const verified = verifySignedEnvelope(body);
    recordAgentAccess({
      kind: 'lod_l1',
      lod: 'l1',
      tokensEst: estimateTokens(JSON.stringify(body.facts)),
      signed: true,
      verified,
      path: '/api/lod/l1',
      ua: ua(req),
      detail: body.facts
        .slice(0, 5)
        .map((f) => `slug=${f.slug}`)
        .join(','),
    });
    res.type('application/json').json(body);
  });

  app.get('/api/lod/l2', (req, res) => {
    const slug = String(req.query.slug || '').trim();
    if (!slug) {
      return res.status(400).json({
        error: 'slug_required',
        message: 'Pass ?slug= for signed L2 corpus. Raw twins remain at /wire/{slug}.json|.md',
        twins: {
          json: `${base}/wire/{slug}.json`,
          md: `${base}/wire/{slug}.md`,
        },
      });
    }
    const body = buildL2Corpus(base, slug);
    if (!body) return res.status(404).json({ error: 'Article not found' });
    const verified = verifySignedEnvelope(body);
    recordAgentAccess({
      kind: 'lod_l2',
      lod: 'l2',
      tokensEst: estimateTokens(body.markdown),
      signed: true,
      verified,
      path: '/api/lod/l2',
      ua: ua(req),
      detail: `slug=${slug}`,
    });
    res.type('application/json').json(body);
  });

  app.post('/api/a2a/query', async (req, res) => {
    try {
      const input = (req.body || {}) as A2AQueryInput;
      if (!input.intent && !(input.categories && input.categories.length)) {
        return res.status(400).json({
          error: 'intent_or_categories_required',
          example: {
            intent: 'chip foundry capacity AI accelerators',
            categories: ['chips', 'ai'],
            hours: 48,
            max_tokens: 800,
            lod: 'l1',
          },
        });
      }
      const body = await executeA2AQuery(base, input);
      const verified = verifySignedEnvelope(body);
      const slugs = Array.isArray(body.results)
        ? body.results
            .map((r) => {
              if (r && typeof r === 'object' && 'slug' in r) {
                return `slug=${String((r as { slug: string }).slug)}`;
              }
              return '';
            })
            .filter(Boolean)
            .slice(0, 8)
            .join(',')
        : null;
      recordAgentAccess({
        kind: 'a2a_query',
        lod: String(input.lod || 'l1'),
        tokensEst: Number(body.tokens_used) || estimateTokens(JSON.stringify(body.results)),
        signed: true,
        verified,
        path: '/api/a2a/query',
        ua: ua(req),
        detail: slugs,
      });
      res.type('application/json').json(body);
    } catch (err) {
      res.status(500).json({
        error: 'a2a_query_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/archival/candidates', (req, res) => {
    const full = parseTruthyQuery(req.query.full);
    const limit = parseLimit(req.query.limit, ARCHIVAL_DEFAULT_LIMIT, ARCHIVAL_MAX_LIMIT);
    const offset = parseOffset(req.query.offset);
    const body = buildArchivalCandidatesPackage(base, { limit, offset, full });
    const verified = verifySignedEnvelope(body);
    recordAgentAccess({
      kind: 'archival',
      lod: 'l2',
      tokensEst: estimateTokens(JSON.stringify(body.candidates)),
      signed: true,
      verified,
      path: '/api/archival/candidates',
      ua: ua(req),
      detail: `count=${body.count};mode=${body.mode};offset=${body.offset}`,
    });
    res.type('application/json').json(body);
  });

  /** Telemetry Glass feed for carbon/silicon observers. */
  app.get('/api/agent/telemetry', (_req, res) => {
    const trust = getAgentTrustIdentity();
    res.type('application/json').json({
      ...agentAccessPublicPayload(5),
      agent: {
        did: trust.did,
        key_id: trust.keyId,
        public_key: trust.publicKeyBase64,
        algorithm: trust.algorithm,
      },
    });
  });
}
