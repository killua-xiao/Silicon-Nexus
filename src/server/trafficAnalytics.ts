/**
 * First-party traffic analytics for public HTML pages.
 * Records page views into SQLite (`page_views`) and aggregates them for the
 * admin-only /console/traffic console. No raw IP is stored: unique visitors use
 * a daily-rotating visitor hash. Crawlers/bots are counted separately from humans.
 */
import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import geoip from 'geoip-lite';
import { getDb } from './db.ts';
import { detectCrawler } from './crawlDetect.ts';

export const TRAFFIC_TIMEZONE = 'Asia/Shanghai';
export const TRAFFIC_RETENTION_DAYS = 90;
export const TRAFFIC_MAX_ROWS = 200_000;
export const TRAFFIC_RANGE_DAYS = [7, 14, 30, 90] as const;
export const TRAFFIC_DEFAULT_DAYS = 30;
export const TRAFFIC_HONEST_NOTE =
  'Observed HTML page requests (GET 200/304) on this node. Console, API, MCP, static assets and machine surfaces are excluded. Crawlers/bots are counted separately from humans. No raw IP is stored.';

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

export type TrafficRouteGroup =
  | 'wire_home'
  | 'wire_article'
  | 'wire_topic'
  | 'wire_entity'
  | 'site_hub'
  | 'hub_page';

export type TrafficUaClass = 'human' | 'crawler' | 'bot';
export type TrafficDevice = 'desktop' | 'mobile' | 'tablet';

export type TrafficDayPoint = {
  day: string;
  pv: number;
  uv: number;
  humanPv: number;
  humanUv: number;
};

export type TrafficSummary = {
  at: string;
  days: number;
  timezone: string;
  range: { from: string; to: string };
  totals: {
    pv: number;
    uv: number;
    humanPv: number;
    humanUv: number;
    botPv: number;
  };
  today: { day: string; pv: number; uv: number; humanPv: number; humanUv: number };
  yesterday: { day: string; pv: number; uv: number };
  series: TrafficDayPoint[];
  topPages: Array<{ path: string; routeGroup: string; pv: number; uv: number }>;
  referrers: Array<{ host: string; pv: number }>;
  devices: Array<{ device: string; pv: number }>;
  browsers: Array<{ browser: string; pv: number }>;
  countries: Array<{ country: string; pv: number }>;
  crawlers: Array<{ name: string; hits: number }>;
  note: string;
};

