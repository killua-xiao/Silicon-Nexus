import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import {
  buildEntityIndex,
  entityToSlug,
  isArchivalCandidate,
} from '../src/server/wireEntity.ts';
import { renderWireOgSvg, wireOgImageUrl } from '../src/server/wireOg.ts';
import { buildLlmsTxt, buildSitemapXml } from '../src/server/feedPublic.ts';
import type { WireArticle } from '../src/server/wireTypes.ts';

const dataDir = mkdtempSync(path.join(tmpdir(), 'nexus-entity-og-'));
process.env.NEXUS_DATA_DIR = dataDir;

const store = await import('../src/server/store.ts');
const { registerWireRoutes } = await import('../src/server/wireRoutes.ts');
const { upsertWireArticle, getPublishedArticleBySlug } = await import('../src/server/wireStore.ts');

const APP_URL = 'https://silinex.xyz';

function seedArticle(
  partial: Partial<WireArticle> & Pick<WireArticle, 'slug' | 'headline'>
): void {
  upsertWireArticle({
    slug: partial.slug,
    headline: partial.headline,
    summary: partial.summary || 'Summary for entity aggregation tests.',
    bodyMd: '## Wire brief\n\nBody.',
    keyFacts: ['Fact one'],
    headlineZh: '',
    summaryZh: '',
    bodyMdZh: '',
    keyFactsZh: [],
    category: partial.category || 'ai',
    authorName: 'Silicon Nexus',
    authorType: 'Organization',
    status: 'published',
    datePublished: partial.datePublished || '2026-11-20T08:00:00+08:00',
    language: 'en',
    sourceUrl: partial.sourceUrl || 'https://openai.com/news/x',
    sourceName: partial.sourceName || 'OpenAI News',
    externalId: partial.externalId || `ext-${partial.slug}`,
    entities: partial.entities || [],
    signalType: 'release',
    impactScore: partial.impactScore ?? 0,
    sourceTier: partial.sourceTier || 'L1',
  });
}

describe('entity pages + OG + archival', { concurrency: 1 }, () => {
  before(() => {
    store.loadPreservedState();
    seedArticle({
      slug: 'openai-ship-a',
      headline: 'OpenAI ships model A',
      entities: ['OpenAI', 'GPT'],
      impactScore: 9,
      sourceTier: 'L1',
    });
    seedArticle({
      slug: 'openai-ship-b',
      headline: 'OpenAI ships model B',
      entities: ['OpenAI', 'MCP'],
      impactScore: 5,
      datePublished: '2026-11-19T08:00:00+08:00',
    });
    seedArticle({
      slug: 'nvidia-chip',
      headline: 'NVIDIA Blackwell update',
      entities: ['NVIDIA'],
      sourceName: 'SemiAnalysis',
      sourceTier: 'L2',
      impactScore: 8,
    });
  });

  after(() => {
    store.closeStore();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('entityToSlug and archival threshold', () => {
    assert.equal(entityToSlug('OpenAI'), 'openai');
    assert.equal(entityToSlug('MCP'), 'mcp');
    assert.equal(isArchivalCandidate({ impactScore: 8 }), true);
    assert.equal(isArchivalCandidate({ impactScore: 7 }), false);
  });

  test('entity index + sitemap + llms include entities', () => {
    const a = getPublishedArticleBySlug('openai-ship-a');
    const b = getPublishedArticleBySlug('openai-ship-b');
    const c = getPublishedArticleBySlug('nvidia-chip');
    assert.ok(a && b && c);
    const index = buildEntityIndex([a, b, c], 20);
    assert.ok(index.some((e) => e.slug === 'openai' && e.count >= 2));
    assert.ok(index.some((e) => e.slug === 'nvidia'));

    const xml = buildSitemapXml(APP_URL, [], [], [], [{ slug: 'openai' }, { slug: 'nvidia' }]);
    assert.match(xml, /\/entity\/openai/);
    assert.match(xml, /\/entity\/nvidia/);

    const llms = buildLlmsTxt(
      APP_URL,
      [{ slug: 'openai-ship-a', headline: 'OpenAI ships model A' }],
      [{ slug: 'openai', name: 'OpenAI' }]
    );
    assert.match(llms, /### Entities/);
    assert.match(llms, /\/entity\/openai\.md/);
  });

  test('OG SVG includes title, tier, and telemetry', () => {
    const article = getPublishedArticleBySlug('openai-ship-a');
    assert.ok(article);
    const svg = renderWireOgSvg(article);
    assert.match(svg, /OpenAI ships model A/);
    assert.match(svg, /L1·PRIMARY|L1/);
    assert.match(svg, /CARBON/);
    assert.match(svg, /SILICON/);
    assert.equal(wireOgImageUrl(APP_URL, 'openai-ship-a'), 'https://silinex.xyz/api/og?slug=openai-ship-a');
  });

  test('HTTP: entity HTML/JSON/MD + OG + archival badge', async () => {
    const app = express();
    app.use(express.json());
    registerWireRoutes(app, APP_URL);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const html = await fetch(`${base}/entity/openai`);
      assert.equal(html.status, 200);
      const body = await html.text();
      assert.match(body, /OpenAI ships model A/);
      assert.match(body, /OpenAI ships model B/);
      assert.match(body, /ENTITY/);

      const json = await fetch(`${base}/entity/openai.json`);
      assert.equal(json.status, 200);
      const payload = (await json.json()) as { slug: string; count: number; items: unknown[] };
      assert.equal(payload.slug, 'openai');
      assert.ok(payload.count >= 2);

      const md = await fetch(`${base}/entity/openai.md`);
      assert.equal(md.status, 200);
      assert.match(await md.text(), /# OpenAI/);

      const og = await fetch(`${base}/api/og?slug=openai-ship-a`);
      assert.equal(og.status, 200);
      assert.match(og.headers.get('content-type') || '', /image\/svg\+xml/);
      assert.match(await og.text(), /SILICON NEXUS WIRE/);

      const articlePage = await fetch(`${base}/wire/openai-ship-a`);
      assert.equal(articlePage.status, 200);
      const articleHtml = await articlePage.text();
      assert.match(articleHtml, /entity\/openai/);
      assert.match(articleHtml, /2050 STRATUM CANDIDATE/);
      assert.match(articleHtml, /og:image/);
      assert.match(articleHtml, /api\/og\?slug=openai-ship-a/);
      assert.match(articleHtml, /summary_large_image/);

      const fact = await fetch(`${base}/wire/openai-ship-a.json`);
      const factJson = (await fact.json()) as { archival_candidate?: boolean; og_image?: string };
      assert.equal(factJson.archival_candidate, true);
      assert.match(factJson.og_image || '', /\/api\/og\?slug=openai-ship-a/);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
