/**
 * Retention modules: Related Signals, Silicon Attention Radar,
 * Bot UA distribution, Daily Silicon Brief subscribe, and Agent Telemetry Glass.
 */
import crypto from 'crypto';
import type { Locale } from '../i18n/messages.ts';
import { listRecentAgentAccess, type AgentAccessRecord } from './agentAccessLog.ts';
import { getDb } from './db.ts';
import { ARCHITECTURE_SLUGS, categoryLabel, cleanWireHeadline, escapeHtml, wireHref } from './wirePortalUi.ts';
import {
  getPublishedArticleBySlug,
  listPublishedArticles,
} from './wireStore.ts';
import type { WireArticle, WireCategorySlug } from './wireTypes.ts';
import { isWireCategorySlug, wireCategory } from './wireTypes.ts';

const DIVERGENCE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type DivergenceRow = {
  slug: string;
  headline: string;
  category: WireCategorySlug;
  human: number;
  bot: number;
  ratio: number;
};

export type BotUaRow = {
  crawlerId: string;
  hits: number;
  topCategory: WireCategorySlug | null;
  topCategoryHits: number;
};

export type SubscribeResult =
  | { ok: true; status: 'created' | 'exists' | 'reactivated' }
  | { ok: false; error: string };

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

/** Score related candidates by entity overlap, then same category + recency. */
export function scoreRelatedArticle(seed: WireArticle, candidate: WireArticle): number {
  if (candidate.slug === seed.slug) return -1;
  if (ARCHITECTURE_SLUGS.has(candidate.slug)) return -1;
  const entities = new Set((seed.entities || []).map((e) => e.toLowerCase()));
  let score = 0;
  for (const e of candidate.entities || []) {
    if (entities.has(e.toLowerCase())) score += 4;
  }
  if (candidate.category === seed.category) score += 2;
  if (seed.signalType && candidate.signalType === seed.signalType) score += 1;
  const t = Date.parse(candidate.datePublished);
  if (Number.isFinite(t)) {
    const ageDays = (Date.now() - t) / (24 * 60 * 60 * 1000);
    if (ageDays <= 2) score += 2;
    else if (ageDays <= 7) score += 1;
  }
  return score;
}

export function pickRelatedSignals(seed: WireArticle, pool: WireArticle[], limit = 3): WireArticle[] {
  const ranked = pool
    .map((a) => ({ a, score: scoreRelatedArticle(seed, a) }))
    .filter((x) => x.score > 0)
    .sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score;
      return String(y.a.datePublished).localeCompare(String(x.a.datePublished));
    });
  const out = ranked.slice(0, limit).map((x) => x.a);
  if (out.length >= limit) return out;
  // Soft fill: same category recent, then any recent non-architecture.
  const used = new Set([seed.slug, ...out.map((a) => a.slug)]);
  const fillers = pool
    .filter((a) => !used.has(a.slug) && !ARCHITECTURE_SLUGS.has(a.slug))
    .sort((a, b) => {
      const cat = (b.category === seed.category ? 1 : 0) - (a.category === seed.category ? 1 : 0);
      if (cat) return cat;
      return String(b.datePublished).localeCompare(String(a.datePublished));
    });
  for (const a of fillers) {
    out.push(a);
    if (out.length >= limit) break;
  }
  return out;
}

export function listRelatedSignals(seed: WireArticle, limit = 3): WireArticle[] {
  const pool = listPublishedArticles({ limit: 100 });
  return pickRelatedSignals(seed, pool, limit);
}

function divergenceRatio(bot: number, human: number): number {
  return bot / Math.max(human, 1);
}

/**
 * Silicon-heavy signals: high bot attention, low human reads.
 * Window uses last_seen_at or date_published within `days`.
 */
