import type { Express, Request, Response } from 'express';
import { detectCrawler } from './crawlDetect.ts';
import { resolveLocaleFromRequest } from './locale.ts';
import type { Locale } from '../i18n/messages.ts';
import {
  isValidEntitySlug,
  resolveEntityDisplayName,
} from './wireEntity.ts';
import { renderWireOgSvg } from './wireOg.ts';
import {
  articleFactPackage,
  entityListPayload,
  renderArticleHtml,
  renderArticleMarkdown,
  renderEntityHtml,
  renderEntityMarkdown,
  renderHomeHtml,
  renderNotFoundHtml,
  renderTopicHtml,
  topicListPayload,
} from './wirePublic.ts';
import { ARCHITECTURE_SPEC_ORDER } from './wirePortalUi.ts';
import { upsertSignalSubscription } from './wireRetention.ts';
import {
  getPublishedArticleBySlug,
  listPublishedArticles,
  listPublishedArticlesByEntity,
  recordArticleObservation,
} from './wireStore.ts';
import {
  isWireCategorySlug,
  isWireSourceTier,
  type WireAudience,
  type WireArticle,
  type WireSourceTier,
} from './wireTypes.ts';

/** Homepage needs recent wire hits plus foundational architecture specs (older seeds). */
function loadHomeArticles(): WireArticle[] {
  const recent = listPublishedArticles({ limit: 120 });
  const bySlug = new Map(recent.map((a) => [a.slug, a]));
  for (const slug of ARCHITECTURE_SPEC_ORDER) {
    if (bySlug.has(slug)) continue;
    const row = getPublishedArticleBySlug(slug);
    if (row) bySlug.set(slug, row);
  }
  return [...bySlug.values()];
}

function resolveLocale(req: Request): Locale {
  const q = String(req.query.lang || '').trim().toLowerCase();
  if (q === 'zh' || q.startsWith('zh-')) return 'zh';
  if (q === 'en') return 'en';
  return resolveLocaleFromRequest(req).locale;
}

function resolveTierFilter(req: Request): WireSourceTier | null {
  const raw = String(req.query.tier || '').trim().toUpperCase();
  return isWireSourceTier(raw) ? raw : null;
}

function classify(req: Request): { audience: WireAudience; crawlerId: string | null } {
  const crawlerId = detectCrawler(req.get('user-agent') || undefined);
  if (crawlerId) return { audience: 'bot', crawlerId };
  return { audience: 'human', crawlerId: null };
}

function observeArticle(req: Request, articleId: string): void {
  const { audience, crawlerId } = classify(req);
  try {
    recordArticleObservation({
      articleId,
      audience,
      crawlerId,
      userAgent: req.get('user-agent') || null,
    });
  } catch {
    // Observation must not fail the page.
  }
}

function stripExt(value: string, ext: string): string {
  const re = new RegExp(`\\.${ext}$`, 'i');
  return value.replace(re, '');
}

function sendHtml(res: Response, html: string, status = 200): void {
  res.status(status).type('text/html; charset=utf-8').send(html);
}

