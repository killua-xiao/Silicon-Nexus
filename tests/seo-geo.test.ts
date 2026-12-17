import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { buildGeoSitemapXml, buildRobotsTxt, buildSitemapXml } from '../src/server/feedPublic.ts';
import { NOT_FOUND_TITLE, rewriteSpaHtml } from '../src/server/spaHtml.ts';
import {
  newsArticleJsonLd,
  renderArticleHtml,
  renderHomeHtml,
  renderNotFoundHtml,
  renderTopicHtml,
} from '../src/server/wirePublic.ts';

const dataDir = mkdtempSync(path.join(tmpdir(), 'nexus-seo-geo-'));
process.env.NEXUS_DATA_DIR = dataDir;

const store = await import('../src/server/store.ts');
const { getPublishedArticleBySlug, listPublishedArticles } = await import('../src/server/wireStore.ts');

const APP_URL = 'https://silinex.xyz';
const SAMPLE_SLUG = 'readable-by-carbon-native-to-silicon';
const SAMPLE_SHELL = `<!doctype html><html lang="en"><head><title>Silicon Nexus</title><meta name="description" content="shell" /><link rel="canonical" href="https://silinex.xyz/" /><meta property="og:image" content="https://silinex.xyz/og.png" /></head><body><div id="root"></div></body></html>`;

function metaContent(html: string, attr: 'name' | 'property', value: string): string | null {
  const re = new RegExp(`<meta\\s+${attr}="${value}"\\s+content="([^"]*)"`, 'i');
  const m = html.match(re);
  return m ? m[1] : null;
}

function jsonLdBlocks(html: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const re = /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    blocks.push(JSON.parse(m[1]) as Record<string, unknown>);
  }
  return blocks;
}

