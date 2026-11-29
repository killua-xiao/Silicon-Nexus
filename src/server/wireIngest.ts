/**
 * Silicon News Wire ingest — RSS digests from curated reputable desks only.
 * Bilingual digests (title + summary + link). No full-text reprint.
 * Politics / sensitive topics are rejected by wireSafety.
 */
import crypto from 'crypto';
import { composeBilingualBriefs, softExtractPage } from './wireBrief.ts';
import {
  findEventClusterMatch,
  mergeCorroboratingSources,
} from './wireCluster.ts';
import { evaluateWireSafety } from './wireSafety.ts';
import type { TranslateLang } from './translate.ts';
import { needsBodyExtract, sanitizeRssSummary } from './wireSanitize.ts';
import { evaluateTopicGate } from './wireTopicGate.ts';
import {
  appendCorroboratingSource,
  deleteWireArticle,
  listPublishedArticles,
  listWireArticlesForModeration,
  upsertWireArticle,
} from './wireStore.ts';
import type {
  WireArticleInput,
  WireCategorySlug,
  WireSourceTier,
} from './wireTypes.ts';

export type WireFeedFetchMode = 'rss' | 'hf-daily-papers';

export type WireFeedSource = {
  id: string;
  name: string;
  url: string;
  /** Source language (en|zh). */
  language: TranslateLang;
  /** @deprecated alias of language — kept for older scripts. */
  lang: TranslateLang;
  /** L1 primary / L2 desk / L3 pulse. */
  tier: WireSourceTier;
  defaultCategory: WireCategorySlug;
  /** Only these link hosts may be ingested from this desk. */
  allowedHosts: string[];
  /** Official / established tech desk (required for ingest). */
  reputable: true;
  /** Optional non-RSS adapter. */
  fetchMode?: WireFeedFetchMode;
  /**
   * Broad desks (Cloudflare, domestic L3, general tech): apply Topic Gate
   * (blacklist noise + whitelist core AI/chips/robotics/platform terms) before ingest.
   */
  requireTopicFilter?: boolean;
};

function src(
  partial: Omit<WireFeedSource, 'lang' | 'reputable'> & { lang?: TranslateLang }
): WireFeedSource {
  const language = partial.language;
  return {
    ...partial,
    language,
    lang: language,
    reputable: true,
    fetchMode: partial.fetchMode || 'rss',
  };
}

/**
 * Allowlist only — no open web crawl, no user forums, no aggregators without an editorial desk.
 * Tiered L1/L2/L3 desks. Add new desks here deliberately.
 */
