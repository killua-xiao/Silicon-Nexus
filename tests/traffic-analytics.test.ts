import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import {
  classifyTrafficPath,
  classifyTrafficRequest,
  classifyTrafficUa,
  createTrafficAssetMiddleware,
  createTrafficMiddleware,
  detectTrafficBrowser,
  detectTrafficDevice,
  extractReferrerHost,
  getTrafficSummary,
  isBrowserAssetPath,
  isTrackablePath,
  parseTrafficDays,
  recordPageView,
  resetVerifiedVisitorsForTest,
  scoreBrowserEvidence,
  trafficDayKey,
  trafficVisitorHash,
} from '../src/server/trafficAnalytics.ts';

const dataDir = mkdtempSync(path.join(tmpdir(), 'nexus-traffic-'));
process.env.NEXUS_DATA_DIR = dataDir;

const store = await import('../src/server/store.ts');
const { getDb } = await import('../src/server/db.ts');
const { createAuthMiddleware } = await import('../src/server/auth.ts');
const { createApiRouter, apiErrorHandler } = await import('../src/server/routes.ts');

const OPERATOR_KEY = 'nxo_test_traffic_operator_key';
const HUMAN_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const GPTBOT_UA =
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot';

/** Navigation headers a real Chromium/Safari/Firefox browser sends on a document load. */
const BROWSER_NAV_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
  'accept-encoding': 'gzip, deflate, br',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
  'sec-fetch-site': 'cross-site',
  'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1',
};

before(() => {
  store.loadPreservedState();
});

