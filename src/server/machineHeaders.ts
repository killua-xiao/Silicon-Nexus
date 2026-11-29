/**
 * Machine-facing response headers for external AI agents.
 * CORS *, charset Content-Type, tiered Cache-Control, X-Silicon-Node, X-Token-Estimate.
 */
import type { NextFunction, Request, Response } from 'express';
import { estimateTokens } from './lod.ts';

export const SILICON_NODE_HEADER = 'X-Silicon-Node';
export const TOKEN_ESTIMATE_HEADER = 'X-Token-Estimate';

export type MachineHeaderProfile = {
  contentType?: string;
  cacheControl: string;
  /** Prefer estimating from JSON/text body before send. */
  estimateBody?: boolean;
};

const NODE_HOST = (process.env.SILICON_NODE_HOST || 'silinex.xyz').trim() || 'silinex.xyz';

function pathOf(req: Request): string {
  const raw = (req.path || req.url || '').split('?')[0] || '/';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Match public machine surfaces that agents poll without cookies. */
export function matchMachineHeaderProfile(
  pathname: string,
  method = 'GET'
): MachineHeaderProfile | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  const m = method.toUpperCase();

  if (path === '/llms.txt' || path === '/.well-known/llms.txt') {
    return {
      contentType: 'text/plain; charset=utf-8',
      cacheControl: 'public, max-age=300, stale-while-revalidate=600',
      estimateBody: true,
    };
  }

  if (
    path === '/agent-card.json' ||
    path === '/agent.json' ||
    path === '/.well-known/agent-card.json' ||
    path === '/.well-known/agent.json'
  ) {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=300, stale-while-revalidate=600',
      estimateBody: true,
    };
  }

  if (path === '/feed.json') {
    return {
      contentType: 'application/feed+json; charset=utf-8',
      cacheControl: 'public, max-age=120, stale-while-revalidate=300',
      estimateBody: true,
    };
  }

  if (path.startsWith('/.well-known/mcp/')) {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=300, stale-while-revalidate=600',
      estimateBody: true,
    };
  }

  if (path === '/api/lod/l0') {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=30, stale-while-revalidate=60',
      estimateBody: true,
    };
  }

  if (path === '/api/lod/l1' || path.startsWith('/api/lod/l1/')) {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=60, stale-while-revalidate=120',
      estimateBody: true,
    };
  }

  if (path === '/api/lod/l2' || path.startsWith('/api/lod/l2/')) {
    // Published L2 corpus — longer cache; slug is immutable content revision via dateModified in body.
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=300, stale-while-revalidate=900',
      estimateBody: true,
    };
  }

  if (path.startsWith('/api/lod/')) {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=60',
      estimateBody: true,
    };
  }

  if (path.startsWith('/api/a2a/')) {
    // Intent queries are POST — never shared-cache.
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: m === 'GET' ? 'public, max-age=30' : 'private, no-store',
      estimateBody: true,
    };
  }

  if (path === '/api/archival/candidates') {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=60, stale-while-revalidate=120',
      estimateBody: true,
    };
  }

  if (path === '/mcp' || path.startsWith('/mcp/')) {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'private, no-store',
      estimateBody: true,
    };
  }

  return null;
}

function bodyToEstimateText(body: unknown): string {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}

function applyCorsStar(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, HEAD');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, Authorization, X-API-Key, X-Nexus-Agent-Id, X-Agent-Id, Mcp-Session-Id'
  );
  res.setHeader('Access-Control-Expose-Headers', `${TOKEN_ESTIMATE_HEADER}, ${SILICON_NODE_HEADER}, Content-Type`);
  // Must not pair credentials with *.
  res.removeHeader('Access-Control-Allow-Credentials');
}

function setTokenEstimate(res: Response, body: unknown): void {
  if (res.getHeader(TOKEN_ESTIMATE_HEADER)) return;
  const n = estimateTokens(bodyToEstimateText(body));
  res.setHeader(TOKEN_ESTIMATE_HEADER, String(n));
}

/**
 * Express middleware — apply after global cors() so machine routes can force ACAO: *.
 */