export const WIRE_FEED_SOURCES: WireFeedSource[] = [
  // —— L1 PRIMARY ——
  src({
    id: 'openai-news',
    name: 'OpenAI News',
    url: 'https://openai.com/news/rss.xml',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['openai.com'],
  }),
  src({
    id: 'anthropic-news',
    name: 'Anthropic News',
    // Anthropic has no official RSS; maintained mirror that links only to anthropic.com.
    url: 'https://raw.githubusercontent.com/taobojlen/anthropic-rss-feed/main/anthropic_news_rss.xml',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['anthropic.com', 'www.anthropic.com'],
  }),
  src({
    id: 'deepmind-blog',
    name: 'Google DeepMind Blog',
    url: 'https://deepmind.google/blog/rss.xml',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['deepmind.google', 'blog.google'],
  }),
  src({
    id: 'arxiv-cs-ai',
    name: 'arXiv cs.AI',
    url: 'http://export.arxiv.org/rss/cs.AI',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['arxiv.org', 'export.arxiv.org'],
  }),
  src({
    id: 'arxiv-cs-cl',
    name: 'arXiv cs.CL',
    url: 'http://export.arxiv.org/rss/cs.CL',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['arxiv.org', 'export.arxiv.org'],
  }),
  src({
    id: 'arxiv-cs-ar',
    name: 'arXiv cs.AR',
    url: 'http://export.arxiv.org/rss/cs.AR',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'chips',
    allowedHosts: ['arxiv.org', 'export.arxiv.org'],
  }),
  src({
    id: 'huggingface-daily-papers',
    name: 'Hugging Face Daily Papers',
    url: 'https://huggingface.co/api/daily_papers',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['huggingface.co', 'arxiv.org'],
    fetchMode: 'hf-daily-papers',
  }),
  src({
    id: 'mcp-releases',
    name: 'MCP GitHub Releases',
    url: 'https://github.com/modelcontextprotocol/modelcontextprotocol/releases.atom',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'platform',
    allowedHosts: ['github.com', 'modelcontextprotocol.io'],
  }),
  src({
    id: 'a2a-releases',
    name: 'A2A GitHub Releases',
    url: 'https://github.com/a2aproject/A2A/releases.atom',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'platform',
    allowedHosts: ['github.com', 'a2a-protocol.org'],
  }),
  src({
    id: 'vllm-releases',
    name: 'vLLM GitHub Releases',
    url: 'https://github.com/vllm-project/vllm/releases.atom',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'platform',
    allowedHosts: ['github.com', 'vllm.ai', 'docs.vllm.ai'],
  }),
  src({
    id: 'sglang-releases',
    name: 'SGLang GitHub Releases',
    url: 'https://github.com/sgl-project/sglang/releases.atom',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'platform',
    allowedHosts: ['github.com', 'docs.sglang.ai'],
  }),
  // llama.cpp retired: continuous `b#####` CI build tags flood the wire with
  // per-commit noise (not editorial releases). Kept in RETIRED_WIRE_SOURCE_NAMES.
  src({
    id: 'huggingface-blog',
    name: 'Hugging Face Blog',
    url: 'https://huggingface.co/blog/feed.xml',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['huggingface.co'],
  }),
  // Nature Electronics retired: RSS mostly journal boilerplate / author
  // corrections, low signal for the wire. Kept in RETIRED_WIRE_SOURCE_NAMES.
  src({
    id: 'google-research',
    name: 'Google Research Blog',
    url: 'https://research.google/blog/rss/',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['research.google', 'blog.google'],
  }),
  src({
    id: 'ms-research',
    name: 'Microsoft Research',
    url: 'https://www.microsoft.com/en-us/research/blog/feed/',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['microsoft.com'],
  }),
  src({
    id: 'bair',
    name: 'BAIR Blog',
    url: 'https://bair.berkeley.edu/blog/feed.xml',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'ai',
    allowedHosts: ['bair.berkeley.edu'],
  }),
  src({
    id: 'nvidia-devblog',
    name: 'NVIDIA Developer Blog',
    url: 'https://developer.nvidia.com/blog/feed/',
    language: 'en',
    tier: 'L1',
    defaultCategory: 'chips',
    allowedHosts: ['developer.nvidia.com', 'nvidia.com'],
  }),

  // —— L2 DESK ——
  src({
    id: 'mit-tr',
    name: 'MIT Technology Review',
    url: 'https://www.technologyreview.com/feed/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'frontier',
    allowedHosts: ['technologyreview.com'],
    requireTopicFilter: true,
  }),
  src({
    id: 'ieee-spectrum-ai',
    name: 'IEEE Spectrum',
    url: 'https://spectrum.ieee.org/feeds/topic/artificial-intelligence.rss',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'ai',
    allowedHosts: ['spectrum.ieee.org'],
  }),
  src({
    id: 'ieee-spectrum-semiconductors',
    name: 'IEEE Spectrum (Semiconductors)',
    url: 'https://spectrum.ieee.org/feeds/topic/semiconductors.rss',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['spectrum.ieee.org'],
  }),
  src({
    id: 'ieee-spectrum-robotics',
    name: 'IEEE Spectrum (Robotics)',
    url: 'https://spectrum.ieee.org/feeds/topic/robotics.rss',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'robotics',
    allowedHosts: ['spectrum.ieee.org'],
  }),
  src({
    id: 'ars-ai',
    name: 'Ars Technica',
    url: 'https://arstechnica.com/ai/feed/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'ai',
    allowedHosts: ['arstechnica.com'],
  }),
  src({
    id: 'semianalysis',
    name: 'SemiAnalysis',
    url: 'https://semianalysis.com/feed',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['semianalysis.com', 'www.semianalysis.com'],
  }),
  src({
    id: 'chipsandcheese',
    name: 'Chips and Cheese',
    url: 'https://chipsandcheese.com/feed',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['chipsandcheese.com', 'www.chipsandcheese.com'],
  }),
  src({
    id: 'nextplatform',
    name: 'The Next Platform',
    url: 'https://www.nextplatform.com/feed',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['nextplatform.com', 'www.nextplatform.com'],
  }),
  src({
    id: 'morethanmoore',
    name: 'More Than Moore',
    url: 'https://morethanmoore.substack.com/feed',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['morethanmoore.substack.com', 'substack.com'],
  }),
  src({
    id: 'simonwillison',
    name: 'Simon Willison',
    url: 'https://simonwillison.net/atom/everything/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'platform',
    allowedHosts: ['simonwillison.net'],
  }),
  src({
    id: 'cloudflare',
    name: 'Cloudflare Blog',
    url: 'https://blog.cloudflare.com/rss/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'platform',
    allowedHosts: ['blog.cloudflare.com', 'cloudflare.com'],
    requireTopicFilter: true,
  }),
  src({
    id: 'servethehome',
    name: 'ServeTheHome',
    url: 'https://www.servethehome.com/feed/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['servethehome.com', 'www.servethehome.com'],
  }),
  src({
    id: 'eetimes',
    name: 'EE Times',
    url: 'https://www.eetimes.com/feed/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['eetimes.com', 'www.eetimes.com'],
  }),
  src({
    id: 'semiengineering',
    name: 'Semiconductor Engineering',
    url: 'https://semiengineering.com/feed/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'chips',
    allowedHosts: ['semiengineering.com'],
  }),
  src({
    id: 'quanta',
    name: 'Quanta Magazine',
    url: 'https://api.quantamagazine.org/feed/',
    language: 'en',
    tier: 'L2',
    defaultCategory: 'frontier',
    allowedHosts: ['quantamagazine.org', 'api.quantamagazine.org'],
    requireTopicFilter: true,
  }),

  // —— L3 PULSE ——
  src({
    id: 'qbitai',
    name: '量子位',
    url: 'https://www.qbitai.com/feed',
    language: 'zh',
    tier: 'L3',
    defaultCategory: 'ai',
    allowedHosts: ['qbitai.com'],
    requireTopicFilter: true,
  }),
  src({
    id: 'ithome',
    name: 'IT之家',
    url: 'https://www.ithome.com/rss/',
    language: 'zh',
    tier: 'L3',
    defaultCategory: 'frontier',
    allowedHosts: ['ithome.com'],
    requireTopicFilter: true,
  }),
  src({
    id: 'lil-log',
    name: "Lil'Log",
    url: 'https://lilianweng.github.io/index.xml',
    language: 'en',
    tier: 'L3',
    defaultCategory: 'ai',
    allowedHosts: ['lilianweng.github.io'],
  }),
  src({
    id: 'interconnects',
    name: 'Interconnects',
    url: 'https://www.interconnects.ai/feed',
    language: 'en',
    tier: 'L3',
    defaultCategory: 'ai',
    allowedHosts: ['interconnects.ai'],
  }),
];