export function listSiliconDivergence(options?: {
  days?: number;
  limit?: number;
}): DivergenceRow[] {
  const days = Math.min(Math.max(options?.days ?? 7, 1), 30);
  const limit = Math.min(Math.max(options?.limit ?? 8, 1), 20);
  let db;
  try {
    db = getDb();
  } catch {
    return [];
  }
  const since = isoDaysAgo(days);
  const rows = db
    .prepare(
      `SELECT a.slug, a.headline, a.headline_zh, a.category,
              COALESCE(SUM(CASE WHEN o.audience = 'human' THEN o.hits ELSE 0 END), 0) AS human,
              COALESCE(SUM(CASE WHEN o.audience = 'bot' THEN o.hits ELSE 0 END), 0) AS bot
       FROM articles a
       INNER JOIN article_observations o ON o.article_id = a.id
       WHERE a.status = 'published'
         AND (
           COALESCE(o.last_seen_at, '') >= ?
           OR a.date_published >= ?
         )
       GROUP BY a.id
       HAVING bot >= 1
       ORDER BY (CAST(bot AS REAL) / CASE WHEN human < 1 THEN 1 ELSE human END) DESC,
                bot DESC,
                a.date_published DESC
       LIMIT ?`
    )
    .all(since, since, limit * 3) as Array<{
    slug: string;
    headline: string;
    headline_zh: string | null;
    category: string;
    human: number;
    bot: number;
  }>;

  return rows
    .filter((r) => !ARCHITECTURE_SLUGS.has(r.slug))
    .map((r) => {
      const human = Number(r.human) || 0;
      const bot = Number(r.bot) || 0;
      const category = isWireCategorySlug(r.category) ? r.category : 'wire';
      return {
        slug: r.slug,
        headline: r.headline || r.headline_zh || r.slug,
        category,
        human,
        bot,
        ratio: divergenceRatio(bot, human),
      };
    })
    .filter((r) => r.ratio >= 1.5 || (r.bot >= 3 && r.human <= 1))
    .sort((a, b) => b.ratio - a.ratio || b.bot - a.bot)
    .slice(0, limit);
}

/** Fallback when observation window is sparse: use in-memory article observations. */
export function divergenceFromArticles(articles: WireArticle[], limit = 8): DivergenceRow[] {
  const cutoff = Date.now() - DIVERGENCE_WINDOW_MS;
  return articles
    .filter((a) => !ARCHITECTURE_SLUGS.has(a.slug))
    .filter((a) => {
      const pub = Date.parse(a.datePublished);
      const seen = a.observations.lastSeenAt ? Date.parse(a.observations.lastSeenAt) : NaN;
      return (Number.isFinite(pub) && pub >= cutoff) || (Number.isFinite(seen) && seen >= cutoff);
    })
    .map((a) => {
      const human = a.observations.human || 0;
      const bot = a.observations.bot || 0;
      return {
        slug: a.slug,
        headline: a.headline,
        category: a.category,
        human,
        bot,
        ratio: divergenceRatio(bot, human),
      };
    })
    .filter((r) => r.bot >= 1 && (r.ratio >= 1.5 || (r.bot >= 3 && r.human <= 1)))
    .sort((a, b) => b.ratio - a.ratio || b.bot - a.bot)
    .slice(0, limit);
}

export function listBotUaActivity(options?: { days?: number; limit?: number }): BotUaRow[] {
  const days = Math.min(Math.max(options?.days ?? 7, 1), 30);
  const limit = Math.min(Math.max(options?.limit ?? 10, 1), 20);
  let db;
  try {
    db = getDb();
  } catch {
    return [];
  }
  const since = isoDaysAgo(days);
  const rows = db
    .prepare(
      `SELECT o.crawler_id AS crawler_id,
              a.category AS category,
              SUM(o.hits) AS hits
       FROM article_observations o
       INNER JOIN articles a ON a.id = o.article_id
       WHERE o.audience = 'bot'
         AND o.crawler_id != ''
         AND a.status = 'published'
         AND (
           COALESCE(o.last_seen_at, '') >= ?
           OR a.date_published >= ?
         )
       GROUP BY o.crawler_id, a.category
       ORDER BY hits DESC`
    )
    .all(since, since) as Array<{ crawler_id: string; category: string; hits: number }>;

  const byBot = new Map<string, { hits: number; cats: Map<string, number> }>();
  for (const row of rows) {
    const id = row.crawler_id;
    const hits = Number(row.hits) || 0;
    if (!id || hits <= 0) continue;
    const entry = byBot.get(id) || { hits: 0, cats: new Map() };
    entry.hits += hits;
    const cat = isWireCategorySlug(row.category) ? row.category : 'wire';
    entry.cats.set(cat, (entry.cats.get(cat) || 0) + hits);
    byBot.set(id, entry);
  }

  return [...byBot.entries()]
    .map(([crawlerId, entry]) => {
      let topCategory: WireCategorySlug | null = null;
      let topCategoryHits = 0;
      for (const [cat, h] of entry.cats) {
        if (h > topCategoryHits && isWireCategorySlug(cat)) {
          topCategory = cat;
          topCategoryHits = h;
        }
      }
      return { crawlerId, hits: entry.hits, topCategory, topCategoryHits };
    })
    .sort((a, b) => b.hits - a.hits || a.crawlerId.localeCompare(b.crawlerId))
    .slice(0, limit);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function upsertSignalSubscription(input: {
  email: string;
  source?: string;
}): SubscribeResult {
  const email = (input.email || '').trim().toLowerCase();
  if (!email || email.length > 240 || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'invalid_email' };
  }
  const source = (input.source || 'daily_brief').trim().slice(0, 64) || 'daily_brief';
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db
    .prepare(`SELECT id, status FROM signal_subscriptions WHERE email = ?`)
    .get(email) as { id: string; status: string } | undefined;

  if (existing) {
    if (existing.status === 'active') {
      db.prepare(`UPDATE signal_subscriptions SET updated_at = ?, source = ? WHERE id = ?`).run(
        now,
        source,
        existing.id
      );
      return { ok: true, status: 'exists' };
    }
    db.prepare(
      `UPDATE signal_subscriptions SET status = 'active', source = ?, updated_at = ? WHERE id = ?`
    ).run(source, now, existing.id);
    return { ok: true, status: 'reactivated' };
  }

  const id = `sub_${crypto.randomBytes(8).toString('hex')}`;
  db.prepare(
    `INSERT INTO signal_subscriptions (id, email, source, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, ?)`
  ).run(id, email, source, now, now);
  return { ok: true, status: 'created' };
}