export function machineAgentHeadersMiddleware(
  options?: { nodeHost?: string }
): (req: Request, res: Response, next: NextFunction) => void {
  const nodeHost = (options?.nodeHost || NODE_HOST).replace(/^https?:\/\//, '').replace(/\/$/, '');

  return (req, res, next) => {
    const profile = matchMachineHeaderProfile(pathOf(req), req.method);
    if (!profile) {
      next();
      return;
    }

    res.setHeader(SILICON_NODE_HEADER, nodeHost);
    applyCorsStar(res);
    res.setHeader('Cache-Control', profile.cacheControl);
    if (profile.contentType) {
      // Set early; handlers may refine (e.g. feed+json) — keep charset if they omit it.
      res.setHeader('Content-Type', profile.contentType);
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    if (profile.estimateBody) {
      const origJson = res.json.bind(res);
      const origSend = res.send.bind(res);
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      const origWriteHead = res.writeHead.bind(res);

      const ensureCharsetType = () => {
        if (res.headersSent) return;
        const ct = String(res.getHeader('Content-Type') || '');
        if (!profile.contentType) return;
        try {
          if (ct.includes('feed+json')) {
            res.setHeader('Content-Type', 'application/feed+json; charset=utf-8');
            return;
          }
          if (!ct || ct.includes('json')) {
            if (ct.includes('json') && !/\bcharset=/i.test(ct)) {
              res.setHeader('Content-Type', `${ct.split(';')[0].trim()}; charset=utf-8`);
            } else if (!ct) {
              res.setHeader('Content-Type', profile.contentType);
            }
          } else if (ct.startsWith('text/plain') && !/\bcharset=/i.test(ct)) {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          }
        } catch {
          // Headers may race-commit under Streamable HTTP; never throw from the wrapper.
        }
      };

      const stampBeforeFlush = (body: unknown) => {
        if (res.headersSent) return;
        ensureCharsetType();
        if (body != null) setTokenEstimate(res, body);
      };

      const withCharsetRecord = (headers: Record<string, unknown> | undefined) => {
        const out: Record<string, unknown> = { ...(headers || {}) };
        const pick = (k: string) => {
          const hit = Object.keys(out).find((x) => x.toLowerCase() === k.toLowerCase());
          return hit ? String(out[hit]) : '';
        };
        const set = (k: string, v: string) => {
          const hit = Object.keys(out).find((x) => x.toLowerCase() === k.toLowerCase());
          if (hit) out[hit] = v;
          else out[k] = v;
        };
        const ct = pick('content-type');
        if (ct.includes('json') && !/\bcharset=/i.test(ct)) {
          set('Content-Type', `${ct.split(';')[0].trim()}; charset=utf-8`);
        } else if (!ct && profile.contentType) {
          set('Content-Type', profile.contentType);
        }
        return out;
      };

      // MCP SDK (@hono/node-server) calls writeHead(status, headers) then end(body).
      // Defer that writeHead so we can stamp X-Token-Estimate from the body.
      // Express res.json()/send()/end() also invoke writeHead from inside end() —
      // those must flush immediately or the client sees a body with no HTTP status line.
      const deferWriteHead = pathOf(req).startsWith('/mcp');
      let deferredHead: { status: number; statusMessage?: string; headers?: Record<string, unknown> } | null =
        null;
      let insideEndOrWrite = false;
      let pendingBody: unknown = null;

      const flushDeferredHead = (body: unknown) => {
        if (!deferredHead || res.headersSent) return;
        const headers = withCharsetRecord(deferredHead.headers);
        if (body != null) {
          const key =
            Object.keys(headers).find((k) => k.toLowerCase() === TOKEN_ESTIMATE_HEADER.toLowerCase()) ||
            TOKEN_ESTIMATE_HEADER;
          headers[key] = String(estimateTokens(bodyToEstimateText(body)));
        }
        const head = deferredHead;
        deferredHead = null;
        if (head.statusMessage) {
          origWriteHead(head.status, head.statusMessage, headers);
        } else {
          origWriteHead(head.status, headers);
        }
      };

      if (deferWriteHead) {
        res.writeHead = ((statusCode: number, reasonOrHeaders?: unknown, maybeHeaders?: unknown) => {
          if (typeof reasonOrHeaders === 'string') {
            deferredHead = {
              status: statusCode,
              statusMessage: reasonOrHeaders,
              headers: (maybeHeaders || {}) as Record<string, unknown>,
            };
          } else {
            deferredHead = {
              status: statusCode,
              headers: (reasonOrHeaders || {}) as Record<string, unknown>,
            };
          }
          // Node/Express call writeHead from within end()/write() once headers are implied.
          // Flush now so the subsequent body write is a valid HTTP response.
          if (insideEndOrWrite) {
            flushDeferredHead(pendingBody);
          }
          return res;
        }) as Response['writeHead'];
      }

      res.json = ((body: unknown) => {
        stampBeforeFlush(body);
        flushDeferredHead(body);
        return origJson(body);
      }) as Response['json'];

      res.send = ((body?: unknown) => {
        stampBeforeFlush(body);
        flushDeferredHead(body);
        return origSend(body as never);
      }) as Response['send'];

      res.write = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
        pendingBody = chunk ?? pendingBody;
        insideEndOrWrite = true;
        try {
          if (chunk != null) {
            stampBeforeFlush(chunk);
            flushDeferredHead(chunk);
          } else {
            flushDeferredHead(pendingBody);
          }
          return origWrite(chunk as never, encoding as never, cb as never);
        } finally {
          insideEndOrWrite = false;
        }
      }) as Response['write'];

      res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
        pendingBody = chunk ?? pendingBody;
        insideEndOrWrite = true;
        try {
          if (chunk != null) stampBeforeFlush(chunk);
          else {
            try {
              ensureCharsetType();
            } catch {
              // MCP may already have committed headers via a prior writeHead flush.
            }
          }
          flushDeferredHead(chunk ?? pendingBody);
          return origEnd(chunk as never, encoding as never, cb as never);
        } finally {
          insideEndOrWrite = false;
          pendingBody = null;
        }
      }) as Response['end'];
    }

    next();
  };
}
