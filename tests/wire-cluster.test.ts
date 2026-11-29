import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  findEventClusterMatch,
  mergeCorroboratingSources,
  tierBadgeLabel,
  titleJaccard,
} from '../src/server/wireCluster.ts';
import { filterArticlesByTier, renderHomePortal, renderTierBadge } from '../src/server/wirePortalUi.ts';
import type { WireArticle } from '../src/server/wireTypes.ts';
import { WIRE_OBSERVATION_NOTE } from '../src/server/wireTypes.ts';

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
    summary: partial.summary || 'Summary.',
    bodyMd: partial.bodyMd || '## Wire brief\n\nBody.',
    keyFacts: partial.keyFacts || [{ id: '1', text: 'Fact' }],
    headlineZh: partial.headlineZh || '',
    summaryZh: '',
    bodyMdZh: '',
    keyFactsZh: [],
    category: partial.category || 'ai',
    authorName: 'Silicon Nexus',
    authorType: 'Organization',
    authorUrl: null,
    status: 'published',
    datePublished: partial.datePublished || '2026-11-20T08:00:00+08:00',
    dateModified: partial.dateModified || '2026-11-20T08:00:00+08:00',
    imageUrl: null,
    language: 'en',
    sourceUrl: partial.sourceUrl ?? 'https://example.com/a',
    sourceName: partial.sourceName ?? 'OpenAI News',
    externalId: partial.externalId ?? null,
    tldr: [],
    tldrZh: [],
    briefBody: '',
    briefBodyZh: '',
    entities: partial.entities || [],
    signalType: 'other',
    impactScore: 0,
    keyMetrics: [],
    sourceTier: partial.sourceTier ?? null,
    corroboratingSources: partial.corroboratingSources || [],
    createdAt: '',
    updatedAt: '',
    observations: {
      human: 1,
      bot: 0,
      crawlers: [],
      lastSeenAt: null,
      note: WIRE_OBSERVATION_NOTE,
    },
  };
}

describe('wire event clustering', () => {
  test('title Jaccard catches near-duplicate headlines', () => {
    assert.ok(
      titleJaccard(
        'OpenAI releases GPT-5 mini for developers',
        'OpenAI releases GPT-5 mini model for developers'
      ) >= 0.55
    );
    assert.ok(titleJaccard('NVIDIA ships new Blackwell GPU', 'Anthropic Claude update') < 0.3);
  });

  test('findEventClusterMatch clusters within 24h window', () => {
    const pool = [
      fakeArticle({
        slug: 'primary',
        headline: 'Anthropic launches Claude Computer Use API',
        entities: ['Anthropic', 'Claude', 'API'],
        sourceName: 'Anthropic News',
        sourceUrl: 'https://www.anthropic.com/news/computer-use',
        sourceTier: 'L1',
        datePublished: '2026-11-20T10:00:00+08:00',
      }),
    ];
    const hit = findEventClusterMatch(
      {
        headline: 'Anthropic launches Claude Computer Use for developers',
        entities: ['Anthropic', 'Claude', 'API'],
        datePublished: '2026-11-20T12:00:00+08:00',
        sourceUrl: 'https://arstechnica.com/ai/computer-use',
        sourceName: 'Ars Technica',
      },
      pool
    );
    assert.equal(hit?.slug, 'primary');

    const outside = findEventClusterMatch(
      {
        headline: 'Anthropic launches Claude Computer Use for developers',
        entities: ['Anthropic', 'Claude', 'API'],
        datePublished: '2026-11-22T12:00:00+08:00',
        sourceUrl: 'https://arstechnica.com/ai/computer-use-2',
        sourceName: 'Ars Technica',
      },
      pool
    );
    assert.equal(outside, null);
  });

  test('mergeCorroboratingSources dedupes by name+url', () => {
    const once = mergeCorroboratingSources([], {
      name: 'Ars Technica',
      url: 'https://arstechnica.com/x',
      tier: 'L2',
      observedAt: '2026-11-20T12:00:00Z',
    });
    assert.equal(once.length, 1);
    const twice = mergeCorroboratingSources(once, {
      name: 'Ars Technica',
      url: 'https://arstechnica.com/x',
      tier: 'L2',
      observedAt: '2026-11-20T13:00:00Z',
    });
    assert.equal(twice.length, 1);
  });

  test('tier badges and L1 filter render on home portal', () => {
    assert.equal(tierBadgeLabel('L1'), 'L1·PRIMARY');
    assert.equal(tierBadgeLabel('L2'), 'L2·DESK');
    assert.equal(tierBadgeLabel('L3'), 'L3·PULSE');
    assert.match(renderTierBadge('L1'), /L1·PRIMARY/);

    const l1 = fakeArticle({
      slug: 'l1-hit',
      headline: 'DeepMind ships AlphaFold update',
      sourceName: 'Google DeepMind Blog',
      sourceTier: 'L1',
      category: 'ai',
      datePublished: new Date().toISOString(),
    });
    const l3 = fakeArticle({
      slug: 'l3-hit',
      headline: 'Community pulse on agent frameworks',
      sourceName: '量子位',
      sourceTier: 'L3',
      category: 'ai',
      datePublished: new Date().toISOString(),
    });
    assert.equal(filterArticlesByTier([l1, l3], 'L1').map((a) => a.slug).join(','), 'l1-hit');

    const html = renderHomePortal({
      appUrl: 'https://silinex.xyz',
      articles: [l1, l3],
      locale: 'en',
      activeTier: null,
    });
    assert.match(html, /L1·PRIMARY/);
    assert.match(html, /L3·PULSE/);
    assert.match(html, /L1 Only/);
    assert.match(html, /tier=L1/);

    const filtered = renderHomePortal({
      appUrl: 'https://silinex.xyz',
      articles: [l1, l3],
      locale: 'en',
      activeTier: 'L1',
    });
    assert.match(filtered, /l1-hit/);
    assert.doesNotMatch(filtered, /l3-hit/);
    assert.match(filtered, /aria-current="page">L1 Only/);
  });
});