export function ensureTrafficSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS page_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      day TEXT NOT NULL,
      path TEXT NOT NULL,
      route_group TEXT NOT NULL,
      referrer_host TEXT,
      ua_class TEXT NOT NULL,
      crawler_id TEXT,
      device TEXT NOT NULL,
      browser TEXT NOT NULL,
      country TEXT,
      visitor_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_page_views_day ON page_views(day);
    CREATE INDEX IF NOT EXISTS idx_page_views_day_path ON page_views(day, path);
  `);
}

/** Calendar day in Asia/Shanghai (UTC+8), formatted YYYY-MM-DD. */
export function trafficDayKey(ms: number = Date.now()): string {
  return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function classifyTrafficPath(pathname: string): TrafficRouteGroup {
  if (!pathname || pathname === '/') return 'wire_home';
  if (pathname.startsWith('/wire/')) return 'wire_article';
  if (pathname.startsWith('/topic/')) return 'wire_topic';
  if (pathname.startsWith('/entity/')) return 'wire_entity';
  if (pathname.startsWith('/sites/')) return 'site_hub';
  return 'hub_page';
}

/** Only public HTML page paths are tracked; console/API/MCP/health/openapi are excluded. */
export function isTrackablePath(pathname: string): boolean {
  if (!pathname || !pathname.startsWith('/')) return false;
  return !/^\/(api|mcp|console|health|ready|openapi)(\/|$|\.)/.test(pathname);
}

const GENERIC_BOT_RE =
  /bot\b|crawler|spider|slurp|curl\/|wget\/|python-requests|python-urllib|httpx|go-http-client|okhttp|node-fetch|undici|axios|headlesschrome|phantomjs|scrapy|lighthouse|pingdom|uptime/i;

export function classifyTrafficUa(ua: string): { uaClass: TrafficUaClass; crawlerId: string | null } {
  const value = ua || '';
  const known = detectCrawler(value);
  if (known) return { uaClass: 'crawler', crawlerId: known };
  if (!value.trim() || GENERIC_BOT_RE.test(value)) return { uaClass: 'bot', crawlerId: null };
  return { uaClass: 'human', crawlerId: null };
}

export function detectTrafficDevice(ua: string): TrafficDevice {
  const value = ua || '';
  if (/ipad|tablet|playbook|silk/i.test(value)) return 'tablet';
  if (/mobi|iphone|ipod|android|blackberry|windows phone/i.test(value)) return 'mobile';
  return 'desktop';
}

export function detectTrafficBrowser(ua: string): string {
  const value = ua || '';
  if (/edg\//i.test(value)) return 'edge';
  if (/opr\/|opera/i.test(value)) return 'opera';
  if (/firefox\/|fxios/i.test(value)) return 'firefox';
  if (/chrome\/|crios/i.test(value)) return 'chrome';
  if (/safari\//i.test(value)) return 'safari';
  if (/curl|wget|python|httpx|go-http|node|axios|undici/i.test(value)) return 'cli';
  return 'other';
}

/** Referrer host only (never full URL). Same-host/internal referrers collapse to direct (null). */
export function extractReferrerHost(
  referer: string | null | undefined,
  selfHost?: string | null
): string | null {
  if (!referer) return null;
  try {
    const host = new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
    if (!host) return null;
    const self = (selfHost || '')
      .toLowerCase()
      .replace(/^www\./, '')
      .split(':')[0];
    if (self && host === self) return null;
    return host.slice(0, 120);
  } catch {
    return null;
  }
}

function clientIp(req: Request): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.length > 0) return xf.split(',')[0].trim();
  if (Array.isArray(xf) && xf[0]) return String(xf[0]).split(',')[0].trim();
  return (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function isPrivateIp(ip: string): boolean {
  if (!ip || ip === '::1' || ip === '127.0.0.1') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }
  const m = /^172\.(\d+)\./.exec(ip);
  if (m) {
    const n = Number(m[1]);
    if (n >= 16 && n <= 31) return true;
  }
  return false;
}

const COUNTRY_HEADERS = [
  'cf-ipcountry',
  'x-country-code',
  'x-vercel-ip-country',
  'cloudfront-viewer-country',
];

function countryForRequest(req: Request, ip: string): string | null {
  for (const name of COUNTRY_HEADERS) {
    const raw = req.headers[name];
    const value = String(Array.isArray(raw) ? raw[0] : raw || '')
      .trim()
      .toUpperCase();
    if (/^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'T1') return value;
  }
  if (!ip || isPrivateIp(ip)) return null;
  try {
    return geoip.lookup(ip)?.country || null;
  } catch {
    return null;
  }
}

export type PageViewInput = {
  path: string;
  referer?: string | null;
  ua?: string | null;
  ip?: string | null;
  country?: string | null;
  selfHost?: string | null;
  nowMs?: number;
};

let writesSincePrune = 0;

function enforceRowCap(): void {
  try {
    const db = getDb();
    db.prepare(
      `DELETE FROM page_views
       WHERE id NOT IN (
         SELECT id FROM page_views ORDER BY id DESC LIMIT ?
       )`
    ).run(TRAFFIC_MAX_ROWS);
  } catch {
    // ignore
  }
}

/** Record one page view. Never throws: analytics must not break the response path. */
export function recordPageView(input: PageViewInput): boolean {
  try {
    ensureTrafficSchema();
    const db = getDb();
    const nowMs = typeof input.nowMs === 'number' ? input.nowMs : Date.now();
    const day = trafficDayKey(nowMs);
    const rawPath = String(input.path || '/').split('?')[0].split('#')[0] || '/';
    const path = (rawPath.length > 240 ? rawPath.slice(0, 240) : rawPath) || '/';
    const ua = String(input.ua || '');
    const ip = String(input.ip || '');
    const { uaClass, crawlerId } = classifyTrafficUa(ua);
    const visitorHash = crypto
      .createHash('sha256')
      .update(`silinex-traffic-v1|${day}|${ip}|${ua}`)
      .digest('hex')
      .slice(0, 16);

    db.prepare(
      `INSERT INTO page_views
        (created_at, day, path, route_group, referrer_host, ua_class, crawler_id, device, browser, country, visitor_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      new Date(nowMs).toISOString(),
      day,
      path,
      classifyTrafficPath(path),
      extractReferrerHost(input.referer, input.selfHost),
      uaClass,
      crawlerId,
      detectTrafficDevice(ua),
      detectTrafficBrowser(ua),
      input.country ? String(input.country).toUpperCase().slice(0, 2) : null,
      visitorHash
    );

    // Cheap indexed prune of rows older than the retention window.
    const cutoff = trafficDayKey(nowMs - TRAFFIC_RETENTION_DAYS * 86400000);
    db.prepare(`DELETE FROM page_views WHERE day < ?`).run(cutoff);

    writesSincePrune += 1;
    if (writesSincePrune >= 200) {
      writesSincePrune = 0;
      enforceRowCap();
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Express middleware: records finished public HTML page responses.
 * Only GET/HEAD, 200/304, Content-Type text/html, non-excluded paths.
 */
export function createTrafficMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // Capture at request entry: downstream middleware (e.g. Vite dev) may rewrite req.url.
    const path = req.path || '/';
    if (!isTrackablePath(path)) return next();
    const ip = clientIp(req);
    const input = {
      path,
      referer: req.get('referer') || null,
      ua: req.get('user-agent') || '',
      ip,
      country: countryForRequest(req, ip),
      selfHost: req.get('host') || null,
    };
    res.on('finish', () => {
      try {
        if (res.statusCode !== 200 && res.statusCode !== 304) return;
        const contentType = String(res.getHeader('content-type') || '').toLowerCase();
        if (!contentType.includes('text/html')) return;
        recordPageView(input);
      } catch {
        // Analytics must never break the response path.
      }
    });
    next();
  };
}

