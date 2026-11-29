import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import {
  divergenceFromArticles,
  pickRelatedSignals,
  scoreRelatedArticle,
} from '../src/server/wireRetention.ts';
import type { WireArticle } from '../src/server/wireTypes.ts';
import { WIRE_OBSERVATION_NOTE } from '../src/server/wireTypes.ts';

const dataDir = mkdtempSync(path.join(tmpdir(), 'nexus-retention-'));
process.env.NEXUS_DATA_DIR = dataDir;

const store = await import('../src/server/store.ts');
const { registerWireRoutes } = await import('../src/server/wireRoutes.ts');
const { getPublishedArticleBySlug, listPublishedArticles, recordArticleObservation } =
  await import('../src/server/wireStore.ts');

const APP_URL = 'https://silinex.xyz';

function fakeArticle(
  partial: Partial<WireArticle> & Pick<WireArticle, 'slug' | 'headline'>
): WireArticle {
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
    summary: partial.summary || 'Summary with enough substance for retention modules.',
    bodyMd: partial.bodyMd || '## Wire brief\n\nBody.',
    keyFacts: partial.keyFacts || [{ id: '1', text: 'Fact' }],
    headlineZh: '',
    summaryZh: '',
    bodyMdZh: '',
    keyFactsZh: [],
    category: partial.category || 'ai',
    authorName: 'Silicon Nexus',
    authorType: 'Organization',
    authorUrl: null,
    status: 'published',
    datePublished: partial.datePublished || new Date().toISOString(),
    dateModified: partial.dateModified || new Date().toISOString(),
    imageUrl: null,
    language: 'en',
    sourceUrl: partial.sourceUrl ?? 'https://example.com/x',
    sourceName: partial.sourceName ?? 'OpenAI News',
    externalId: partial.externalId ?? null,
    tldr: [],
    tldrZh: [],
    briefBody: '',
    briefBodyZh: '',
    entities: partial.entities || [],
    signalType: partial.signalType || 'other',
    impactScore: partial.impactScore ?? 0,
    keyMetrics: [],
    sourceTier: partial.sourceTier ?? null,
    corroboratingSources: partial.corroboratingSources || [],
    createdAt: '',
    updatedAt: '',
    observations: partial.observations || {
      human: 0,
      bot: 0,
      crawlers: [],
      lastSeenAt: null,
      note: WIRE_OBSERVATION_NOTE,
    },
  };
}

describe('wire retention modules', { concurrency: 1 }, () => {
  before(() => {
    store.loadPreservedState();
  });

  after(() => {
    store.closeStore();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('related signals prefer shared entities then category', () => {
    const seed = fakeArticle({
      slug: 'seed',
      headline: 'OpenAI ships',
      category: 'ai',
      entities: ['OpenAI', 'GPT-5'],
    });
    const pool = [
      fakeArticle({
        slug: 'same-entity',
        headline: 'OpenAI evals',
        category: 'frontier',
        entities: ['OpenAI'],
        datePublished: '2026-11-19T00:00:00+00:00',
      }),
      fakeArticle({
        slug: 'same-cat',
        headline: 'Other AI note',
        category: 'ai',
        entities: ['Anthropic'],
        datePublished: '2026-11-18T00:00:00+00:00',
      }),
      fakeArticle({
        slug: 'unrelated',
        headline: 'Chip fab',
        category: 'chips',
        entities: ['TSMC'],
        datePublished: '2026-11-17T00:00:00+00:00',
      }),
    ];
    assert.ok(scoreRelatedArticle(seed, pool[0]) > scoreRelatedArticle(seed, pool[1]));
    const related = pickRelatedSignals(seed, pool, 2);
    assert.equal(related[0]?.slug, 'same-entity');
    assert.ok(related.every((a) => a.slug !== 'seed'));
  });

  test('divergence ranks silicon-heavy over carbon-heavy', () => {
    const now = Date.now();
    const rows = divergenceFromArticles(
      [
        fakeArticle({
          slug: 'silicon-heavy',
          headline: 'Bot magnet',
          datePublished: new Date(now - 3600000).toISOString(),
          observations: {
            human: 1,
            bot: 12,
            crawlers: [],
            lastSeenAt: new Date().toISOString(),
            note: WIRE_OBSERVATION_NOTE,
          },
        }),
        fakeArticle({
          slug: 'carbon-heavy',
          headline: 'Human magnet',
          datePublished: new Date(now - 7200000).toISOString(),
          observations: {
            human: 20,
            bot: 2,
            crawlers: [],
            lastSeenAt: new Date().toISOString(),
            note: WIRE_OBSERVATION_NOTE,
          },
        }),
      ],
      5
    );
    assert.ok(rows.length >= 1);
    assert.equal(rows[0]?.slug, 'silicon-heavy');
  });

  async function withApp(run: (base: string) => Promise<void>) {
    const app = express();
    app.use(express.json());
    registerWireRoutes(app, APP_URL);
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

  test('home renders attention radar and subscribe card', async () => {
    await withApp(async (base) => {
      const res = await fetch(`${base}/`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /SILICON ATTENTION RADAR|碳硅关注度背离/);
      assert.match(html, /Subscribe to Signal|订阅信号/);
      assert.match(html, /data-brief-form/);
      assert.match(html, /data-copy-text="https:\/\/silinex\.xyz\/feed\.json"/);
    });
  });

  test('article page renders related signals and quick copy', async () => {
    const articles = listPublishedArticles({ limit: 5 });
    const sample = articles.find((a) => a.sourceUrl) || articles[0];
    assert.ok(sample);
    await withApp(async (base) => {
      const res = await fetch(`${base}/wire/${sample.slug}`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /Related Signals|相关信号/);
      assert.match(html, /Quick Copy|快捷操作/);
      assert.match(html, /data-copy-text=/);
      assert.match(html, /Subscribe to Signal|订阅信号/);
    });
  });

  test('observation topic shows bot UA panel', async () => {
    const art = getPublishedArticleBySlug('readable-by-carbon-native-to-silicon');
    if (art) {
      recordArticleObservation({
        articleId: art.id,
        audience: 'bot',
        crawlerId: 'GPTBot',
        userAgent: 'Mozilla/5.0 GPTBot',
      });
    }
    await withApp(async (base) => {
      const res = await fetch(`${base}/topic/observation`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /SILICON ATTENTION RADAR|碳硅关注度背离/);
      assert.match(html, /Bot UA Activity|Bot UA 活跃度/);
    });
  });

  test('signal subscribe API persists email', async () => {
    await withApp(async (base) => {
      const email = `brief-${Date.now()}@example.com`;
      const res = await fetch(`${base}/api/signal-subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, source: 'daily_brief' }),
      });
      assert.equal(res.status, 201);
      const body = (await res.json()) as { ok: boolean; status: string };
      assert.equal(body.ok, true);
      assert.equal(body.status, 'created');

      const again = await fetch(`${base}/api/signal-subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, source: 'daily_brief' }),
      });
      assert.equal(again.status, 200);
      const againBody = (await again.json()) as { ok: boolean; status: string };
      assert.equal(againBody.status, 'exists');

      const bad = await fetch(`${base}/api/signal-subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      });
      assert.equal(bad.status, 400);
    });
  });
});