/** Ensure a hydrated article exists for divergence headline localization. */
export function resolveDivergenceHeadline(row: DivergenceRow, locale: Locale): string {
  const art = getPublishedArticleBySlug(row.slug);
  if (!art) return cleanWireHeadline(row.headline);
  if (locale === 'zh' && art.headlineZh) return cleanWireHeadline(art.headlineZh);
  return cleanWireHeadline(art.headline || row.headline);
}

export function renderRelatedSignalsHtml(
  appUrl: string,
  related: WireArticle[],
  locale: Locale
): string {
  void appUrl;
  if (!related.length) return '';
  const title = locale === 'zh' ? '相关信号' : 'Related Signals';
  const items = related
    .map((raw) => {
      const headline =
        locale === 'zh' && raw.headlineZh
          ? cleanWireHeadline(raw.headlineZh)
          : cleanWireHeadline(raw.headline);
      const cat = categoryLabel(raw.category, locale);
      return `<li>
        <p class="cat">${escapeHtml(cat)}</p>
        <a href="${escapeHtml(wireHref(`/wire/${raw.slug}`, locale))}">${escapeHtml(headline)}</a>
        <p class="meta">👁 ${raw.observations.human} · ⚡ ${raw.observations.bot}</p>
      </li>`;
    })
    .join('\n');
  return `<section class="related-signals" aria-label="${escapeHtml(title)}">
    <div class="matrix-head"><span>${escapeHtml(title)}</span></div>
    <ol class="related-list">${items}</ol>
  </section>`;
}