export function parseTrafficDays(raw: unknown): number | null {
  if (raw == null || raw === '') return TRAFFIC_DEFAULT_DAYS;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  return (TRAFFIC_RANGE_DAYS as readonly number[]).includes(n) ? n : null;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

type TotalsRow = {
  pv: number | null;
  uv: number | null;
  human_pv: number | null;
  human_uv: number | null;
  bot_pv: number | null;
};

const TOTALS_SELECT = `
  SELECT COUNT(*) AS pv,
         COUNT(DISTINCT visitor_hash) AS uv,
         SUM(CASE WHEN ua_class = 'human' THEN 1 ELSE 0 END) AS human_pv,
         COUNT(DISTINCT CASE WHEN ua_class = 'human' THEN visitor_hash END) AS human_uv,
         SUM(CASE WHEN ua_class != 'human' THEN 1 ELSE 0 END) AS bot_pv
  FROM page_views`;

export function getTrafficSummary(daysInput: unknown = TRAFFIC_DEFAULT_DAYS, nowMs: number = Date.now()): TrafficSummary {
  ensureTrafficSchema();
  const db = getDb();
  const parsed = parseTrafficDays(daysInput);
  const days = parsed ?? TRAFFIC_DEFAULT_DAYS;
  const today = trafficDayKey(nowMs);
  const yesterday = trafficDayKey(nowMs - 86400000);
  const startDay = trafficDayKey(nowMs - (days - 1) * 86400000);

  const rangeRow = db
    .prepare(`${TOTALS_SELECT} WHERE day >= ? AND day <= ?`)
    .get(startDay, today) as TotalsRow | undefined;
  const todayRow = db.prepare(`${TOTALS_SELECT} WHERE day = ?`).get(today) as TotalsRow | undefined;
  const yesterdayRow = db
    .prepare(`SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv FROM page_views WHERE day = ?`)
    .get(yesterday) as { pv: number | null; uv: number | null } | undefined;

  const seriesRows = db
    .prepare(
      `SELECT day, COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv,
              SUM(CASE WHEN ua_class = 'human' THEN 1 ELSE 0 END) AS human_pv,
              COUNT(DISTINCT CASE WHEN ua_class = 'human' THEN visitor_hash END) AS human_uv
       FROM page_views WHERE day >= ? AND day <= ?
       GROUP BY day ORDER BY day ASC`
    )
    .all(startDay, today) as Array<{
    day: string;
    pv: number;
    uv: number;
    human_pv: number | null;
    human_uv: number | null;
  }>;
  const byDay = new Map(seriesRows.map((r) => [r.day, r]));
  const series: TrafficDayPoint[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = trafficDayKey(nowMs - i * 86400000);
    const row = byDay.get(day);
    series.push({
      day,
      pv: num(row?.pv),
      uv: num(row?.uv),
      humanPv: num(row?.human_pv),
      humanUv: num(row?.human_uv),
    });
  }

  const topPages = (
    db
      .prepare(
        `SELECT path, route_group AS routeGroup, COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv
         FROM page_views
         WHERE day >= ? AND day <= ? AND ua_class = 'human'
         GROUP BY path, route_group
         ORDER BY pv DESC, path ASC
         LIMIT 15`
      )
      .all(startDay, today) as Array<{ path: string; routeGroup: string; pv: number; uv: number }>
  ).map((r) => ({ path: r.path, routeGroup: r.routeGroup, pv: num(r.pv), uv: num(r.uv) }));

  const referrers = (
    db
      .prepare(
        `SELECT COALESCE(referrer_host, '') AS host, COUNT(*) AS pv
         FROM page_views
         WHERE day >= ? AND day <= ? AND ua_class = 'human'
         GROUP BY host ORDER BY pv DESC, host ASC LIMIT 10`
      )
      .all(startDay, today) as Array<{ host: string; pv: number }>
  ).map((r) => ({ host: r.host || 'direct', pv: num(r.pv) }));

  const devices = (
    db
      .prepare(
        `SELECT device, COUNT(*) AS pv
         FROM page_views
         WHERE day >= ? AND day <= ? AND ua_class = 'human'
         GROUP BY device ORDER BY pv DESC, device ASC`
      )
      .all(startDay, today) as Array<{ device: string; pv: number }>
  ).map((r) => ({ device: r.device, pv: num(r.pv) }));

  const browsers = (
    db
      .prepare(
        `SELECT browser, COUNT(*) AS pv
         FROM page_views
         WHERE day >= ? AND day <= ? AND ua_class = 'human'
         GROUP BY browser ORDER BY pv DESC, browser ASC LIMIT 8`
      )
      .all(startDay, today) as Array<{ browser: string; pv: number }>
  ).map((r) => ({ browser: r.browser, pv: num(r.pv) }));

  const countries = (
    db
      .prepare(
        `SELECT COALESCE(country, '') AS country, COUNT(*) AS pv
         FROM page_views
         WHERE day >= ? AND day <= ? AND ua_class = 'human'
         GROUP BY country
         ORDER BY pv DESC, CASE WHEN country IS NULL OR country = '' THEN 1 ELSE 0 END ASC, country ASC
         LIMIT 10`
      )
      .all(startDay, today) as Array<{ country: string; pv: number }>
  ).map((r) => ({ country: r.country || 'unknown', pv: num(r.pv) }));

  const crawlers = (
    db
      .prepare(
        `SELECT COALESCE(crawler_id, CASE WHEN ua_class = 'bot' THEN 'other-bot' ELSE 'unknown' END) AS name,
                COUNT(*) AS hits
         FROM page_views
         WHERE day >= ? AND day <= ? AND ua_class != 'human'
         GROUP BY name ORDER BY hits DESC, name ASC LIMIT 10`
      )
      .all(startDay, today) as Array<{ name: string; hits: number }>
  ).map((r) => ({ name: r.name, hits: num(r.hits) }));

  return {
    at: new Date(nowMs).toISOString(),
    days,
    timezone: TRAFFIC_TIMEZONE,
    range: { from: startDay, to: today },
    totals: {
      pv: num(rangeRow?.pv),
      uv: num(rangeRow?.uv),
      humanPv: num(rangeRow?.human_pv),
      humanUv: num(rangeRow?.human_uv),
      botPv: num(rangeRow?.bot_pv),
    },
    today: {
      day: today,
      pv: num(todayRow?.pv),
      uv: num(todayRow?.uv),
      humanPv: num(todayRow?.human_pv),
      humanUv: num(todayRow?.human_uv),
    },
    yesterday: { day: yesterday, pv: num(yesterdayRow?.pv), uv: num(yesterdayRow?.uv) },
    series,
    topPages,
    referrers,
    devices,
    browsers,
    countries,
    crawlers,
    note: TRAFFIC_HONEST_NOTE,
  };
}