export function sourceTierByName(name: string | null | undefined): WireSourceTier | null {
  if (!name) return null;
  const hit = WIRE_FEED_SOURCES.find((s) => s.name === name);
  return hit?.tier || null;
}

/** Retired desks — any leftover digests are purged on ingest. */
export const RETIRED_WIRE_SOURCE_NAMES = [
  'Hacker News (AI)',
  'Solidot',
  'OpenAI Blog',
  'Google News (AI EN)',
  'Google News (AI ZH)',
  'llama.cpp GitHub Releases',
  'Nature Electronics',
];

/**
 * Lab / topic feeds treated as always on-topic.
 * Broad desks with requireTopicFilter (MIT TR, Quanta, Cloudflare, L3 ZH) stay gated.
 */
export const ALWAYS_ON_TOPIC_SOURCE_IDS = new Set([
  'openai-news',
  'anthropic-news',
  'deepmind-blog',
  'arxiv-cs-ai',
  'arxiv-cs-cl',
  'arxiv-cs-ar',
  'huggingface-daily-papers',
  'mcp-releases',
  'a2a-releases',
  'vllm-releases',
  'sglang-releases',
  'ieee-spectrum-ai',
  'ieee-spectrum-semiconductors',
  'ieee-spectrum-robotics',
  'ars-ai',
  'semianalysis',
  'chipsandcheese',
  'nextplatform',
  'morethanmoore',
  'servethehome',
  'eetimes',
  'google-research',
  'ms-research',
  'bair',
  'semiengineering',
  'nvidia-devblog',
  'huggingface-blog',
  'lil-log',
  'interconnects',
]);

/**
 * Consumer gaming / entertainment promos — must not land in Chips or AI.
 * Checked before TOPIC_RULES so "AI tablet" game tie-ins and Steam launches demote.
 */
const CONSUMER_GAMING_RE =
  /\bSteam\b|\bXGP\b|Xbox Game Pass|PlayStation|Nintendo|\bpuzzle game\b|narrative puzzle|released on Steam|game pass|定制版.*(?:平板|手机)|(?:平板|手机).*定制版|游戏[《「]?|燕云十六声|Where Winds Meet|Hope in the City|希望之城|Legion Y700|拯救者.*(?:平板|游戏)|游戏平板|发售.*Steam|Steam.*发售/i;

const TOPIC_RULES: Array<{ category: WireCategorySlug; patterns: RegExp[] }> = [
  {
    category: 'robotics',
    patterns: [/robot/i, /embodied/i, /humanoid/i, /具身/, /机器人/, /人形/],
  },
  {
    category: 'chips',
    patterns: [
      /semiconductor/i,
      /\bchipsets?\b/i,
      /\bchips?\b/i,
      /\bGPUs?\b/,
      /\bNVIDIA\b|\bTSMC\b|\bASML\b|\bHBM\d?\b/i,
      /算力/,
      /芯片/,
      /晶圆/,
      /英伟达/,
    ],
  },
  {
    category: 'silicon',
    patterns: [
      /agentic/i,
      /autonomous agent/i,
      /silicon life/i,
      /digital being/i,
      /智能体/,
      /硅基/,
      /自主代理/,
    ],
  },
  {
    category: 'ai',
    patterns: [
      /\bAI\b/,
      /\bLLM\b/,
      /\bGPT\b/,
      /OpenAI|Anthropic|DeepSeek|Gemini|DeepMind/i,
      /machine learning/i,
      /artificial intelligence/i,
      /大模型/,
      /人工智能/,
      /生成式/,
      /深度学习/,
    ],
  },
  {
    category: 'frontier',
    patterns: [
      /quantum/i,
      /biotech/i,
      /fusion/i,
      /spacetech/i,
      /deep tech/i,
      /量子/,
      /前沿/,
      /生物技术/,
    ],
  },
];

const RELEVANCE =
  /AI|LLM|GPT|AGI|robot|chip|semiconductor|NVIDIA|OpenAI|Anthropic|DeepSeek|DeepMind|agent|silicon|quantum|neural|model|智能|大模型|机器人|芯片|算力|硅基|生成式|深度学习|具身|半导体|自动驾驶|智能驾驶/i;

export type RssItem = {
  title: string;
  link: string;
  summary: string;
  guid: string;
  published: string;
};

function decodeXmlEntities(s: string): string {
  // Decode repeatedly so double-encoded feeds (&amp;lt; → &lt; → <) clean up.
  let out = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/g, '&');
    if (next === out) break;
    out = next;
  }
  return out;
}