after(() => {
  store.closeStore();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('traffic analytics', { concurrency: 1 }, () => {
  test('classifies UA, device, browser, referrer and paths', () => {
    assert.deepEqual(classifyTrafficUa(GPTBOT_UA), { uaClass: 'crawler', crawlerId: 'GPTBot' });
    assert.deepEqual(classifyTrafficUa('curl/8.5.0'), { uaClass: 'bot', crawlerId: null });
    assert.deepEqual(classifyTrafficUa(HUMAN_UA), { uaClass: 'human', crawlerId: null });

    assert.equal(detectTrafficDevice(HUMAN_UA), 'desktop');
    assert.equal(detectTrafficDevice(MOBILE_UA), 'mobile');
    assert.equal(detectTrafficBrowser(HUMAN_UA), 'chrome');
    assert.equal(detectTrafficBrowser(MOBILE_UA), 'safari');

    assert.equal(extractReferrerHost('https://www.google.com/search?q=x', 'silinex.xyz'), 'google.com');
    assert.equal(extractReferrerHost('https://silinex.xyz/about', 'silinex.xyz'), null);
    assert.equal(extractReferrerHost('not a url', 'silinex.xyz'), null);
    assert.equal(extractReferrerHost(null), null);

    assert.equal(isTrackablePath('/'), true);
    assert.equal(isTrackablePath('/wire/some-slug'), true);
    assert.equal(isTrackablePath('/about'), true);
    assert.equal(isTrackablePath('/console/traffic'), false);
    assert.equal(isTrackablePath('/api/admin/traffic'), false);
    assert.equal(isTrackablePath('/mcp/wire'), false);
    assert.equal(isTrackablePath('/health'), false);
    assert.equal(isTrackablePath('/openapi.yaml'), false);

    assert.equal(classifyTrafficPath('/'), 'wire_home');
    assert.equal(classifyTrafficPath('/wire/x'), 'wire_article');
    assert.equal(classifyTrafficPath('/topic/ai'), 'wire_topic');
    assert.equal(classifyTrafficPath('/entity/openai'), 'wire_entity');
    assert.equal(classifyTrafficPath('/sites/archive2050'), 'site_hub');
    assert.equal(classifyTrafficPath('/about'), 'hub_page');

    assert.equal(parseTrafficDays('7'), 7);
    assert.equal(parseTrafficDays(undefined), 30);
    assert.equal(parseTrafficDays('10'), null);
    assert.equal(parseTrafficDays('abc'), null);

    const now = Date.UTC(2026, 11, 17, 2, 0, 0); // 2026-12-17 10:00 Asia/Shanghai
    assert.equal(trafficDayKey(now), '2026-12-17');
    assert.equal(trafficDayKey(Date.UTC(2026, 11, 17, 16, 30, 0)), '2026-12-18');
  });

  test('browser navigation evidence separates real navigations from spoofed UAs', () => {
    assert.equal(scoreBrowserEvidence(BROWSER_NAV_HEADERS), 7);
    assert.equal(scoreBrowserEvidence({ accept: '*/*' }), 0);
    assert.equal(scoreBrowserEvidence({ accept: '*/*', 'accept-encoding': 'gzip, deflate' }), 1);
    assert.equal(scoreBrowserEvidence(undefined), 0);

    assert.deepEqual(classifyTrafficRequest(HUMAN_UA, BROWSER_NAV_HEADERS), {
      uaClass: 'human',
      crawlerId: null,
      evidence: 7,
    });
    // Chrome UA with fetch/script defaults: no text/html accept, no Sec-Fetch-*.
    const spoofed = classifyTrafficRequest(HUMAN_UA, {
      accept: '*/*',
      'accept-encoding': 'gzip, deflate',
      'sec-fetch-mode': 'cors',
    });
    assert.equal(spoofed.uaClass, 'suspicious');
    assert.equal(spoofed.evidence, 1);
    // Accept: text/html alone is not enough — needs evidence >= 3.
    assert.equal(
      classifyTrafficRequest(HUMAN_UA, { accept: 'text/html', 'accept-language': 'en' }).uaClass,
      'suspicious'
    );
    // Known crawlers and CLI clients keep their original class even with browser headers.
    assert.equal(classifyTrafficRequest(GPTBOT_UA, BROWSER_NAV_HEADERS).uaClass, 'crawler');
    assert.equal(classifyTrafficRequest('curl/8.5.0', BROWSER_NAV_HEADERS).uaClass, 'bot');

    assert.equal(isBrowserAssetPath('/assets/index-DhgRp1jN.js'), true);
    assert.equal(isBrowserAssetPath('/assets/index-F84U8ROM.css'), true);
    assert.equal(isBrowserAssetPath('/silicon-view-engine.js'), true);
    assert.equal(isBrowserAssetPath('/silicon-view-engine.css'), true);
    assert.equal(isBrowserAssetPath('/style.css'), false);
    assert.equal(isBrowserAssetPath('/og.png'), false);
  });

  test('aggregates PV, UV, human/crawler split, top pages and dimensions', () => {
    const NOW = Date.UTC(2026, 11, 17, 2, 0, 0);
    const DAY_MS = 86400000;

    // Ancient row (200 days old) must be pruned by the next write.
    recordPageView({ path: '/ancient', ua: HUMAN_UA, ip: '203.0.113.99', nowMs: NOW - 200 * DAY_MS });

    recordPageView({
      path: '/',
      ua: HUMAN_UA,
      ip: '203.0.113.10',
      referer: 'https://www.google.com/search?q=silinex',
      selfHost: 'silinex.xyz',
      country: 'US',
      nowMs: NOW,
    });
    recordPageView({
      path: '/',
      ua: HUMAN_UA,
      ip: '203.0.113.10',
      selfHost: 'silinex.xyz',
      country: 'US',
      nowMs: NOW + 1000,
    });
    recordPageView({
      path: '/wire/alpha',
      ua: MOBILE_UA,
      ip: '203.0.113.20',
      referer: 'https://silinex.xyz/about',
      selfHost: 'silinex.xyz',
      country: 'CN',
      nowMs: NOW + 2000,
    });
    recordPageView({
      path: '/',
      ua: GPTBOT_UA,
      ip: '203.0.113.30',
      country: 'US',
      nowMs: NOW + 3000,
    });
    recordPageView({
      path: '/about',
      ua: HUMAN_UA,
      ip: '203.0.113.10',
      selfHost: 'silinex.xyz',
      nowMs: NOW - DAY_MS,
    });

    const ancient = getDb()
      .prepare(`SELECT COUNT(*) AS n FROM page_views WHERE path = '/ancient'`)
      .get() as { n: number };
    assert.equal(ancient.n, 0, 'rows older than the retention window are pruned');

    const summary = getTrafficSummary(7, NOW);
    assert.equal(summary.days, 7);
    assert.equal(summary.timezone, 'Asia/Shanghai');
    assert.equal(summary.range.to, '2026-12-17');
    assert.equal(summary.range.from, '2026-12-11');

    // Totals across the 7-day window: 4 human + 1 crawler = 5 PV.
    assert.equal(summary.totals.pv, 5);
    assert.equal(summary.totals.humanPv, 4);
    assert.equal(summary.totals.botPv, 1);
    // Same visitor_hash within a day dedupes UV: A, B (human), C (crawler) today + D yesterday.
    // The visitor hash rotates daily, so D counts as a separate unique visitor from A.
    assert.equal(summary.totals.uv, 4);
    assert.equal(summary.totals.humanUv, 3);

    assert.equal(summary.today.day, '2026-12-17');
    assert.equal(summary.today.pv, 4);
    assert.equal(summary.today.uv, 3);
    assert.equal(summary.today.humanPv, 3);
    assert.equal(summary.today.humanUv, 2);
    assert.equal(summary.yesterday.pv, 1);
    assert.equal(summary.yesterday.uv, 1);

    assert.equal(summary.series.length, 7);
    assert.equal(summary.series[0]!.day, '2026-12-11');
    assert.equal(summary.series[0]!.pv, 0);
    assert.equal(summary.series[6]!.day, '2026-12-17');
    assert.equal(summary.series[6]!.pv, 4);
    assert.equal(summary.series[5]!.day, '2026-12-16');
    assert.equal(summary.series[5]!.pv, 1);

    assert.deepEqual(summary.topPages, [
      { path: '/', routeGroup: 'wire_home', pv: 2, uv: 1 },
      { path: '/about', routeGroup: 'hub_page', pv: 1, uv: 1 },
      { path: '/wire/alpha', routeGroup: 'wire_article', pv: 1, uv: 1 },
    ]);
    assert.deepEqual(summary.referrers, [
      { host: 'direct', pv: 3 },
      { host: 'google.com', pv: 1 },
    ]);
    assert.deepEqual(summary.devices, [
      { device: 'desktop', pv: 3 },
      { device: 'mobile', pv: 1 },
    ]);
    assert.deepEqual(summary.browsers, [
      { browser: 'chrome', pv: 3 },
      { browser: 'safari', pv: 1 },
    ]);
    assert.deepEqual(summary.countries, [
      { country: 'US', pv: 2 },
      { country: 'CN', pv: 1 },
      { country: 'unknown', pv: 1 },
    ]);
    assert.deepEqual(summary.crawlers, [{ name: 'GPTBot', hits: 1 }]);
    assert.match(summary.note, /Crawlers\/bots are counted separately/);
  });

  async function withApp(run: (base: string) => Promise<void>) {
    const app = express();
    app.use(createTrafficMiddleware());
    app.use(createTrafficAssetMiddleware());
    app.get('/', (_req, res) => res.type('html').send('<html><body>home</body></html>'));
    app.get('/docs', (_req, res) => res.type('html').send('<html><body>docs</body></html>'));
    app.post('/docs', (_req, res) => res.type('html').send('<html><body>posted</body></html>'));
    app.get('/console/traffic', (_req, res) => res.type('html').send('<html>console</html>'));
    app.get('/missing', (_req, res) => res.status(404).type('html').send('<html>404</html>'));
    app.get('/style.css', (_req, res) => res.type('css').send('body{}'));
    app.get('/assets/app.js', (_req, res) => res.type('js').send('console.log(1);'));
    app.get('/api/ping', (_req, res) => res.json({ ok: true }));
    app.use('/api', createAuthMiddleware({ openMode: false, operatorKey: OPERATOR_KEY }));
    app.use('/api', createApiRouter({ openMode: false }));
    app.use(apiErrorHandler);

    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      await run(`http://127.0.0.1:${port}`);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  }

  test('middleware records only public HTML page views', async () => {
    const count = (where: string) =>
      (getDb().prepare(`SELECT COUNT(*) AS n FROM page_views WHERE ${where}`).get() as { n: number }).n;

    const docsBefore = count(`path = '/docs'`);
    const ignoredBefore = count(
      `path IN ('/console/traffic', '/missing', '/style.css', '/api/ping')`
    );

    await withApp(async (base) => {
      const human = await fetch(`${base}/docs`, {
        headers: {
          'User-Agent': HUMAN_UA,
          Referer: 'https://news.ycombinator.com/item?id=1',
          ...BROWSER_NAV_HEADERS,
        },
      });
      assert.equal(human.status, 200);
      const bot = await fetch(`${base}/docs`, { headers: { 'User-Agent': GPTBOT_UA } });
      assert.equal(bot.status, 200);
      assert.equal((await fetch(`${base}/console/traffic`)).status, 200);
      assert.equal((await fetch(`${base}/missing`)).status, 404);
      assert.equal((await fetch(`${base}/style.css`)).status, 200);
      assert.equal((await fetch(`${base}/api/ping`)).status, 200);
      assert.equal(
        (await fetch(`${base}/docs`, { method: 'POST', headers: { 'User-Agent': HUMAN_UA } })).status,
        200
      );
    });

    assert.equal(count(`path = '/docs'`) - docsBefore, 2, 'only the two HTML GETs are recorded');
    assert.equal(
      count(`path IN ('/console/traffic', '/missing', '/style.css', '/api/ping')`) - ignoredBefore,
      0,
      'console, 404, static assets and API responses are not recorded'
    );

    const latest = getDb()
      .prepare(
        `SELECT path, ua_class, crawler_id, device, referrer_host FROM page_views
         WHERE path = '/docs' ORDER BY id DESC LIMIT 2`
      )
      .all() as Array<{
      path: string;
      ua_class: string;
      crawler_id: string | null;
      device: string;
      referrer_host: string | null;
    }>;
    assert.equal(latest.length, 2);
    const crawlerRow = latest.find((r) => r.ua_class === 'crawler');
    const humanRow = latest.find((r) => r.ua_class === 'human');
    assert.ok(crawlerRow);
    assert.equal(crawlerRow!.crawler_id, 'GPTBot');
    assert.ok(humanRow);
    assert.equal(humanRow!.device, 'desktop');
    assert.equal(humanRow!.referrer_host, 'news.ycombinator.com');
  });

  test('middleware keeps the original path when downstream rewrites req.url', async () => {
    const app = express();
    app.use(createTrafficMiddleware());
    app.use((req, _res, next) => {
      if (req.url === '/rewritten-check') req.url = '/index.html';
      next();
    });
    app.get('/index.html', (_req, res) => res.type('html').send('<html><body>shell</body></html>'));

    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const res = await fetch(`http://127.0.0.1:${port}/rewritten-check`, {
        headers: { 'User-Agent': HUMAN_UA },
      });
      assert.equal(res.status, 200);
      await res.text();
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }

    const row = getDb()
      .prepare(`SELECT path FROM page_views WHERE path = '/rewritten-check' ORDER BY id DESC LIMIT 1`)
      .get() as { path: string } | undefined;
    assert.ok(row, 'original path is recorded, not the rewritten /index.html');
    assert.equal(row!.path, '/rewritten-check');
  });

  test('UA-spoofing automation stays suspicious until it loads browser assets', async () => {
    resetVerifiedVisitorsForTest();
    const day = trafficDayKey();
    const spoofIp = '203.0.113.77';
    const visitorHash = trafficVisitorHash(day, spoofIp, HUMAN_UA);
    const rowFor = () =>
      getDb()
        .prepare(
          `SELECT ua_class, evidence, browser_verified FROM page_views
           WHERE day = ? AND visitor_hash = ? AND path = '/docs'
           ORDER BY id DESC LIMIT 1`
        )
        .get(day, visitorHash) as
        | { ua_class: string; evidence: number; browser_verified: number }
        | undefined;

    const before = getTrafficSummary(7);

    await withApp(async (base) => {
      const headers = { 'User-Agent': HUMAN_UA, 'X-Forwarded-For': spoofIp };
      const spoof = await fetch(`${base}/docs`, { headers });
      assert.equal(spoof.status, 200);
    });

    const suspiciousRow = rowFor();
    assert.ok(suspiciousRow, 'spoofed request is recorded');
    assert.equal(suspiciousRow!.ua_class, 'suspicious');
    assert.ok(suspiciousRow!.evidence <= 2, 'script defaults carry almost no browser evidence');
    assert.equal(suspiciousRow!.browser_verified, 0);

    const afterSpoof = getTrafficSummary(7);
    assert.equal(afterSpoof.totals.suspiciousPv - before.totals.suspiciousPv, 1);
    assert.equal(afterSpoof.totals.humanPv - before.totals.humanPv, 0);
    assert.equal(afterSpoof.totals.botPv - before.totals.botPv, 1);
    const suspectedEntry = afterSpoof.crawlers.find((c) => c.name === 'suspected-bot');
    assert.ok(suspectedEntry && suspectedEntry.hits >= 1);

    // Loading the JS bundle upgrades the same day|ip|ua visitor to human.
    await withApp(async (base) => {
      const headers = { 'User-Agent': HUMAN_UA, 'X-Forwarded-For': spoofIp };
      const asset = await fetch(`${base}/assets/app.js`, { headers });
      assert.equal(asset.status, 200);
    });
    const upgraded = rowFor();
    assert.equal(upgraded!.ua_class, 'human');
    assert.equal(upgraded!.browser_verified, 1);

    // A follow-up page view from the verified visitor stays human even if assets are cached.
    await withApp(async (base) => {
      const headers = { 'User-Agent': HUMAN_UA, 'X-Forwarded-For': spoofIp };
      const next = await fetch(`${base}/docs`, { headers });
      assert.equal(next.status, 200);
    });
    const verifiedRow = rowFor();
    assert.equal(verifiedRow!.ua_class, 'human');
    assert.equal(verifiedRow!.browser_verified, 1);

    const afterVerify = getTrafficSummary(7);
    assert.equal(afterVerify.totals.suspiciousPv, before.totals.suspiciousPv);
    assert.equal(afterVerify.totals.humanPv - before.totals.humanPv, 2);
  });

  test('GET /api/admin/traffic is admin-only and validates days', async () => {
    const admin = store.registerAccount({ email: 'traffic-admin@example.com', password: 'password1' });
    assert.equal(admin.ok, true);
    if (!admin.ok) return;
    assert.equal(admin.account.role, 'admin');

    const user = store.registerAccount({ email: 'traffic-user@example.com', password: 'password1' });
    assert.equal(user.ok, true);
    if (!user.ok) return;
    assert.equal(user.account.role, 'user');

    const agent = store.registerAgentToken('traffic-agent', {}, 'default');
    assert.equal(agent.ok, true);
    if (!agent.ok) return;

    await withApp(async (base) => {
      const anon = await fetch(`${base}/api/admin/traffic`);
      assert.equal(anon.status, 401);

      const asUser = await fetch(`${base}/api/admin/traffic`, {
        headers: { Authorization: `Bearer ${user.token}` },
      });
      assert.equal(asUser.status, 403);

      const asAgent = await fetch(`${base}/api/admin/traffic`, {
        headers: { 'X-API-Key': agent.token },
      });
      assert.equal(asAgent.status, 403);

      const asAdminAccount = await fetch(`${base}/api/admin/traffic`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(asAdminAccount.status, 200);

      const asOperator = await fetch(`${base}/api/admin/traffic?days=7`, {
        headers: { Authorization: `Bearer ${OPERATOR_KEY}` },
      });
      assert.equal(asOperator.status, 200);
      const body = (await asOperator.json()) as {
        days: number;
        timezone: string;
        series: unknown[];
        totals: { pv: number };
        note: string;
      };
      assert.equal(body.days, 7);
      assert.equal(body.timezone, 'Asia/Shanghai');
      assert.equal(body.series.length, 7);
      assert.equal(typeof body.totals.pv, 'number');
      assert.match(body.note, /No raw IP is stored/);

      const bad = await fetch(`${base}/api/admin/traffic?days=10`, {
        headers: { Authorization: `Bearer ${OPERATOR_KEY}` },
      });
      assert.equal(bad.status, 400);
    });
  });
});
