/**
 * Public Remote MCP — three low-entropy signal tools over LOD / A2A.
 * Unauthenticated Streamable HTTP at /mcp/signal. Reuses signed envelopes
 * and AGENT NEGOTIATION LOG (agent_access_log) from live intel.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { executeA2AQuery } from './a2aQuery.ts';
import { recordAgentAccess } from './agentAccessLog.ts';
import { verifySignedEnvelope } from './agentTrust.ts';
import { logJson } from './log.ts';
import {
  buildL0Heartbeat,
  buildL2Corpus,
  estimateTokens,
} from './lod.ts';
import { isWireCategorySlug } from './wireTypes.ts';

export const SIGNAL_MCP_TOOLS = [
  {
    name: 'get_wire_heartbeat',
    description:
      'L0 wire heartbeat: delta_hash + ≤50-token status_summary. Cheap poll for “anything new?” (~30 tokens). Unsigned by design.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'query_verified_signals',
    description:
      'A2A / L1 verified signal query. Pass topic (intent), optional categories, hours, max_tokens. Returns budget-trimmed facts with honest_telemetry + Ed25519 signature. Default excludes L3·PULSE; set include_l3=true to admit pulse desks.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'Intent / topic keywords (e.g. "chip foundry AI accelerators").',
        },
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: 'Wire category slugs: ai, chips, robotics, platform, silicon, frontier, …',
        },
        hours: {
          type: 'number',
          description: 'Only signals published within the last N hours.',
        },
        max_tokens: {
          type: 'number',
          description: 'Token budget for the facts payload. Default 800, cap 8000.',
        },
        include_l3: {
          type: 'boolean',
          description: 'Admit L3·PULSE desks. Default false.',
        },
        limit: {
          type: 'number',
          description: 'Max ranked candidates before budget trim. Default 30, cap 80.',
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'get_dispatch_detail',
    description:
      'L2 signed dispatch corpus for one slug: Markdown body + fact package + Ed25519 signature. Use after query_verified_signals picks a slug.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Published wire article slug' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
] as const;

export function buildSignalMcpServerCard(appUrl: string) {
  const base = appUrl.replace(/\/$/, '');
  return {
    serverInfo: {
      name: 'silinex-signal',
      version: '1.6.0',
      description:
        'Silicon Nexus Live Signal MCP: L0 heartbeat, signed L1/A2A facts, L2 Markdown corpus. Public read-only. Not a scrape proxy.',
      homepage: `${base}/connect`,
      documentation: `${base}/connect`,
    },
    authentication: {
      required: false,
    },
    transport: {
      type: 'streamable-http',
      url: `${base}/mcp/signal`,
    },
    tools: [...SIGNAL_MCP_TOOLS],
    resources: [],
    prompts: [],
    related: {
      connect: `${base}/connect`,
      lodL0: `${base}/api/lod/l0`,
      a2aQuery: `${base}/api/a2a/query`,
      lodL2: `${base}/api/lod/l2?slug={slug}`,
      agentTelemetry: `${base}/api/agent/telemetry`,
      wireMcp: `${base}/mcp/wire`,
      hubMcp: `${base}/mcp`,
    },
  };
}

function textResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function errorResult(message: string) {
  return {
    content: [{ type: 'text' as const, text: message }],
    isError: true as const,
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

export type SignalMcpCallMeta = {
  ua?: string;
};

export function createSignalMcpServer(options: {
  appUrl: string;
  callMeta?: SignalMcpCallMeta;
}): Server {
  const appUrl = options.appUrl.replace(/\/$/, '');
  const ua = (options.callMeta?.ua || '').slice(0, 160);
  const server = new Server(
    { name: 'silinex-signal', version: '1.6.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...SIGNAL_MCP_TOOLS],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      if (name === 'get_wire_heartbeat') {
        const body = buildL0Heartbeat(appUrl);
        recordAgentAccess({
          kind: 'lod_l0',
          lod: 'l0',
          tokensEst: estimateTokens(body.status_summary),
          signed: false,
          path: '/mcp/signal',
          ua,
          detail: body.delta_hash ? `hash=${body.delta_hash}` : null,
        });
        return textResult(body);
      }

      if (name === 'query_verified_signals') {
        const topic =
          typeof args?.topic === 'string'
            ? args.topic.trim()
            : typeof (args as { intent?: string } | undefined)?.intent === 'string'
              ? String((args as { intent?: string }).intent).trim()
              : '';
        const rawCats = Array.isArray(args?.categories) ? args.categories : [];
        const categories = rawCats
          .map((c) => String(c || '').trim().toLowerCase())
          .filter((c) => isWireCategorySlug(c));
        if (!topic && !categories.length) {
          return errorResult(
            'Error: provide topic (intent keywords) and/or categories[] — e.g. topic="AI chips robotics"'
          );
        }
        const hours = clampInt(args?.hours, 0, 0, 24 * 90);
        const maxTokens = clampInt(args?.max_tokens, 800, 80, 8000);
        const limit = clampInt(args?.limit, 30, 1, 80);
        const includeL3 = Boolean(args?.include_l3);
        const body = await executeA2AQuery(appUrl, {
          intent: topic || undefined,
          categories: categories.length ? categories : undefined,
          hours: hours > 0 ? hours : undefined,
          max_tokens: maxTokens,
          limit,
          include_l3: includeL3,
          lod: 'l1',
        });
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
          lod: 'l1',
          tokensEst: Number(body.tokens_used) || estimateTokens(JSON.stringify(body.results)),
          signed: true,
          verified,
          path: '/mcp/signal',
          ua,
          detail: slugs,
        });
        return textResult(body);
      }

      if (name === 'get_dispatch_detail') {
        const slug = typeof args?.slug === 'string' ? args.slug.trim() : '';
        if (!slug) return errorResult('Error: slug is required');
        const body = buildL2Corpus(appUrl, slug);
        if (!body) return errorResult(`Error 404: published dispatch not found: ${slug}`);
        const verified = verifySignedEnvelope(body);
        recordAgentAccess({
          kind: 'lod_l2',
          lod: 'l2',
          tokensEst: estimateTokens(body.markdown),
          signed: true,
          verified,
          path: '/mcp/signal',
          ua,
          detail: `slug=${slug}`,
        });
        return textResult(body);
      }

      return errorResult(`Unknown tool: ${name}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logJson('error', 'Signal MCP tool failed', { tool: name, error: message });
      return errorResult(`Error: ${message}`);
    }
  });

  return server;
}
