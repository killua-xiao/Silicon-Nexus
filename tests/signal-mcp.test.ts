import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import { buildSignalMcpServerCard, SIGNAL_MCP_TOOLS } from '../src/server/signalMcp.ts';
import { createSignalMcpHttpRouter } from '../src/server/signalMcpHttp.ts';
import { isKnownMachinePath } from '../src/server/machinePaths.ts';
import { isSpaCatchAllExcluded } from '../src/server/spaSurfaces.ts';
import { listRecentAgentAccess } from '../src/server/agentAccessLog.ts';
import { verifySignedEnvelope, type AgentSignature } from '../src/server/agentTrust.ts';

const dataDir = mkdtempSync(path.join(tmpdir(), 'nexus-signal-mcp-'));
process.env.NEXUS_DATA_DIR = dataDir;

const store = await import('../src/server/store.ts');

const APP_URL = 'https://silinex.xyz';
const TOOL_NAMES = SIGNAL_MCP_TOOLS.map((t) => t.name).sort();

describe('public Signal MCP', { concurrency: 1 }, () => {
  before(() => {
    store.loadPreservedState();
  });

  after(() => {
    store.closeStore();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function withApp(run: (base: string) => Promise<void>) {
    const app = express();
    app.use(express.json({ limit: '500kb' }));
    app.get('/.well-known/mcp/signal/server-card.json', (_req, res) => {
      res.type('application/json').json(buildSignalMcpServerCard(APP_URL));
    });
    app.use('/mcp/signal', createSignalMcpHttpRouter({ appUrl: APP_URL }));

    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}`;
    try {
      await run(base);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  }

  async function rpc(
    base: string,
    method: string,
    params: Record<string, unknown> = {},
    id = 1
  ) {
    const res = await fetch(`${base}/mcp/signal`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const json = (await res.json()) as {
      result?: {
        tools?: Array<{ name: string }>;
        content?: Array<{ type: string; text: string }>;
        isError?: boolean;
      };
      error?: { code: number; message: string };
    };
    return { status: res.status, json };
  }

  test('machine path allowlist includes signal card', () => {
    assert.equal(isKnownMachinePath('/.well-known/mcp/signal/server-card.json'), true);
    assert.equal(isSpaCatchAllExcluded('/mcp/signal'), true);
    assert.equal(isSpaCatchAllExcluded('/.well-known/mcp/signal/server-card.json'), true);
  });

  test('server card lists three core tools', async () => {
    await withApp(async (base) => {
      const res = await fetch(`${base}/.well-known/mcp/signal/server-card.json`);
      assert.equal(res.status, 200);
      const card = (await res.json()) as {
        authentication: { required: boolean };
        transport: { type: string; url: string };
        tools: Array<{ name: string }>;
      };
      assert.equal(card.authentication.required, false);
      assert.equal(card.transport.type, 'streamable-http');
      assert.equal(card.transport.url, `${APP_URL}/mcp/signal`);
      assert.deepEqual(card.tools.map((t) => t.name).sort(), TOOL_NAMES);
    });
  });

  test('tools/list returns MCP tool descriptors', async () => {
    await withApp(async (base) => {
      const { status, json } = await rpc(base, 'tools/list');
      assert.equal(status, 200);
      assert.ok(json.result?.tools);
      assert.deepEqual(
        (json.result?.tools || []).map((t) => t.name).sort(),
        TOOL_NAMES
      );
    });
  });

  test('tools/call get_wire_heartbeat + query_verified_signals + telemetry', async () => {
    await withApp(async (base) => {
      const before = listRecentAgentAccess(20).length;

      const hb = await rpc(base, 'tools/call', {
        name: 'get_wire_heartbeat',
        arguments: {},
      });
      assert.equal(hb.status, 200);
      assert.equal(hb.json.result?.isError, undefined);
      const hbText = hb.json.result?.content?.[0]?.text || '';
      const hbBody = JSON.parse(hbText) as { lod: string; status_summary: string; delta_hash: string };
      assert.equal(hbBody.lod, 'l0');
      assert.ok(hbBody.status_summary);
      assert.ok(hbBody.delta_hash);

      const q = await rpc(
        base,
        'tools/call',
        {
          name: 'query_verified_signals',
          arguments: {
            topic: 'AI chips robotics',
            max_tokens: 400,
            hours: 720,
          },
        },
        2
      );
      assert.equal(q.status, 200);
      const qText = q.json.result?.content?.[0]?.text || '';
      const qBody = JSON.parse(qText) as {
        protocol: string;
        signature: AgentSignature;
        honest_telemetry: { include_l3?: boolean };
        results: unknown[];
      };
      assert.equal(qBody.protocol, 'silinex.a2a/1');
      assert.equal(qBody.signature.alg, 'Ed25519');
      assert.equal(verifySignedEnvelope(qBody), true);
      assert.equal(qBody.honest_telemetry.include_l3, false);

      const after = listRecentAgentAccess(20);
      assert.ok(after.length >= before);
      assert.ok(after.some((r) => r.path === '/mcp/signal' && r.kind === 'lod_l0'));
      assert.ok(after.some((r) => r.path === '/mcp/signal' && r.kind === 'a2a_query'));
    });
  });

  test('get_dispatch_detail requires slug and returns signed L2 when present', async () => {
    await withApp(async (base) => {
      const miss = await rpc(base, 'tools/call', {
        name: 'get_dispatch_detail',
        arguments: {},
      });
      assert.equal(miss.json.result?.isError, true);

      const listed = await rpc(
        base,
        'tools/call',
        {
          name: 'query_verified_signals',
          arguments: { topic: 'wire silicon', max_tokens: 600, hours: 24 * 365 },
        },
        9
      );
      const listedBody = JSON.parse(listed.json.result?.content?.[0]?.text || '{}') as {
        results?: Array<{ slug?: string }>;
      };
      const slug = listedBody.results?.[0]?.slug;
      if (!slug) {
        // Seed corpus may be empty in isolated DB — still prove error path worked.
        return;
      }
      const detail = await rpc(
        base,
        'tools/call',
        { name: 'get_dispatch_detail', arguments: { slug } },
        10
      );
      const body = JSON.parse(detail.json.result?.content?.[0]?.text || '{}') as {
        lod: string;
        slug: string;
        markdown: string;
        signature: AgentSignature;
      };
      assert.equal(body.lod, 'l2');
      assert.equal(body.slug, slug);
      assert.ok(body.markdown.length > 20);
      assert.equal(verifySignedEnvelope(body), true);
    });
  });
});
