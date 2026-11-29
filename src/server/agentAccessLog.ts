/**
 * Ring-buffer style SQLite log of machine LOD / A2A visits for Telemetry Glass.
 */
import { getDb } from './db.ts';

export type AgentAccessKind = 'lod_l0' | 'lod_l1' | 'lod_l2' | 'a2a_query' | 'archival';

export type AgentAccessRecord = {
  id: number;
  kind: AgentAccessKind;
  lod: string | null;
  tokensEst: number | null;
  signed: boolean;
  verified: boolean | null;
  path: string;
  ua: string | null;
  detail: string | null;
  createdAt: string;
};

export function ensureAgentAccessLogSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      lod TEXT,
      tokens_est INTEGER,
      signed INTEGER NOT NULL DEFAULT 0,
      verified INTEGER,
      path TEXT NOT NULL,
      ua TEXT,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_access_created
      ON agent_access_log(created_at DESC);
  `);
}

export function recordAgentAccess(input: {
  kind: AgentAccessKind;
  lod?: string | null;
  tokensEst?: number | null;
  signed?: boolean;
  verified?: boolean | null;
  path: string;
  ua?: string | null;
  detail?: string | null;
}): void {
  try {
    ensureAgentAccessLogSchema();
    const db = getDb();
    db.prepare(
      `INSERT INTO agent_access_log
        (kind, lod, tokens_est, signed, verified, path, ua, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.kind,
      input.lod || null,
      typeof input.tokensEst === 'number' && Number.isFinite(input.tokensEst)
        ? Math.max(0, Math.round(input.tokensEst))
        : null,
      input.signed ? 1 : 0,
      input.verified == null ? null : input.verified ? 1 : 0,
      input.path.slice(0, 240),
      (input.ua || '').trim().slice(0, 160) || null,
      (input.detail || '').trim().slice(0, 240) || null,
      new Date().toISOString()
    );
    // Keep table bounded
    db.prepare(
      `DELETE FROM agent_access_log
       WHERE id NOT IN (
         SELECT id FROM agent_access_log ORDER BY id DESC LIMIT 200
       )`
    ).run();
  } catch {
    // Telemetry must never break the response path.
  }
}

export function listRecentAgentAccess(limit = 5): AgentAccessRecord[] {
  try {
    ensureAgentAccessLogSchema();
    const cap = Math.min(Math.max(limit, 1), 20);
    const rows = getDb()
      .prepare(
        `SELECT id, kind, lod, tokens_est, signed, verified, path, ua, detail, created_at
         FROM agent_access_log
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(cap) as Array<{
      id: number;
      kind: string;
      lod: string | null;
      tokens_est: number | null;
      signed: number;
      verified: number | null;
      path: string;
      ua: string | null;
      detail: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as AgentAccessKind,
      lod: r.lod,
      tokensEst: r.tokens_est,
      signed: !!r.signed,
      verified: r.verified == null ? null : !!r.verified,
      path: r.path,
      ua: r.ua,
      detail: r.detail,
      createdAt: r.created_at,
    }));
  } catch {
    return [];
  }
}

/** Slug hit counts from LOD/A2A detail strings for archival heuristics. */
export function countAgentHitsBySlug(days = 7): Map<string, number> {
  const out = new Map<string, number>();
  try {
    ensureAgentAccessLogSchema();
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const rows = getDb()
      .prepare(
        `SELECT detail FROM agent_access_log
         WHERE created_at >= ? AND detail IS NOT NULL AND detail != ''`
      )
      .all(since) as Array<{ detail: string }>;
    for (const row of rows) {
      // detail may be "slug=foo" or comma-separated slugs
      const parts = row.detail.split(/[,\s]+/);
      for (const p of parts) {
        const m = /^slug=([a-z0-9][a-z0-9-]{0,80})$/i.exec(p.trim());
        if (m) {
          const slug = m[1].toLowerCase();
          out.set(slug, (out.get(slug) || 0) + 1);
        } else if (/^[a-z0-9][a-z0-9-]{0,80}$/i.test(p.trim()) && !p.includes('=')) {
          const slug = p.trim().toLowerCase();
          out.set(slug, (out.get(slug) || 0) + 1);
        }
      }
    }
  } catch {
    // ignore
  }
  return out;
}

export function agentAccessPublicPayload(limit = 5) {
  return {
    note: 'Recent machine LOD / A2A visits observed by this node. UA can be spoofed.',
    items: listRecentAgentAccess(limit).map((r) => ({
      id: r.id,
      kind: r.kind,
      lod: r.lod,
      tokens_est: r.tokensEst,
      signed: r.signed,
      verified: r.verified,
      path: r.path,
      ua: r.ua,
      detail: r.detail,
      created_at: r.createdAt,
    })),
  };
}