export function registerWireRoutes(app: Express, appUrl: string): void {
  app.post('/api/signal-subscribe', (req, res) => {
    try {
      const email = String(req.body?.email || '').trim();
      const source = String(req.body?.source || 'daily_brief').trim();
      const result = upsertSignalSubscription({ email, source });
      if ('error' in result) {
        return res.status(400).json({ ok: false, error: result.error });
      }
      return res.status(result.status === 'created' ? 201 : 200).json({
        ok: true,
        status: result.status,
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'subscribe_failed',
      });
    }
  });

  app.get('/', (req, res) => {
    const locale = resolveLocale(req);
    const articles = loadHomeArticles();
    sendHtml(res, renderHomeHtml(appUrl, articles, locale, { activeTier: resolveTierFilter(req) }));
  });

  app.get('/topic/:category.json', (req, res) => {
    const category = stripExt(req.params.category, 'json');
    if (!isWireCategorySlug(category)) {
      return res.status(404).json({ error: 'Topic not found' });
    }
    const articles = listPublishedArticles({ category });
    res.type('application/json').json(topicListPayload(appUrl, category, articles));
  });

  app.get('/topic/:category', (req, res) => {
    const locale = resolveLocale(req);
    const category = req.params.category;
    if (!isWireCategorySlug(category)) {
      return sendHtml(res, renderNotFoundHtml(appUrl, locale, 'Topic not found'), 404);
    }
    const articles = listPublishedArticles({ category });
    sendHtml(
      res,
      renderTopicHtml(appUrl, category, articles, locale, { activeTier: resolveTierFilter(req) })
    );
  });

  app.get('/api/og', (req, res) => {
    const slug = String(req.query.slug || '').trim();
    if (!slug) return res.status(400).type('text/plain').send('slug required');
    const article = getPublishedArticleBySlug(slug);
    if (!article) return res.status(404).type('text/plain').send('Not found');
    res
      .status(200)
      .type('image/svg+xml')
      .set('Cache-Control', 'public, max-age=300')
      .send(renderWireOgSvg(article));
  });

  app.get('/entity/:slug.json', (req, res) => {
    const slug = stripExt(req.params.slug, 'json');
    if (!isValidEntitySlug(slug)) return res.status(404).json({ error: 'Entity not found' });
    const articles = listPublishedArticlesByEntity(slug);
    if (!articles.length) return res.status(404).json({ error: 'Entity not found' });
    const name = resolveEntityDisplayName(slug, articles);
    res.type('application/json').json(entityListPayload(appUrl, slug, name, articles));
  });

  app.get('/entity/:slug.md', (req, res) => {
    const slug = stripExt(req.params.slug, 'md');
    if (!isValidEntitySlug(slug)) return res.status(404).type('text/plain').send('Not found');
    const articles = listPublishedArticlesByEntity(slug);
    if (!articles.length) return res.status(404).type('text/plain').send('Not found');
    const name = resolveEntityDisplayName(slug, articles);
    res
      .type('text/markdown; charset=utf-8')
      .send(renderEntityMarkdown(appUrl, slug, name, articles));
  });

  app.get('/entity/:slug', (req, res) => {
    const locale = resolveLocale(req);
    const slug = req.params.slug;
    if (/\.(json|md)$/i.test(slug)) {
      return sendHtml(res, renderNotFoundHtml(appUrl, locale, 'Entity not found'), 404);
    }
    if (!isValidEntitySlug(slug)) {
      return sendHtml(res, renderNotFoundHtml(appUrl, locale, 'Entity not found'), 404);
    }
    const articles = listPublishedArticlesByEntity(slug);
    if (!articles.length) {
      return sendHtml(res, renderNotFoundHtml(appUrl, locale, 'Entity not found'), 404);
    }
    sendHtml(res, renderEntityHtml(appUrl, slug, articles, locale));
  });

  app.get('/wire/:slug.json', (req, res) => {
    const slug = stripExt(req.params.slug, 'json');
    const article = getPublishedArticleBySlug(slug);
    if (!article) return res.status(404).json({ error: 'Article not found' });
    observeArticle(req, article.id);
    const fresh = getPublishedArticleBySlug(slug) || article;
    res.type('application/json').json(articleFactPackage(appUrl, fresh));
  });

  app.get('/wire/:slug.md', (req, res) => {
    const slug = stripExt(req.params.slug, 'md');
    const article = getPublishedArticleBySlug(slug);
    if (!article) return res.status(404).type('text/plain').send('Not found');
    observeArticle(req, article.id);
    const fresh = getPublishedArticleBySlug(slug) || article;
    res.type('text/markdown; charset=utf-8').send(renderArticleMarkdown(appUrl, fresh));
  });

  app.get('/wire/:slug', (req, res) => {
    const locale = resolveLocale(req);
    const slug = req.params.slug;
    if (/\.(json|md)$/i.test(slug)) {
      return sendHtml(res, renderNotFoundHtml(appUrl, locale, 'Article not found'), 404);
    }
    const article = getPublishedArticleBySlug(slug);
    if (!article) {
      return sendHtml(res, renderNotFoundHtml(appUrl, locale, 'Article not found'), 404);
    }
    observeArticle(req, article.id);
    const fresh = getPublishedArticleBySlug(slug) || article;
    sendHtml(res, renderArticleHtml(appUrl, fresh, locale));
  });
}