export function renderQuickCopyBar(input: {
  appUrl: string;
  slug: string;
  locale: Locale;
}): string {
  const base = input.appUrl.replace(/\/$/, '');
  const mdUrl = `${base}/wire/${input.slug}.md`;
  const jsonUrl = `${base}/wire/${input.slug}.json`;
  const curl = `curl -s ${jsonUrl}`;
  const feed = `${base}/feed.json`;
  const llms = `${base}/llms.txt`;
  const zh = input.locale === 'zh';
  const label = zh ? '快捷操作' : 'Quick Copy';
  const copied = zh ? '已复制' : 'Copied';
  const btns: Array<{ key: string; label: string; text: string }> = [
    { key: 'md', label: zh ? '复制 MD' : 'Copy MD', text: mdUrl },
    { key: 'json', label: zh ? '复制 JSON' : 'Copy JSON', text: jsonUrl },
    { key: 'curl', label: 'cURL', text: curl },
    { key: 'feed', label: 'feed.json', text: feed },
    { key: 'llms', label: 'llms.txt', text: llms },
  ];
  return `<div class="quick-copy" role="group" aria-label="${escapeHtml(label)}">
    <span class="qc-label">${escapeHtml(label)}</span>
    <div class="qc-actions">
      ${btns
        .map(
          (b) =>
            `<button type="button" class="qc-btn" data-copy-text="${escapeHtml(b.text)}" data-label="${escapeHtml(
              b.label
            )}" data-copied="${escapeHtml(copied)}">${escapeHtml(b.label)}</button>`
        )
        .join('\n')}
    </div>
  </div>`;
}

function formatAccessTime(iso: string, locale: Locale): string {
  try {
    return new Date(iso).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function accessLodLabel(row: AgentAccessRecord): string {
  if (row.lod) return row.lod.toUpperCase();
  if (row.kind.startsWith('lod_')) return row.kind.replace('lod_', '').toUpperCase();
  if (row.kind === 'a2a_query') return 'A2A';
  if (row.kind === 'archival') return 'ARC';
  return row.kind.toUpperCase();
}

/** Telemetry Glass — last machine LOD/A2A visits for carbon observers. */
export function renderAgentTelemetryGlassHtml(input: {
  locale: Locale;
  rows?: AgentAccessRecord[];
}): string {
  const zh = input.locale === 'zh';
  const title = zh ? '智能体协商日志' : 'AGENT NEGOTIATION LOG';
  const sub = zh
    ? '最近 5 条机器访问 · LOD / A2A · 签名校验'
    : 'Last 5 machine visits · LOD / A2A · signature check';
  const empty = zh ? '暂无外部 Agent 协商记录。' : 'No external agent negotiations yet.';
  const rows = (input.rows || listRecentAgentAccess(5)).slice(0, 5);
  if (!rows.length) {
    return `<div class="widget agent-glass" data-agent-glass>
      <h3>${escapeHtml(title)}</h3>
      <p class="radar-note">${escapeHtml(sub)}</p>
      <p class="empty" style="padding:12px 0">${escapeHtml(empty)}</p>
      <p class="agent-glass-api mono"><a href="/api/agent/telemetry">/api/agent/telemetry</a></p>
    </div>`;
  }
  const items = rows
    .map((r) => {
      const lod = accessLodLabel(r);
      const tokens =
        r.tokensEst != null
          ? zh
            ? `≈${r.tokensEst} tok`
            : `≈${r.tokensEst} tok`
          : '—';
      let sig = zh ? '未签名' : 'unsigned';
      if (r.signed) {
        if (r.verified === true) sig = zh ? '签名✓' : 'sig✓';
        else if (r.verified === false) sig = zh ? '签名✗' : 'sig✗';
        else sig = zh ? '已签名' : 'signed';
      }
      return `<li>
        <div class="agent-glass-row">
          <span class="agent-lod">${escapeHtml(lod)}</span>
          <span class="agent-tok">${escapeHtml(tokens)}</span>
          <span class="agent-sig">${escapeHtml(sig)}</span>
        </div>
        <div class="agent-glass-meta">
          <time datetime="${escapeHtml(r.createdAt)}">${escapeHtml(
            formatAccessTime(r.createdAt, input.locale)
          )}</time>
          <code>${escapeHtml(r.path)}</code>
        </div>
      </li>`;
    })
    .join('\n');
  return `<div class="widget agent-glass" data-agent-glass>
    <h3>${escapeHtml(title)}</h3>
    <p class="radar-note">${escapeHtml(sub)}</p>
    <ol class="agent-glass-list">${items}</ol>
    <p class="agent-glass-api mono"><a href="/api/agent/telemetry">/api/agent/telemetry</a></p>
  </div>`;
}

export function renderSiliconAttentionRadarHtml(input: {
  rows: DivergenceRow[];
  locale: Locale;
}): string {
  const zh = input.locale === 'zh';
  const title = zh ? '碳硅关注度背离' : 'SILICON ATTENTION RADAR';
  const sub = zh
    ? '近 7 日：硅基抓取高、碳基阅读低的信号'
    : 'Last 7d: high agent fetches, low human reads';
  const empty = zh ? '暂无显著背离信号。' : 'No strong divergence signals yet.';
  if (!input.rows.length) {
    return `<div class="widget silicon-radar">
      <h3>${escapeHtml(title)}</h3>
      <p class="radar-note">${escapeHtml(sub)}</p>
      <p class="empty" style="padding:12px 0">${escapeHtml(empty)}</p>
    </div>`;
  }
  const items = input.rows
    .slice(0, 6)
    .map((r) => {
      const headline = resolveDivergenceHeadline(r, input.locale);
      const ratioLabel = `${r.ratio.toFixed(1)}×`;
      return `<li>
        <a href="${escapeHtml(wireHref(`/wire/${r.slug}`, input.locale))}">${escapeHtml(headline)}</a>
        <div class="div-meta">
          <span class="cat">${escapeHtml(categoryLabel(r.category, input.locale))}</span>
          <span class="ratio" title="bot / max(human,1)">${escapeHtml(ratioLabel)}</span>
          <span class="counts">⚡ ${r.bot} · 👁 ${r.human}</span>
        </div>
      </li>`;
    })
    .join('\n');
  return `<div class="widget silicon-radar">
    <h3>${escapeHtml(title)}</h3>
    <p class="radar-note">${escapeHtml(sub)}</p>
    <ol class="divergence-list">${items}</ol>
  </div>`;
}

export function renderBotUaPanelHtml(input: {
  rows: BotUaRow[];
  locale: Locale;
}): string {
  const zh = input.locale === 'zh';
  const title = zh ? 'Bot UA 活跃度' : 'Bot UA Activity';
  const sub = zh
    ? '近 7 日按 User-Agent 分组 · 最偏好频道'
    : 'Last 7d by User-Agent · preferred channel';
  const empty = zh ? '暂无已知爬虫命中。' : 'No known crawler hits yet.';
  if (!input.rows.length) {
    return `<div class="widget bot-ua-panel">
      <h3>${escapeHtml(title)}</h3>
      <p class="radar-note">${escapeHtml(sub)}</p>
      <p class="empty" style="padding:12px 0">${escapeHtml(empty)}</p>
    </div>`;
  }
  const max = Math.max(...input.rows.map((r) => r.hits), 1);
  const items = input.rows
    .map((r) => {
      const pct = Math.max(4, Math.round((r.hits / max) * 100));
      const cat =
        r.topCategory && wireCategory(r.topCategory)
          ? categoryLabel(r.topCategory, input.locale)
          : '—';
      return `<li>
        <div class="bot-ua-row">
          <code>${escapeHtml(r.crawlerId)}</code>
          <span class="hits">${r.hits}</span>
        </div>
        <div class="bot-ua-track" aria-hidden="true"><span style="width:${pct}%"></span></div>
        <p class="bot-ua-pref">${escapeHtml(zh ? '偏好' : 'prefers')} · ${escapeHtml(cat)}</p>
      </li>`;
    })
    .join('\n');
  return `<div class="widget bot-ua-panel">
    <h3>${escapeHtml(title)}</h3>
    <p class="radar-note">${escapeHtml(sub)}</p>
    <ol class="bot-ua-list">${items}</ol>
  </div>`;
}

export function renderSubscribeCardHtml(input: {
  appUrl: string;
  locale: Locale;
  compact?: boolean;
}): string {
  const base = input.appUrl.replace(/\/$/, '');
  const zh = input.locale === 'zh';
  const title = zh ? '订阅信号' : 'Subscribe to Signal';
  const blurb = zh
    ? '复制机器可读端点，或留下邮箱接收 Daily Silicon Brief。'
    : 'Copy machine endpoints, or leave an email for the Daily Silicon Brief.';
  const copied = zh ? '已复制' : 'Copied';
  const placeholder = zh ? 'you@domain.com' : 'you@lab.ai';
  const cta = zh ? '订阅早报' : 'Subscribe';
  const feed = `${base}/feed.json`;
  const llms = `${base}/llms.txt`;
  const cls = input.compact ? 'widget subscribe-card subscribe-compact' : 'widget subscribe-card';
  return `<div class="${cls}">
    <h3>${escapeHtml(title)}</h3>
    <p class="radar-note">${escapeHtml(blurb)}</p>
    <div class="qc-actions" style="margin:10px 0 12px">
      <button type="button" class="qc-btn" data-copy-text="${escapeHtml(feed)}" data-label="feed.json" data-copied="${escapeHtml(
        copied
      )}">feed.json</button>
      <button type="button" class="qc-btn" data-copy-text="${escapeHtml(llms)}" data-label="llms.txt" data-copied="${escapeHtml(
        copied
      )}">llms.txt</button>
    </div>
    <form class="brief-form" data-brief-form action="/api/signal-subscribe" method="post">
      <label class="sr-only" for="brief-email">${escapeHtml(zh ? '邮箱' : 'Email')}</label>
      <input id="brief-email" name="email" type="email" required maxlength="240" placeholder="${escapeHtml(
        placeholder
      )}" autocomplete="email" />
      <input type="hidden" name="source" value="daily_brief" />
      <button type="submit">${escapeHtml(cta)}</button>
    </form>
    <p class="brief-status" data-brief-status hidden></p>
  </div>`;
}