function stripHtml(s: string): string {
  return decodeXmlEntities(s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tagContent(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  return m ? stripHtml(m[1]) : '';
}

/** Prefer Atom alternate HTML link; fall back to bare <link>text</link>. */
function attrLink(block: string): string {
  const alternate =
    /<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i.exec(block) ||
    /<link[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["']/i.exec(block);
  if (alternate) return stripHtml(alternate[1]);
  const anyHref = /<link[^>]*href=["']([^"']+)["']/i.exec(block);
  if (anyHref) return stripHtml(anyHref[1]);
  const bare = /<link>([^<]+)<\/link>/i.exec(block);
  return bare ? stripHtml(bare[1]) : '';
}

/** GitHub Releases Atom / releases.atom desks. */
export function isGithubReleasesFeed(source: WireFeedSource | { url: string }): boolean {
  return /github\.com\/[^/]+\/[^/]+\/releases\.atom/i.test(source.url);
}

/**
 * Skip pre-release tags: rc / alpha / beta / nightly / pre-release / -dev.
 * Stable semver and plain "Release vX.Y.Z" titles pass.
 */
export function isGithubPrerelease(title: string, link = ''): boolean {
  const blob = `${title} ${link}`;
  if (/\b(nightly|pre[- ]?release)\b/i.test(blob)) return true;
  if (/\b(alpha|beta|rc)\d*\b/i.test(blob)) return true;
  if (/[-_.](alpha|beta|rc|nightly|dev)([.-_]|\d|$)/i.test(blob)) return true;
  if (/\/releases\/tag\/[^/\s]*(?:alpha|beta|rc\d*|nightly)/i.test(blob)) return true;
  return false;
}

/**
 * Skip continuous CI / build-number releases (e.g. llama.cpp `b12651`).
 * These are per-commit artifact drops, not editorial version signals.
 */
export function isGithubCiBuildRelease(title: string, link = ''): boolean {
  const t = title.trim();
  // Bare or titled build tags: b12651 / b12651: … / b12651 - …
  if (/^b\d{4,}(?:\b|[^\w]|$)/i.test(t)) return true;
  if (/\/releases\/tag\/b\d{4,}(?:[/?#]|$)/i.test(link)) return true;
  return false;
}

/**
 * Distill long GitHub changelogs into a short plain-text blurb (no HTML / markdown noise).
 */
export function summarizeReleaseNotes(raw: string, maxLen = 480): string {
  let text = stripHtml(raw || '');
  text = text
    .replace(/^#+\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  // Prefer first 2–3 sentence-like chunks.
  const parts = text.split(/(?<=[.!?。！？])\s+/).filter((p) => p.length > 12);
  const picked = (parts.length ? parts.slice(0, 3).join(' ') : text).trim();
  if (picked.length <= maxLen) return picked;
  const cut = picked.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

export function parseRssItems(xml: string): RssItem[] {
  // Prefer <item> (RSS) when both appear; else Atom <entry>.
  const chunks = xml.match(/<item[\s\S]*?<\/item>/gi) || xml.match(/<entry[\s\S]*?<\/entry>/gi) || [];
  const items: RssItem[] = [];
  for (const chunk of chunks) {
    const title = tagContent(chunk, 'title');
    const link = attrLink(chunk) || tagContent(chunk, 'id');
    const summary =
      tagContent(chunk, 'description') ||
      tagContent(chunk, 'summary') ||
      tagContent(chunk, 'content:encoded') ||
      tagContent(chunk, 'content');
    const guid = tagContent(chunk, 'guid') || tagContent(chunk, 'id') || link || title;
    const published =
      tagContent(chunk, 'pubDate') ||
      tagContent(chunk, 'published') ||
      tagContent(chunk, 'updated') ||
      new Date().toISOString();
    if (!title || !link) continue;
    items.push({ title, link, summary: summary.slice(0, 2400), guid, published });
  }
  return items;
}

/** Apply GitHub Releases anti-spam: drop prereleases / CI builds + compress changelogs. */
export function filterGithubReleaseItems(items: RssItem[]): RssItem[] {
  const out: RssItem[] = [];
  for (const item of items) {
    if (isGithubPrerelease(item.title, item.link)) continue;
    if (isGithubCiBuildRelease(item.title, item.link)) continue;
    out.push({
      ...item,
      summary: summarizeReleaseNotes(item.summary),
    });
  }
  return out;
}

export function isConsumerGamingPromo(title: string, summary: string): boolean {
  return CONSUMER_GAMING_RE.test(`${title}\n${summary}`);
}

export function classifyCategory(title: string, summary: string, fallback: WireCategorySlug): WireCategorySlug {
  const blob = `${title}\n${summary}`;
  // Demote consumer gaming / entertainment promos out of Chips & AI frontier feeds.
  if (isConsumerGamingPromo(title, summary)) {
    if (fallback === 'chips' || fallback === 'ai') return 'frontier';
    return fallback === 'robotics' ? 'frontier' : fallback;
  }
  for (const rule of TOPIC_RULES) {
    if (rule.patterns.some((p) => p.test(blob))) {
      // Second gate: a weak "AI" token inside a gaming promo must not win.
      if (
        (rule.category === 'ai' || rule.category === 'chips') &&
        isConsumerGamingPromo(title, summary)
      ) {
        continue;
      }
      return rule.category;
    }
  }
  return fallback;
}

export function isRelevant(title: string, summary: string): boolean {
  return RELEVANCE.test(`${title}\n${summary}`);
}

function toIso(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().replace(/Z$/, '+00:00');
  return d.toISOString().replace(/Z$/, '+00:00');
}

function slugify(title: string, externalId: string): string {
  // Prefer Latin/numeric semantic tokens (Chinese titles otherwise collapse to "---").
  const tokens = (title.toLowerCase().match(/[a-z0-9]+/g) || []).filter(Boolean);
  const ascii = (tokens.join('-') || 'dispatch')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const hash = crypto.createHash('sha1').update(externalId).digest('hex').slice(0, 8);
  return `${ascii}-${hash}`.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 72);
}

async function buildBilingualDigest(input: {
  source: WireFeedSource;
  item: RssItem;
}): Promise<WireArticleInput> {
  const { source, item } = input;
  const cleanedSummary = sanitizeRssSummary(item.summary);
  const category = classifyCategory(item.title, cleanedSummary || item.summary, source.defaultCategory);
  const externalId = `${source.id}:${item.guid}`.slice(0, 240);
  const slug = slugify(item.title, externalId);
  const published = toIso(item.published);
  // Junk / thin RSS blurbs must trigger body extract before LLM rewrite — never ingest as-is.
  let pageExtract = await softExtractPage(item.link);
  if (needsBodyExtract(item.summary) && !pageExtract) {
    pageExtract = await softExtractPage(item.link);
  }
  const briefs = await composeBilingualBriefs({
    title: item.title,
    rssSummary: cleanedSummary,
    sourceName: source.name,
    link: item.link,
    sourceLang: source.language || source.lang,
    pageExtract,
  });

  return {
    slug,
    headline: briefs.headlineEn,
    summary: briefs.summaryEn,
    bodyMd: briefs.bodyEn,
    keyFacts: briefs.factsEn,
    headlineZh: briefs.headlineZh,
    summaryZh: briefs.summaryZh,
    bodyMdZh: briefs.bodyZh,
    keyFactsZh: briefs.factsZh,
    category,
    authorName: source.name,
    authorType: 'Organization',
    authorUrl: item.link,
    status: 'published',
    datePublished: published,
    dateModified: new Date().toISOString().replace(/Z$/, '+00:00'),
    language: source.language || source.lang,
    sourceUrl: item.link,
    sourceName: source.name,
    externalId,
    tldr: briefs.tldrEn,
    tldrZh: briefs.tldrZh,
    briefBody: briefs.briefBodyEn,
    briefBodyZh: briefs.briefBodyZh,
    entities: briefs.entities,
    signalType: briefs.signalType,
    impactScore: briefs.impactScore,
    keyMetrics: briefs.keyMetrics,
    sourceTier: source.tier,
    corroboratingSources: [],
  };
}

export type IngestResult = {
  sourceId: string;
  fetched: number;
  relevant: number;
  created: number;
  updated: number;
  clustered: number;
  skipped: number;
  rejectedPolitics: number;
  rejectedSensitive: number;
  rejectedDomain: number;
  rejectedTopicGate: number;
  rejectedPrerelease: number;
  error?: string;
};

async function fetchWithTimeout(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const timeoutMs = init.timeoutMs ?? 22000;
  const { timeoutMs: _t, ...rest } = init;
  const attempt = async () =>
    fetch(url, {
      ...rest,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  try {
    return await attempt();
  } catch (err) {
    // One retry for slow desks (arXiv / HF).
    return attempt();
  }
}

async function fetchFeedXml(url: string): Promise<string> {
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': 'SiliconNexusWireBot/1.0 (+https://silinex.xyz)',
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      // Prefer identity encoding — some Atom desks stall on brotli in Node fetch.
      'Accept-Encoding': 'identity',
    },
    timeoutMs: 45000,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** Hugging Face Daily Papers JSON → RssItem[]. */
export async function fetchHfDailyPapers(url: string): Promise<RssItem[]> {
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': 'SiliconNexusWireBot/1.0 (+https://silinex.xyz)',
      Accept: 'application/json',
    },
    timeoutMs: 28000,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as unknown;
  const rows = Array.isArray(data) ? data : [];
  const items: RssItem[] = [];
  for (const row of rows.slice(0, 40)) {
    if (!row || typeof row !== 'object') continue;
    const paper =
      'paper' in row && row.paper && typeof row.paper === 'object'
        ? (row.paper as Record<string, unknown>)
        : (row as Record<string, unknown>);
    const title = String(paper.title || paper.paperTitle || '').trim();
    const id = String(paper.id || paper.arxiv_id || paper.paperId || '').trim();
    const link =
      String(paper.url || paper.link || '').trim() ||
      (id ? `https://huggingface.co/papers/${id}` : '') ||
      (id ? `https://arxiv.org/abs/${id}` : '');
    if (!title || !link) continue;
    const summary = String(
      paper.summary || paper.abstract || ('publishedAt' in row ? '' : '') || title
    ).slice(0, 2400);
    const published = String(
      ('publishedAt' in row && row.publishedAt) ||
        paper.publishedAt ||
        paper.published ||
        new Date().toISOString()
    );
    items.push({
      title,
      link,
      summary,
      guid: `hf-paper:${id || link}`,
      published,
    });
  }
  return items;
}

async function loadSourceItems(source: WireFeedSource): Promise<{
  items: RssItem[];
  droppedPrerelease: number;
}> {
  if (source.fetchMode === 'hf-daily-papers') {
    return { items: await fetchHfDailyPapers(source.url), droppedPrerelease: 0 };
  }
  const xml = await fetchFeedXml(source.url);
  let items = parseRssItems(xml).slice(0, 40);
  let droppedPrerelease = 0;
  if (isGithubReleasesFeed(source)) {
    const before = items.length;
    items = filterGithubReleaseItems(items);
    droppedPrerelease = before - items.length;
  }
  return { items, droppedPrerelease };
}

/** Resolve topicality: Topic Gate for broad desks, else ALWAYS_ON / RELEVANCE. */
export function itemPassesTopicPolicy(
  source: WireFeedSource,
  title: string,
  summary: string
): { ok: boolean; reason?: 'topic_gate' | 'off_topic' } {
  if (source.requireTopicFilter) {
    const gate = evaluateTopicGate(title, summary);
    return gate.ok ? { ok: true } : { ok: false, reason: 'topic_gate' };
  }
  if (ALWAYS_ON_TOPIC_SOURCE_IDS.has(source.id) || isRelevant(title, summary)) {
    return { ok: true };
  }
  return { ok: false, reason: 'off_topic' };
}

export function getWireFeedSourceById(id: string): WireFeedSource | undefined {
  return WIRE_FEED_SOURCES.find((s) => s.id === id);
}

/** Remove digests from retired desks or that fail current safety rules. */
export function scrubNonCompliantWireArticles(): { removed: number; reasons: Record<string, number> } {
  const allowedNames = new Set(WIRE_FEED_SOURCES.map((s) => s.name));
  const deskByName = new Map(WIRE_FEED_SOURCES.map((s) => [s.name, s]));
  const reasons: Record<string, number> = {};
  let removed = 0;

  for (const article of listWireArticlesForModeration(500)) {
    // Keep hub seed desk articles (no external source).
    if (!article.sourceName && !article.sourceUrl) continue;

    let reason: string | null = null;
    if (!article.sourceName || RETIRED_WIRE_SOURCE_NAMES.includes(article.sourceName) || !allowedNames.has(article.sourceName)) {
      reason = 'retired_or_unlisted_source';
    } else {
      const desk = deskByName.get(article.sourceName)!;
      const title = `${article.headline} ${article.headlineZh}`;
      const summary = `${article.summary} ${article.summaryZh}`;
      const topic = itemPassesTopicPolicy(desk, title, summary);
      if (!topic.ok) {
        reason = topic.reason === 'topic_gate' ? 'topic_gate' : 'off_topic';
      } else {
        const verdict = evaluateWireSafety({
          title,
          summary,
          link: article.sourceUrl || '',
          allowedHosts: desk.allowedHosts,
          topical: true,
        });
        if (verdict.ok === false) reason = verdict.reason;
      }
    }

    if (reason) {
      if (deleteWireArticle(article.id)) {
        removed += 1;
        reasons[reason] = (reasons[reason] || 0) + 1;
      }
    }
  }
  return { removed, reasons };
}

export async function ingestWireFeeds(options?: {
  sources?: WireFeedSource[];
  perSource?: number;
}): Promise<{
  results: IngestResult[];
  created: number;
  updated: number;
  clustered: number;
  scrubbed: number;
}> {
  const scrub = scrubNonCompliantWireArticles();
  const sources = (options?.sources || WIRE_FEED_SOURCES).filter((s) => s.reputable);
  const perSource = Math.min(Math.max(options?.perSource ?? 4, 1), 20);
  const results: IngestResult[] = [];
  let created = 0;
  let updated = 0;
  let clustered = 0;
  // Recent pool for same-event clustering (refreshed lightly as we ingest).
  let clusterPool = listPublishedArticles({ limit: 120 });

  for (const source of sources) {
    const row: IngestResult = {
      sourceId: source.id,
      fetched: 0,
      relevant: 0,
      created: 0,
      updated: 0,
      clustered: 0,
      skipped: 0,
      rejectedPolitics: 0,
      rejectedSensitive: 0,
      rejectedDomain: 0,
      rejectedTopicGate: 0,
      rejectedPrerelease: 0,
    };
    try {
      const loaded = await loadSourceItems(source);
      const items = loaded.items;
      row.rejectedPrerelease = loaded.droppedPrerelease;
      row.fetched = items.length + loaded.droppedPrerelease;
      for (const item of items) {
        const topic = itemPassesTopicPolicy(source, item.title, item.summary);
        if (!topic.ok) {
          row.skipped += 1;
          if (topic.reason === 'topic_gate') row.rejectedTopicGate += 1;
          continue;
        }
        const verdict = evaluateWireSafety({
          title: item.title,
          summary: item.summary,
          link: item.link,
          allowedHosts: source.allowedHosts,
          topical: true,
        });
        if (verdict.ok === false) {
          row.skipped += 1;
          if (verdict.reason === 'politics') row.rejectedPolitics += 1;
          else if (verdict.reason === 'sensitive') row.rejectedSensitive += 1;
          else if (verdict.reason === 'domain') row.rejectedDomain += 1;
          continue;
        }
        row.relevant += 1;
        if (row.created + row.updated + row.clustered >= perSource) break;

        // Pre-cluster on raw title before expensive brief generation.
        const earlyHit = findEventClusterMatch(
          {
            headline: item.title,
            datePublished: toIso(item.published),
            sourceUrl: item.link,
            sourceName: source.name,
          },
          clusterPool
        );
        if (
          earlyHit &&
          earlyHit.sourceUrl &&
          earlyHit.sourceUrl !== item.link &&
          earlyHit.sourceName !== source.name
        ) {
          const appended = appendCorroboratingSource(earlyHit.id, {
            name: source.name,
            url: item.link,
            tier: source.tier,
            observedAt: new Date().toISOString(),
          });
          if (appended) {
            row.clustered += 1;
            clustered += 1;
            clusterPool = listPublishedArticles({ limit: 120 });
            continue;
          }
        }

        const input = await buildBilingualDigest({ source, item });
        // Re-check translated Chinese fields for politics/sensitive bleed.
        const post = evaluateWireSafety({
          title: `${input.headline} ${input.headlineZh}`,
          summary: `${input.summary} ${input.summaryZh}`,
          link: item.link,
          allowedHosts: source.allowedHosts,
          topical: true,
        });
        if (post.ok === false) {
          row.skipped += 1;
          if (post.reason === 'politics') row.rejectedPolitics += 1;
          else if (post.reason === 'sensitive') row.rejectedSensitive += 1;
          continue;
        }

        // Second pass with entities from the brief.
        const lateHit = findEventClusterMatch(
          {
            headline: input.headline,
            headlineZh: input.headlineZh,
            entities: input.entities,
            datePublished: input.datePublished,
            sourceUrl: item.link,
            sourceName: source.name,
          },
          clusterPool
        );
        if (
          lateHit &&
          lateHit.sourceUrl &&
          lateHit.sourceUrl !== item.link &&
          lateHit.externalId !== input.externalId
        ) {
          const appended = appendCorroboratingSource(lateHit.id, {
            name: source.name,
            url: item.link,
            tier: source.tier,
            observedAt: new Date().toISOString(),
          });
          if (appended) {
            // Merge entities into the primary row without creating a duplicate dispatch.
            if (input.entities?.length) {
              const merged = [
                ...new Set([...(lateHit.entities || []), ...input.entities].map((e) => e.trim()).filter(Boolean)),
              ].slice(0, 24);
              upsertWireArticle({
                slug: lateHit.slug,
                headline: lateHit.headline,
                summary: lateHit.summary,
                bodyMd: lateHit.bodyMd,
                keyFacts: lateHit.keyFacts.map((f) => f.text),
                headlineZh: lateHit.headlineZh,
                summaryZh: lateHit.summaryZh,
                bodyMdZh: lateHit.bodyMdZh,
                keyFactsZh: lateHit.keyFactsZh.map((f) => f.text),
                category: lateHit.category,
                authorName: lateHit.authorName,
                authorType: lateHit.authorType,
                authorUrl: lateHit.authorUrl,
                status: 'published',
                datePublished: lateHit.datePublished,
                dateModified: new Date().toISOString().replace(/Z$/, '+00:00'),
                language: lateHit.language,
                sourceUrl: lateHit.sourceUrl,
                sourceName: lateHit.sourceName,
                externalId: lateHit.externalId,
                tldr: lateHit.tldr,
                tldrZh: lateHit.tldrZh,
                briefBody: lateHit.briefBody,
                briefBodyZh: lateHit.briefBodyZh,
                entities: merged,
                signalType: lateHit.signalType,
                impactScore: Math.max(lateHit.impactScore || 0, input.impactScore || 0),
                keyMetrics: lateHit.keyMetrics,
                sourceTier: lateHit.sourceTier || source.tier,
                corroboratingSources: mergeCorroboratingSources(lateHit.corroboratingSources, {
                  name: source.name,
                  url: item.link,
                  tier: source.tier,
                  observedAt: new Date().toISOString(),
                }),
              });
            }
            row.clustered += 1;
            clustered += 1;
            clusterPool = listPublishedArticles({ limit: 120 });
            continue;
          }
        }

        const result = upsertWireArticle(input);
        if (result.created) {
          row.created += 1;
          created += 1;
        } else {
          row.updated += 1;
          updated += 1;
        }
        clusterPool = listPublishedArticles({ limit: 120 });
      }
    } catch (err) {
      row.error = err instanceof Error ? err.message : String(err);
    }
    results.push(row);
  }

  return { results, created, updated, clustered, scrubbed: scrub.removed };
}

export type DryRunItem = {
  title: string;
  link: string;
  summary: string;
  published: string;
  tier: WireSourceTier;
  category: WireCategorySlug;
  topicGate: 'pass' | 'skip' | 'n/a';
  topicGateReason?: string;
  safety: 'pass' | 'reject';
  safetyReason?: string;
  accepted: boolean;
};

export type DryRunResult = {
  sourceId: string;
  name: string;
  tier: WireSourceTier;
  url: string;
  requireTopicFilter: boolean;
  githubReleases: boolean;
  fetched: number;
  droppedPrerelease: number;
  accepted: number;
  rejected: number;
  items: DryRunItem[];
  error?: string;
};

/**
 * Single-source dry run: fetch + parse + filter, print-ready result, no DB writes.
 */
export async function dryRunWireSource(options: {
  sourceId: string;
  limit?: number;
}): Promise<DryRunResult> {
  const source = getWireFeedSourceById(options.sourceId);
  if (!source) {
    return {
      sourceId: options.sourceId,
      name: '',
      tier: 'L3',
      url: '',
      requireTopicFilter: false,
      githubReleases: false,
      fetched: 0,
      droppedPrerelease: 0,
      accepted: 0,
      rejected: 0,
      items: [],
      error: `Unknown source id: ${options.sourceId}`,
    };
  }
  const limit = Math.min(Math.max(options.limit ?? 8, 1), 40);
  const result: DryRunResult = {
    sourceId: source.id,
    name: source.name,
    tier: source.tier,
    url: source.url,
    requireTopicFilter: Boolean(source.requireTopicFilter),
    githubReleases: isGithubReleasesFeed(source),
    fetched: 0,
    droppedPrerelease: 0,
    accepted: 0,
    rejected: 0,
    items: [],
  };
  try {
    const loaded = await loadSourceItems(source);
    result.droppedPrerelease = loaded.droppedPrerelease;
    result.fetched = loaded.items.length + loaded.droppedPrerelease;
    for (const item of loaded.items.slice(0, limit)) {
      const cleaned = sanitizeRssSummary(item.summary) || item.summary;
      const category = classifyCategory(item.title, cleaned, source.defaultCategory);
      const topic = itemPassesTopicPolicy(source, item.title, cleaned);
      const safety = topic.ok
        ? evaluateWireSafety({
            title: item.title,
            summary: cleaned,
            link: item.link,
            allowedHosts: source.allowedHosts,
            topical: true,
          })
        : null;
      const accepted = Boolean(topic.ok && safety && safety.ok);
      if (accepted) result.accepted += 1;
      else result.rejected += 1;
      result.items.push({
        title: item.title,
        link: item.link,
        summary: cleaned.slice(0, 360),
        published: toIso(item.published),
        tier: source.tier,
        category,
        topicGate: source.requireTopicFilter
          ? topic.ok
            ? 'pass'
            : 'skip'
          : 'n/a',
        topicGateReason: topic.ok ? undefined : topic.reason,
        safety: !topic.ok ? 'reject' : safety && safety.ok ? 'pass' : 'reject',
        safetyReason: !topic.ok
          ? topic.reason
          : safety && !safety.ok
            ? safety.reason
            : undefined,
        accepted,
      });
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  return result;
}

/**
 * Re-write existing sourced digests into readable editorial briefs (paraphrase, not reprint).
 * Hub seed articles without sourceUrl are left untouched.
 */
export async function enrichExistingWireBriefs(options?: {
  limit?: number;
}): Promise<{ enriched: number; skipped: number }> {
  const limit = Math.min(Math.max(options?.limit ?? 40, 1), 100);
  const deskByName = new Map(WIRE_FEED_SOURCES.map((s) => [s.name, s]));
  let enriched = 0;
  let skipped = 0;

  const candidates = listWireArticlesForModeration(300)
    .filter((a) => a.sourceUrl && a.sourceName && a.externalId)
    .sort((a, b) => {
      const deskA = deskByName.get(a.sourceName || '');
      const deskB = deskByName.get(b.sourceName || '');
      // Prefer Chinese desks first — zh UI readability is the primary reading surface.
      const score = (desk?: { lang?: string; language?: string }, bodyZh?: string) =>
        ((desk?.language || desk?.lang) === 'zh' ? 0 : 2) +
        ((bodyZh || '').length < 800 ? 0 : 1);
      return score(deskA, a.bodyMdZh) - score(deskB, b.bodyMdZh);
    })
    .slice(0, limit);

  for (const article of candidates) {
    const desk = deskByName.get(article.sourceName || '');
    if (!desk) {
      skipped += 1;
      continue;
    }
    const force = process.env.WIRE_ENRICH_FORCE === '1';
    const already =
      /##\s*(Wire brief|电讯正文)/i.test(article.bodyMd) &&
      /##\s*(Source & notice|来源与声明)/i.test(article.bodyMdZh || article.bodyMd);
    if (!force && already && (article.bodyMdZh || '').length > 900) {
      skipped += 1;
      continue;
    }

    try {
      const pageExtract = await softExtractPage(article.sourceUrl!);
      // Prefer public summary text; strip prior Wire framing so we don't re-ingest our own prose.
      const rawSummary =
        (desk.language || desk.lang) === 'zh'
          ? article.summaryZh || article.summary || article.headlineZh || article.headline
          : article.summary || article.headline;
      const rssSummary = rawSummary
        .replace(/^综合\s+\S+\s+等公开(?:信息|报道)(?:整理)?[：:，,]?\s*/u, '')
        .replace(/^According to public reporting via [^,]+,\s*/i, '')
        .replace(/事件核心如下[：:]\s*/u, '')
        .replace(/Silicon News Wire[^.。]*[.。]?/gi, ' ')
        .trim();
      const briefs = await composeBilingualBriefs({
        title:
          (desk.language || desk.lang) === 'zh'
            ? article.headlineZh || article.headline
            : article.headline,
        rssSummary: (rssSummary || article.headlineZh || article.headline).slice(0, 2400),
        sourceName: desk.name,
        link: article.sourceUrl!,
        sourceLang: desk.language || desk.lang,
        pageExtract,
      });
      const post = evaluateWireSafety({
        title: `${briefs.headlineEn} ${briefs.headlineZh}`,
        summary: `${briefs.summaryEn} ${briefs.summaryZh}`,
        link: article.sourceUrl!,
        allowedHosts: desk.allowedHosts,
        topical: true,
      });
      if (post.ok === false) {
        skipped += 1;
        continue;
      }
      upsertWireArticle({
        slug: article.slug,
        headline: briefs.headlineEn,
        summary: briefs.summaryEn,
        bodyMd: briefs.bodyEn,
        keyFacts: briefs.factsEn,
        headlineZh: briefs.headlineZh,
        summaryZh: briefs.summaryZh,
        bodyMdZh: briefs.bodyZh,
        keyFactsZh: briefs.factsZh,
        category: article.category,
        authorName: desk.name,
        authorType: 'Organization',
        authorUrl: article.sourceUrl,
        status: 'published',
        datePublished: article.datePublished,
        dateModified: new Date().toISOString().replace(/Z$/, '+00:00'),
        language: desk.language || desk.lang,
        sourceUrl: article.sourceUrl,
        sourceName: desk.name,
        externalId: article.externalId,
        tldr: briefs.tldrEn,
        tldrZh: briefs.tldrZh,
        briefBody: briefs.briefBodyEn,
        briefBodyZh: briefs.briefBodyZh,
        entities: briefs.entities,
        signalType: briefs.signalType,
        impactScore: briefs.impactScore,
        keyMetrics: briefs.keyMetrics,
        sourceTier: desk.tier,
        corroboratingSources: article.corroboratingSources || [],
      });
      enriched += 1;
    } catch {
      skipped += 1;
    }
  }

  return { enriched, skipped };
}