describe('SEO and GEO signals', { concurrency: 1 }, () => {
  before(() => {
    store.loadPreservedState();
  });

  after(() => {
    store.closeStore();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('SSR home emits PNG OG image, robots meta and hreflang alternates', () => {
    const html = renderHomeHtml(APP_URL, listPublishedArticles({ limit: 12 }), 'zh');
    assert.equal(metaContent(html, 'property', 'og:image'), `${APP_URL}/og.png`);
    assert.equal(metaContent(html, 'property', 'og:image:type'), 'image/png');
    assert.equal(metaContent(html, 'property', 'og:image:width'), '1200');
    assert.equal(metaContent(html, 'property', 'og:image:height'), '630');
    assert.equal(metaContent(html, 'name', 'twitter:card'), 'summary_large_image');
    assert.equal(metaContent(html, 'name', 'twitter:image'), `${APP_URL}/og.png`);
    assert.equal(metaContent(html, 'property', 'og:locale'), 'zh_CN');
    assert.equal(metaContent(html, 'property', 'og:locale:alternate'), 'en_US');
    assert.match(String(metaContent(html, 'name', 'robots')), /index, follow/);
    assert.match(String(metaContent(html, 'name', 'robots')), /max-image-preview:large/);
    assert.match(html, /<link rel="alternate" hreflang="zh-CN" href="https:\/\/silinex\.xyz\/\?lang=zh" \/>/);
    assert.match(html, /<link rel="alternate" hreflang="en" href="https:\/\/silinex\.xyz\/\?lang=en" \/>/);
    assert.match(html, /<link rel="alternate" hreflang="x-default" href="https:\/\/silinex\.xyz\/" \/>/);
    assert.match(html, /<link rel="canonical" href="https:\/\/silinex\.xyz\/" \/>/);
  });

  test('explicit ?lang= canonicalizes to the language URL; bare URLs stay x-default', () => {
    const article = getPublishedArticleBySlug(SAMPLE_SLUG);
    assert.ok(article);
    const base = `${APP_URL}/wire/${SAMPLE_SLUG}`;

    const bare = renderArticleHtml(APP_URL, article!, 'zh');
    assert.match(bare, new RegExp(`<link rel="canonical" href="${base}" />`));
    assert.match(bare, new RegExp(`<meta property="og:url" content="${base}" />`));

    const en = renderArticleHtml(APP_URL, article!, 'en', { langExplicit: true });
    assert.match(en, /<html lang="en">/);
    assert.match(en, new RegExp(`<link rel="canonical" href="${base}\\?lang=en" />`));
    assert.match(en, new RegExp(`<meta property="og:url" content="${base}\\?lang=en" />`));
    assert.match(en, new RegExp(`<link rel="alternate" hreflang="en" href="${base}\\?lang=en" />`));
    assert.match(en, new RegExp(`<link rel="alternate" hreflang="zh-CN" href="${base}\\?lang=zh" />`));
    assert.match(en, new RegExp(`<link rel="alternate" hreflang="x-default" href="${base}" />`));
    assert.equal(metaContent(en, 'property', 'og:image'), `${APP_URL}/og.png`);
    assert.match(en, /<title>[^<]+ · Silicon Nexus<\/title>/);
    assert.match(en, /<meta property="article:published_time" content="[^"]+" \/>/);
    assert.match(en, /<meta property="article:modified_time" content="[^"]+" \/>/);
    assert.match(en, /<meta property="article:section" content="[^"]+" \/>/);
  });

  test('NewsArticle JSON-LD carries url, publisher logo, section, keywords and PNG image', () => {
    const article = getPublishedArticleBySlug(SAMPLE_SLUG);
    assert.ok(article);
    const withEntities = { ...article!, entities: ['OpenAI', 'NVIDIA'] };
    const ld = newsArticleJsonLd(APP_URL, withEntities);
    assert.equal(ld['@type'], 'NewsArticle');
    assert.equal(ld.url, `${APP_URL}/wire/${SAMPLE_SLUG}`);
    assert.equal(ld.mainEntityOfPage, `${APP_URL}/wire/${SAMPLE_SLUG}`);
    assert.equal(typeof ld.articleSection, 'string');
    assert.equal(ld.keywords, 'OpenAI, NVIDIA');
    assert.deepEqual(ld.image, [`${APP_URL}/og.png`]);
    const publisher = ld.publisher as {
      name: string;
      logo: { '@type': string; url: string; width: number; height: number };
    };
    assert.equal(publisher.name, 'Silicon Nexus');
    assert.deepEqual(publisher.logo, {
      '@type': 'ImageObject',
      url: `${APP_URL}/apple-touch-icon.png`,
      width: 180,
      height: 180,
    });

    const withImage = newsArticleJsonLd(APP_URL, { ...withEntities, imageUrl: 'https://cdn.example/x.jpg' });
    assert.deepEqual(withImage.image, ['https://cdn.example/x.jpg', `${APP_URL}/og.png`]);
  });

  test('topic CollectionPage uses its own URL and exposes an ItemList', () => {
    const articles = listPublishedArticles({ limit: 200 });
    const category = articles[0].category;
    const topicArticles = articles.filter((a) => a.category === category);
    const html = renderTopicHtml(APP_URL, category, topicArticles, 'zh');
    const blocks = jsonLdBlocks(html);
    const collection = blocks.find((b) => b['@type'] === 'CollectionPage');
    assert.ok(collection, 'topic page must emit CollectionPage');
    assert.equal(collection!.url, `${APP_URL}/topic/${category}`);
    const list = collection!.mainEntity as {
      '@type': string;
      numberOfItems: number;
      itemListElement: Array<{ url: string; name: string }>;
    };
    assert.equal(list['@type'], 'ItemList');
    assert.equal(list.numberOfItems, topicArticles.length);
    assert.equal(list.itemListElement.length, Math.min(30, topicArticles.length));
    assert.match(list.itemListElement[0].url, /\/wire\//);
    assert.ok(blocks.some((b) => b['@type'] === 'BreadcrumbList'));
  });

  test('home page emits Organization JSON-LD with logo', () => {
    const html = renderHomeHtml(APP_URL, listPublishedArticles({ limit: 12 }), 'en');
    const org = jsonLdBlocks(html).find((b) => b['@type'] === 'Organization');
    assert.ok(org, 'home page must emit Organization');
    assert.equal(org!.name, 'Silicon Nexus');
    assert.equal(org!.url, `${APP_URL}/`);
    assert.deepEqual(org!.logo, {
      '@type': 'ImageObject',
      url: `${APP_URL}/apple-touch-icon.png`,
      width: 180,
      height: 180,
    });
  });

  test('SSR 404 page is noindex, follow', () => {
    const html = renderNotFoundHtml(APP_URL, 'en', 'Article not found');
    assert.equal(metaContent(html, 'name', 'robots'), 'noindex, follow');
  });

  test('SPA rewrite: indexable by default, noindex override, notFound removes canonical', () => {
    const docs = rewriteSpaHtml(SAMPLE_SHELL, '/docs', APP_URL);
    assert.match(String(metaContent(docs, 'name', 'robots')), /index, follow/);
    assert.match(String(metaContent(docs, 'name', 'robots')), /max-image-preview:large/);
    assert.match(docs, /<link rel="canonical" href="https:\/\/silinex\.xyz\/docs" \/>/);

    const consoleShell = rewriteSpaHtml(SAMPLE_SHELL, '/console/account', APP_URL, {
      robots: 'noindex, nofollow',
    });
    assert.equal(metaContent(consoleShell, 'name', 'robots'), 'noindex, nofollow');

    const missing = rewriteSpaHtml(SAMPLE_SHELL, '/definitely-not-a-route', APP_URL, {
      notFound: true,
      robots: 'noindex, follow',
    });
    assert.match(missing, new RegExp(`<title>${NOT_FOUND_TITLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<\\/title>`));
    assert.equal(metaContent(missing, 'name', 'robots'), 'noindex, follow');
    assert.doesNotMatch(missing, /rel="canonical"/);
    assert.doesNotMatch(missing, /type="text\/markdown"/);
  });

  test('sitemaps include pricing and site hub HTML; robots disallows verify and reset', () => {
    const xml = buildSitemapXml(
      APP_URL,
      [],
      ['archive2050'],
      [{ slug: 'alpha', dateModified: '2026-12-17T00:00:00.000Z' }],
      [{ slug: 'nvidia' }]
    );
    assert.match(xml, /<loc>https:\/\/silinex\.xyz\/pricing<\/loc>/);
    assert.match(xml, /<loc>https:\/\/silinex\.xyz\/sites\/archive2050<\/loc>/);
    assert.match(xml, /\/sites\/archive2050\/llms\.txt/);
    assert.match(xml, /\/sites\/archive2050\/feed\.json/);
    assert.doesNotMatch(xml, /\/sites\/archive2050\/content\//);

    const geo = buildGeoSitemapXml(APP_URL);
    assert.match(geo, /<loc>https:\/\/silinex\.xyz\/pricing<\/loc>/);
    assert.doesNotMatch(geo, /\/sites\/.*\/content\//);

    const robots = buildRobotsTxt(APP_URL);
    assert.match(robots, /^Disallow: \/verify$/m);
    assert.match(robots, /^Disallow: \/reset$/m);
    assert.match(robots, /^Content-Signal: search=yes, ai-input=yes, ai-train=no$/m);
  });
});

describe('SPA rewrite edges', { concurrency: 1 }, () => {
  const shell =
    '<!doctype html><html><head><title>Silicon Nexus</title><meta name="description" content="old" /><link rel="canonical" href="https://silinex.xyz/" /></head><body></body></html>';

  test('unknown route yields 404 title, noindex and no canonical', () => {
    const out = rewriteSpaHtml(shell, '/no-such-route', APP_URL, {
      notFound: true,
      robots: 'noindex, follow',
    });
    assert.match(out, new RegExp('^[\\s\\S]*<title>' + NOT_FOUND_TITLE + '</title>'));
    assert.match(out, /<meta name="robots" content="noindex, follow" \/>/);
    assert.doesNotMatch(out, /rel="canonical"/);
  });

  test('robots override is emitted once and default is indexable large preview', () => {
    const indexable = rewriteSpaHtml(shell, '/about', APP_URL);
    assert.match(
      indexable,
      /<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" \/>/
    );
    const noindex = rewriteSpaHtml(shell, '/console', APP_URL, { robots: 'noindex, nofollow' });
    assert.equal((noindex.match(/name="robots"/g) || []).length, 1);
    assert.match(noindex, /<meta name="robots" content="noindex, nofollow" \/>/);
  });
});
