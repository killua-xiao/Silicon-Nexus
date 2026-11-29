/**
 * Copyright-aware wire briefs: original editorial rewrite, not verbatim reprint.
 * Uses RSS/public notes + optional soft page extract as source material only.
 * Emits a machine-readable Signal Packet (tldr / brief_body / entities / …).
 */
import {
  translateLines,
  translateText,
  translationChannelReady,
  translationLooksFailed,
  type TranslateLang,
} from './translate.ts';
import {
  filterDisclaimerFacts,
  joinEditorialClause,
  needsBodyExtract,
  repairBrokenAcronymCase,
  sanitizeRssSummary,
  stripLeadingUiChrome,
} from './wireSanitize.ts';import {
  clampImpactScore,
  normalizeWireSignalType,
  type WireSignalType,
} from './wireTypes.ts';

const MAX_SOURCE_CHARS = 3600;
const MAX_EXTRACT_CHARS = 2600;
const MAX_BRIEF_CHARS = 4200;
const MIN_BRIEF_WORDS = 180;
const MAX_BRIEF_WORDS = 420;

const CHROME_RE =
  /首页|IT圈|最会买|日夜间|随系统|主题色|投稿|RSS订阅|软媒|要知App|软媒魔方|责编|线索投递|评论：|收藏|客户端|Win10|Win11|cookie|subscribe|sign[\s-]?in|newsletter|related articles|in related context|share this|follow us|广告|注册登录|设置\s*日夜间|搜索\s*首页|资讯\s*智能车|智库\s*活动|MEET大会|AIGC|扫码关注|量子位的朋友们|软媒应用|业界\s*手机\s*电脑|专题\s*搜索/i;

function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => {
      try {
        return String.fromCharCode(Number(n));
      } catch {
        return ' ';
      }
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try {
        return String.fromCharCode(parseInt(h, 16));
      } catch {
        return ' ';
      }
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&ndash;|&mdash;/g, '—')
    .replace(/&hellip;/g, '…');
}

function stripTags(html: string): string {
  return normalizeSpace(
    decodeEntities(
      html
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
        .replace(/<header[\s\S]*?<\/header>/gi, ' ')
        .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
        .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    )
  );
}

function metaDescription(html: string): string {
  const og =
    /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i.exec(html)?.[1];
  const plain =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(html)?.[1];
  return normalizeSpace(decodeEntities(og || plain || ''));
}

function pickContentHtml(html: string): string {
  const patterns = [
    /<article[\s\S]*?<\/article>/i,
    /<(?:div|section)[^>]*(?:article-content|post-content|entry-content|articleBody|post_body|content-article|article__content)[^>]*>[\s\S]*?<\/(?:div|section)>/i,
    /<main[\s\S]*?<\/main>/i,
  ];
  for (const re of patterns) {
    const hit = re.exec(html)?.[0];
    if (hit && stripTags(hit).length > 180) return hit;
  }
  return html;
}

function isChromeChunk(s: string): boolean {
  if (!s || s.length < 18) return true;
  if (CHROME_RE.test(s)) return true;
  if (/来源：\s*\S+\s*$/u.test(s) && s.length < 40) return true;
  if (/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) && s.length < 80) return true;
  const shortTokens = (s.match(/[\u4e00-\u9fff]{1,2}/g) || []).length;
  const punct = (s.match(/[。！？.!?；;]/g) || []).length;
  if (shortTokens > 14 && punct === 0 && s.length > 36) return true;
  if ((s.match(/\//g) || []).length >= 4 && punct === 0) return true;
  return false;
}

function isSubstantiveSentence(s: string): boolean {
  if (isChromeChunk(s)) return false;
  if (s.length < 22 || s.length > 480) return false;
  if (/^https?:\/\//i.test(s)) return false;
  if (/^[\[\(（]/.test(s) && s.length < 40) return false;
  const letters = (s.match(/[A-Za-z\u4e00-\u9fff]/g) || []).length;
  return letters / Math.max(s.length, 1) > 0.45;
}

/** Soft extract — short public text for rewrite input only (never stored raw as body). */
export async function softExtractPage(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'SiliconNexusWireBot/1.0 (+https://silinex.xyz; editorial-brief)',
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return '';
    const html = await res.text();
    const meta = metaDescription(html);
    const mainText = stripTags(pickContentHtml(html));
    const lang = detectLang(mainText || meta);
    const sentences = splitSentences(`${meta}\n${mainText}`, lang)
      .map((s) => scrubInlineNoise(s, meta.slice(0, 80)))
      .filter(isSubstantiveSentence)
      .slice(0, 16);
    return sentences.join(lang === 'zh' ? '' : ' ').slice(0, MAX_EXTRACT_CHARS);
  } catch {
    return '';
  }
}

function detectLang(text: string): TranslateLang {
  const zh = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  return zh >= en ? 'zh' : 'en';
}

function scrubInlineNoise(s: string, title = ''): string {
  let out = decodeEntities(s)
    .replace(/综合公开报道[，,]\s*/g, '')
    .replace(/扫码关注\S*/g, ' ')
    .replace(/量子位的朋友们/g, ' ')
    .replace(/[\u4e00-\u9fff]{2,8}\s*发自\s*[^\s，。]{1,16}/g, ' ')
    .replace(/公众号\s*[A-Za-z0-9_\u4e00-\u9fff]+/g, ' ')
    .replace(/量子位\s*\|\s*/g, ' ')
    .replace(/\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}:\d{2}/g, ' ')
    .replace(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/g, ' ')
    .replace(/来源：\s*\S+/g, ' ')
    .replace(/作者：\s*\S+/g, ' ')
    .replace(/责编：\s*\S+/g, ' ')
    .replace(/\bIn related context[,:]?\s*/gi, ' ')
    .replace(/\b(?:Share|Tweet|Follow|Subscribe|Related articles?)\b(?:\s*[:|·•])?\s*/gi, ' ')
    .replace(/\b(?:Share|Tweet)(?=[A-Z])/g, '');
  out = stripLeadingUiChrome(out);
  if (title) {
    const bare = title.replace(/[！!？?。.]$/u, '').trim();
    if (bare.length >= 8) {
      out = out.split(bare).join(' ');
      out = out.split(`${bare} – 量子位`).join(' ');
      out = out.split(`${bare} - 量子位`).join(' ');
    }
  }
  return normalizeSpace(out);
}

function splitSentences(text: string, lang: TranslateLang): string[] {
  const normalized = scrubInlineNoise(text);
  const parts =
    lang === 'zh'
      ? normalized.split(/(?<=[。！？；])\s*|\n+/)
      : normalized.split(/(?<=[.!?])\s+(?=[A-Z0-9“"'])|\n+/);
  return parts.map((p) => p.trim()).filter((p) => p.length > 8);
}

function polishSentence(s: string, lang: TranslateLang, sourceName: string, title = ''): string {
  let out = scrubInlineNoise(s, title)
    .replace(/^据(?:悉|了解|介绍|报道)[，,]\s*/u, '')
    .replace(/^(?:According to|Reports say|It is reported that)\s+/i, '')
    .replace(new RegExp(`^${escapeReg(sourceName)}\\s*\\d*\\s*[月日]*\\s*消息[，,]?\\s*`, 'u'), '')
    .replace(new RegExp(`${escapeReg(sourceName)}\\s*\\d+\\s*月\\s*\\d+\\s*日消息[，,]?\\s*`, 'gu'), '')
    .replace(/(?:11|12|\d{1,2})月\d{1,2}日，?/g, (m, offset) => (offset === 0 ? m : '同日，'))
    .replace(/\s+/g, ' ')
    .trim();
  // Collapse duplicated date leads like "11月9日，… 11月9日，…"
  out = out.replace(/((?:\d{1,2}月\d{1,2}日)[，,]?)([^。]{8,40}?)\1/u, '$1$2');

  if (lang === 'zh') {
    out = out
      .replace(/今天（\d+）日晚间/g, '近日')
      .replace(/官微今天宣布/g, '官方渠道宣布')
      .replace(/转发有关微博并发文/g, '转发相关动态并表示')
      .replace(/IT之家注：/g, '')
      .replace(/现汇率约合/g, '约合')
      .replace(/该版本推出了/g, '新版本推出了');
  } else {
    out = out
      .replace(/\bannounced today that\b/gi, 'said')
      .replace(/\baccording to reports\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (out) out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out;
}

function escapeReg(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Structural editorial rewrite when no LLM is available:
 * reframe lead, regroup facts, keep readable length without pasting chrome.
 */
function heuristicParaphrase(
  sentences: string[],
  lang: TranslateLang,
  sourceName: string,
  title = ''
): string[] {
  const cleaned = sentences
    .map((s) => polishSentence(s, lang, sourceName, title))
    .filter(isSubstantiveSentence)
    .filter((s) => {
      if (!title) return true;
      const bare = title.replace(/[！!？?。.]$/u, '').trim();
      // Drop near-title-only crumbs
      return !(bare && s.length < bare.length + 18 && s.includes(bare.slice(0, 12)));
    })
    .filter((s, i, arr) => arr.findIndex((x) => x.slice(0, 36) === s.slice(0, 36)) === i)
    .slice(0, 12);

  if (!cleaned.length) return [];

  if (lang === 'zh') {
    const lead = `综合 ${sourceName} 等公开报道整理：${cleaned[0]}`;
    const context = cleaned.slice(1, 4);
    const detail = cleaned.slice(4, 8);
    const close = cleaned.slice(8, 11);
    const paras = [
      lead,
      context.length ? `事件脉络方面，${context.join('')}` : '',
      detail.length ? `公开信息还提到：${detail.join('')}` : '',
      close.length ? `后续观察点包括：${close.join('')}` : '',
    ];
    return paras.map((p) => p.trim()).filter((p) => p.length > 24);
  }

  const leadCore = stripLeadingUiChrome(cleaned[0]);
  const lead = joinEditorialClause(
    `According to public reporting via ${sourceName}, `,
    leadCore
  );
  const context = stripLeadingUiChrome(cleaned.slice(1, 4).join(' '));
  const detail = stripLeadingUiChrome(cleaned.slice(4, 8).join(' '));
  const close = stripLeadingUiChrome(cleaned.slice(8, 11).join(' '));
  // Avoid "In related context," scaffolding — it often glued onto chrome tokens and
  // produced clipped leads like "afeguards". Use plain follow-on paragraphs instead.
  const paras = [
    lead,
    context,
    detail ? joinEditorialClause('Reporting also notes that ', detail) : '',
    close ? `Points still worth watching: ${close}` : '',
  ];
  return paras.map((p) => repairBrokenAcronymCase(p.trim())).filter((p) => p.length > 24);
}

function packParagraphs(sentences: string[], lang: TranslateLang): string[] {
  if (!sentences.length) {
    return lang === 'zh'
      ? ['本电讯依据公开报道整理要点，细节以原文为准。']
      : ['This brief consolidates publicly reported points; details remain on the origin page.'];
  }
  const paras: string[] = [];
  let buf: string[] = [];
  for (const s of sentences) {
    buf.push(s);
    if (buf.length >= 2) {
      paras.push(buf.join(lang === 'zh' ? '' : ' '));
      buf = [];
    }
  }
  if (buf.length) paras.push(buf.join(lang === 'zh' ? '' : ' '));
  return paras.slice(0, 6);
}

export type WireSignalPacket = {
  headline: string;
  summary: string;
  tldr: string[];
  briefBody: string;
  entities: string[];
  signalType: WireSignalType;
  impactScore: number;
  keyMetrics: string[];
};

export type WireBrief = {
  summary: string;
  bodyMd: string;
  keyFacts: string[];
  tldr: string[];
  briefBody: string;
  entities: string[];
  signalType: WireSignalType;
  impactScore: number;
  keyMetrics: string[];
  headline?: string;
};

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = (raw || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function asStringList(value: unknown, max = 12): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((x) => repairBrokenAcronymCase(String(x || '').trim()))
    .filter(Boolean)
    .filter((x) => !/not a verbatim|全文转载|origin page|原文为准/i.test(x))
    .slice(0, max);
}

function parseSignalPacket(raw: string, fallbackTitle: string): WireSignalPacket | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;
  const briefBody = repairBrokenAcronymCase(String(obj.brief_body || obj.briefBody || '').trim());
  const tldr = asStringList(obj.tldr, 3);
  if (!briefBody || briefBody.length < 120) return null;
  const summary = repairBrokenAcronymCase(
    String(obj.summary || tldr[0] || briefBody.split(/\n+/)[0] || '').trim()
  );
  return {
    headline: repairBrokenAcronymCase(String(obj.headline || fallbackTitle).trim()) || fallbackTitle,
    summary: summary.slice(0, 280),
    tldr: tldr.slice(0, 3),
    briefBody,
    entities: asStringList(obj.entities, 16),
    signalType: normalizeWireSignalType(String(obj.signal_type || obj.signalType || 'other')),
    impactScore: clampImpactScore(Number(obj.impact_score ?? obj.impactScore ?? 0)),
    keyMetrics: asStringList(obj.key_metrics || obj.keyMetrics, 12),
  };
}

async function llmRewrite(input: {
  title: string;
  notes: string;
  lang: TranslateLang;
  sourceName: string;
}): Promise<WireSignalPacket | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.NEXUS_TRANSLATE_MODEL || 'gpt-4o-mini';
  const langLabel = input.lang === 'zh' ? 'Simplified Chinese' : 'English';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `You are the Silicon News Wire desk editor writing a high-density Signal Packet in ${langLabel}.
Return ONLY valid JSON with keys:
headline, summary, tldr, brief_body, entities, signal_type, impact_score, key_metrics.

Field rules:
- headline: calm wire-service style. If the source title is clickbait, emotional, or Chinese title-bait, rewrite it into a restrained newsroom headline. Keep brand/product names intact (e.g. LVMH, NVIDIA, GPT-6.2). Never invent casing bugs like "lVMH".
- summary: one dense lead sentence (not a teaser), original paraphrase.
- tldr: exactly 3 substantive bullets — (1) What happened (2) Why it matters (3) Key technical detail. NO copyright disclaimers, NO "read the original", NO source-desk boilerplate.
- brief_body: ${MIN_BRIEF_WORDS}-${MAX_BRIEF_WORDS} words of structured original prose covering background, core metrics/changes, and industry impact. Use plain paragraphs separated by blank lines. No markdown headings. No verbatim copy of source sentences. No long quotations. No politics/hype.
- entities: array of key entities (companies, products, models, people, labs).
- signal_type: one of release|research|hardware|safety|policy|business|other.
- impact_score: integer 1-10 for signal importance to AI/chip/robotics readers.
- key_metrics: array of concrete numeric metrics found in the notes (revenue deltas, params, yield, latency, $ amounts). Empty array if none.

Compliance:
- ORIGINAL paraphrase only — never paste sponsor blurbs, newsletter footers, or "brought to you by / sign up for / read more at".
- Do not invent numbers or claims absent from the notes.
- Do not add a source footer; the caller adds a one-line attribution.`,
        },
        {
          role: 'user',
          content: `Title: ${input.title}\nDesk: ${input.sourceName}\nNotes:\n${input.notes.slice(0, MAX_SOURCE_CHARS)}`,
        },
      ],
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) return null;
  return parseSignalPacket(text, input.title);
}

function scrubNotes(raw: string): string {
  return normalizeSpace(
    decodeEntities(raw)
      .replace(/##[^\n]*/g, ' ')
      .replace(/来源摘录：[\s\S]*?(?=\n|$)/g, ' ')
      .replace(/Digest of \[[^\]]+\]\([^)]+\)[^.。]*[.。]?/gi, ' ')
      .replace(/Read the original:[^\n]*/gi, ' ')
      .replace(/阅读原文：[^\n]*/g, ' ')
      .replace(/Silicon News Wire[^\n]*/gi, ' ')
      .replace(/本电讯由[\s\S]*?原文页面为准。[^\n]*/g, ' ')
      .replace(/This Silicon News Wire brief[\s\S]*?origin page\./gi, ' ')
      .replace(/_?Silicon News Wire[\s\S]*?reprint\.?_?/gi, ' ')
      .replace(CHROME_RE, ' ')
  );
}

function gatherNotes(rssSummary: string, pageExtract: string, title: string): string {
  const rssLang = detectLang(rssSummary || title);
  const rssParts = splitSentences(scrubNotes(rssSummary || title), rssLang)
    .map((s) => scrubInlineNoise(s, title))
    .filter(isSubstantiveSentence);
  const extractParts = splitSentences(scrubNotes(pageExtract || ''), detectLang(pageExtract || title))
    .map((s) => scrubInlineNoise(s, title))
    .filter(isSubstantiveSentence)
    .filter((s) => !rssParts.some((r) => r.includes(s.slice(0, 28)) || s.includes(r.slice(0, 28))));

  const merged = [...rssParts, ...extractParts.slice(0, 8)];
  const joiner = rssLang === 'zh' ? '' : ' ';
  return merged.join(joiner).slice(0, MAX_SOURCE_CHARS);
}

function finalizeParagraph(p: string, sourceName: string, title: string): string {
  let out = scrubInlineNoise(p, title)
    .replace(new RegExp(`\\s*[–—-]\\s*${escapeReg(sourceName)}`, 'g'), '')
    .replace(new RegExp(`${escapeReg(sourceName)}\\s*[|｜]\\s*`, 'g'), '')
    .replace(/^[，,、；;：:\s]+/u, '')
    .replace(/同日，同日，/g, '同日，')
    .replace(/(同日，){2,}/g, '同日，')
    .replace(/([，。；])\1+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Drop leftover fragments that are mostly punctuation after title scrub.
  if (out.length < 18) return '';
  return out;
}

/** Single-line source desk + origin link — the only compliance footer on the page. */
export function sourceDeskFooter(
  lang: TranslateLang,
  sourceName: string,
  link: string
): string {
  return lang === 'zh'
    ? `来源台：**${sourceName}** · [原文链接](${link})`
    : `Source desk: **${sourceName}** · [origin link](${link})`;
}

function wrapBriefBody(
  paragraphs: string[],
  lang: TranslateLang,
  sourceName: string,
  title: string,
  link: string
): string {
  const clipped: string[] = [];
  let total = 0;
  for (const raw of paragraphs) {
    const p = finalizeParagraph(raw, sourceName, title);
    if (!p) continue;
    // Never embed copyright disclaimers inside the brief body.
    if (/not a verbatim|全文转载|完整表述与上下文以原文|paraphrased brief for readability/i.test(p)) {
      continue;
    }
    if (total >= MAX_BRIEF_CHARS) break;
    clipped.push(repairBrokenAcronymCase(p));
    total += p.length;
  }
  if (!clipped.length) {
    clipped.push(
      lang === 'zh'
        ? `综合 ${sourceName} 公开报道整理的信号要点。`
        : `Brief consolidated from public reporting via ${sourceName}.`
    );
  }

  const lead =
    lang === 'zh'
      ? `## 电讯正文\n\n${clipped.join('\n\n')}`
      : `## Wire brief\n\n${clipped.join('\n\n')}`;

  return `${lead}\n\n---\n\n${sourceDeskFooter(lang, sourceName, link)}\n`;
}

function briefBodyFromParagraphs(paragraphs: string[]): string {
  return paragraphs
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => !/not a verbatim|全文转载|来源台：|Source desk:/i.test(p))
    .join('\n\n');
}

function heuristicImpact(title: string, notes: string, categoryHint = ''): number {
  const blob = `${title}\n${notes}\n${categoryHint}`.toLowerCase();
  let score = 4;
  if (/\bgpt-?\d|claude|gemini|llama|deepseek|openai|anthropic|nvidia|tsmc|hbm/i.test(blob)) score += 2;
  if (/\blaunch\b|release|发布|开源|open[\s-]?sourc/i.test(blob)) score += 1;
  if (/\bbillion\b|%\s*(?:up|down)|增长|下滑|yield|params?|参数/i.test(blob)) score += 1;
  if (/\bsafety\b|对齐|监管|policy|ban\b/i.test(blob)) score += 1;
  return clampImpactScore(Math.min(9, score));
}

function heuristicSignalType(title: string, notes: string): WireSignalType {
  const blob = `${title}\n${notes}`;
  if (/safety|对齐|jailbreak|red[\s-]?team/i.test(blob)) return 'safety';
  if (/policy|regulat|立法|监管|ban\b|export control/i.test(blob)) return 'policy';
  if (/chip|GPU|HBM|semiconductor|晶圆|良率|hardware|ASIC/i.test(blob)) return 'hardware';
  if (/paper|arxiv|research|benchmark|评测|论文/i.test(blob)) return 'research';
  if (/funding|IPO|acquisi|营收|财报|raises?\b|\$\d/i.test(blob)) return 'business';
  if (/launch|release|ships?|发布|开源|announc/i.test(blob)) return 'release';
  return 'other';
}

function heuristicEntities(title: string, notes: string): string[] {
  const blob = `${title} ${notes}`;
  const found = new Set<string>();
  const patterns = [
    /\bOpenAI\b/g,
    /\bAnthropic\b/g,
    /\bGoogle\b/g,
    /\bDeepMind\b/g,
    /\bNVIDIA\b/gi,
    /\bAMD\b/g,
    /\bTSMC\b/g,
    /\bIntel\b/g,
    /\bMeta\b/g,
    /\bMicrosoft\b/g,
    /\bHugging Face\b/gi,
    /\bGPT-[\w.]+\b/gi,
    /\bClaude\b/g,
    /\bGemini\b/g,
    /\bLlama\s?\d[\w.-]*/gi,
    /\bDeepSeek\b/gi,
    /\bLVMH\b/gi,
  ];
  for (const re of patterns) {
    for (const m of blob.match(re) || []) {
      const norm = m.replace(/\bnvidia\b/i, 'NVIDIA').replace(/\blvmh\b/i, 'LVMH');
      found.add(norm);
      if (found.size >= 12) break;
    }
  }
  return [...found];
}

function heuristicMetrics(notes: string): string[] {
  const metrics: string[] = [];
  const patterns = [
    /\$[\d,.]+(?:\s*(?:billion|million|B|M))?/gi,
    /\b\d+(?:\.\d+)?%\b/g,
    /\b\d+(?:\.\d+)?\s*(?:billion|million|B|M|params?|参数|tokens?)\b/gi,
  ];
  for (const re of patterns) {
    for (const m of notes.match(re) || []) {
      const t = m.trim();
      if (t && !metrics.includes(t)) metrics.push(t);
      if (metrics.length >= 8) return metrics;
    }
  }
  return metrics;
}

function buildHeuristicTldr(
  paragraphs: string[],
  summary: string,
  lang: TranslateLang
): string[] {
  const seeds = filterDisclaimerFacts([
    summary,
    ...paragraphs.flatMap((p) => splitSentences(p, lang)).slice(0, 6),
  ]);
  const unique: string[] = [];
  for (const s of seeds) {
    const clipped = s.length > 160 ? `${s.slice(0, 157)}…` : s;
    if (!unique.some((u) => u.slice(0, 40) === clipped.slice(0, 40))) unique.push(clipped);
    if (unique.length >= 3) break;
  }
  while (unique.length < 3) {
    unique.push(
      lang === 'zh'
        ? ['事件要点待补全。', '行业影响仍在观察。', '关键技术细节见正文。'][unique.length]
        : ['What happened: details in brief body.', 'Why it matters: sector watchpoint.', 'Key technical detail: see brief body.'][
            unique.length
          ]
    );
  }
  return unique.slice(0, 3);
}

function extractBodyParagraphs(bodyMd: string): string[] {
  return bodyMd
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith('##') &&
        !l.startsWith('---') &&
        !l.startsWith('阅读原文') &&
        !l.startsWith('Read the original') &&
        !l.startsWith('本电讯由') &&
        !l.startsWith('This Silicon News Wire') &&
        !l.startsWith('来源台：') &&
        !l.startsWith('Source desk:') &&
        !l.startsWith('## 来源') &&
        !l.startsWith('## Source')
    )
    .filter((l) => !/^\[.+\]\(.+\)$/.test(l));
}

export async function composeWireBrief(input: {
  title: string;
  rssSummary: string;
  sourceName: string;
  link: string;
  lang: TranslateLang;
  pageExtract?: string;
}): Promise<WireBrief> {
  // Never seed briefs from sponsor blurbs / thin RSS crumbs.
  const cleanedRss = sanitizeRssSummary(input.rssSummary);
  const extract = (input.pageExtract || '').trim();
  const forceExtract = needsBodyExtract(input.rssSummary) || !cleanedRss;
  const notes = gatherNotes(
    forceExtract ? '' : cleanedRss,
    extract || cleanedRss,
    input.title
  );

  const llm = await llmRewrite({
    title: input.title,
    notes: notes || extract || cleanedRss || input.title,
    lang: input.lang,
    sourceName: input.sourceName,
  });

  let paragraphs: string[];
  let packet: WireSignalPacket | null = llm;

  if (llm) {
    paragraphs = llm.briefBody
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, 10);
  } else {
    const noteLang = detectLang(notes || input.title);
    let working = notes || extract || cleanedRss || input.title;
    if (noteLang !== input.lang) {
      const translated = await translateText(working.slice(0, 2200), noteLang, input.lang);
      if (!translationLooksFailed(working.slice(0, 2200), translated, input.lang)) {
        working = translated;
      }
    }
    if (detectLang(working) !== input.lang) {
      // Never glue an English scaffold onto Chinese notes (or the reverse).
      paragraphs =
        input.lang === 'zh'
          ? [
              `（翻译通道暂繁忙）本条源语为英文，中文改写稍后补齐；请先阅读英文电讯或原文。`,
              `来源台：${input.sourceName}。`,
            ]
          : [
              `Paraphrased Silicon News Wire brief filed from ${input.sourceName}.`,
              `English rewrite is pending; open the Chinese edition (?lang=zh) for the full editorial brief.`,
              `This English surface keeps citable metadata only — not a bilingual mashup.`,
            ];
    } else {
      const sentences = heuristicParaphrase(
        splitSentences(working, input.lang),
        input.lang,
        input.sourceName,
        input.title
      );
      paragraphs = sentences.length
        ? sentences.slice(0, 6)
        : packParagraphs(splitSentences(working, input.lang), input.lang);
    }
  }

  const summaryRaw = packet?.summary || paragraphs[0] || input.title;
  const summary =
    summaryRaw.length > 220 ? `${summaryRaw.slice(0, 217)}…` : summaryRaw;

  const briefBody =
    packet?.briefBody || briefBodyFromParagraphs(paragraphs) || summary;

  const tldr =
    packet?.tldr && packet.tldr.length >= 3
      ? filterDisclaimerFacts(packet.tldr).slice(0, 3)
      : buildHeuristicTldr(paragraphs, summary, input.lang);

  // keyFacts mirrors tldr for legacy HTML Silicon TL;DR — never copyright blurbs.
  const keyFacts = tldr.length
    ? tldr
    : filterDisclaimerFacts(
        splitSentences(notes || input.title, detectLang(notes || input.title))
          .filter(isSubstantiveSentence)
          .slice(0, 3)
          .map((s) => (s.length > 140 ? `${s.slice(0, 137)}…` : s))
      );

  const entities = packet?.entities?.length
    ? packet.entities
    : heuristicEntities(input.title, notes || briefBody);
  const signalType = packet?.signalType || heuristicSignalType(input.title, notes || briefBody);
  const impactScore =
    packet?.impactScore && packet.impactScore > 0
      ? packet.impactScore
      : heuristicImpact(input.title, notes || briefBody);
  const keyMetrics = packet?.keyMetrics?.length
    ? packet.keyMetrics
    : heuristicMetrics(notes || briefBody);

  return {
    summary: repairBrokenAcronymCase(summary),
    bodyMd: wrapBriefBody(paragraphs, input.lang, input.sourceName, input.title, input.link),
    keyFacts,
    tldr: keyFacts.slice(0, 3),
    briefBody: repairBrokenAcronymCase(briefBody),
    entities,
    signalType,
    impactScore,
    keyMetrics,
    headline: packet?.headline ? repairBrokenAcronymCase(packet.headline) : undefined,
  };
}

export type BilingualWireBriefs = {
  headlineEn: string;
  headlineZh: string;
  summaryEn: string;
  summaryZh: string;
  bodyEn: string;
  bodyZh: string;
  factsEn: string[];
  factsZh: string[];
  tldrEn: string[];
  tldrZh: string[];
  briefBodyEn: string;
  briefBodyZh: string;
  entities: string[];
  signalType: WireSignalType;
  impactScore: number;
  keyMetrics: string[];
};

/** Build bilingual briefs from one set of notes. */
export async function composeBilingualBriefs(input: {
  title: string;
  rssSummary: string;
  sourceName: string;
  link: string;
  sourceLang: TranslateLang;
  pageExtract?: string;
}): Promise<BilingualWireBriefs> {
  const primary = await composeWireBrief({
    title: input.title,
    rssSummary: input.rssSummary,
    sourceName: input.sourceName,
    link: input.link,
    lang: input.sourceLang,
    pageExtract: input.pageExtract,
  });

  const otherLang: TranslateLang = input.sourceLang === 'en' ? 'zh' : 'en';
  const canTranslate = await translationChannelReady();
  const primaryHeadline = primary.headline || input.title;
  const headlineOtherRaw = canTranslate
    ? otherLang === 'zh'
      ? await translateText(primaryHeadline, 'en', 'zh')
      : await translateText(primaryHeadline, 'zh', 'en')
    : primaryHeadline;
  const headlineOther = translationLooksFailed(primaryHeadline, headlineOtherRaw, otherLang)
    ? primaryHeadline
    : headlineOtherRaw;

  const primaryParas = extractBodyParagraphs(primary.bodyMd);
  const translatedParas = canTranslate
    ? await translateLines(primaryParas, input.sourceLang, otherLang)
    : primaryParas.slice();
  const paraOk = translatedParas.map(
    (p, i) => !translationLooksFailed(primaryParas[i] || '', p, otherLang)
  );
  const okCount = paraOk.filter(Boolean).length;
  // Accept majority success (free providers can drop a chunk under rate limits)
  // instead of discarding the whole Chinese brief for one failed paragraph.
  const translationOk =
    canTranslate &&
    okCount > 0 &&
    okCount >= Math.max(1, Math.ceil(primaryParas.length * 0.5));
  const usableParas = translationOk
    ? translatedParas.map((p, i) => {
        if (paraOk[i]) return p;
        return otherLang === 'zh'
          ? '（本段译文暂缺，完整英文电讯见默认英文版。）'
          : '(This paragraph is temporarily unavailable in English; see the Chinese edition.)';
      })
    : translatedParas;

  let otherBody: string;
  let otherSummary: string;
  let otherFacts: string[];
  let otherBriefBody: string;

  if (translationOk) {
    otherBody = wrapBriefBody(
      usableParas,
      otherLang,
      input.sourceName,
      otherLang === input.sourceLang ? primaryHeadline : headlineOther,
      input.link
    );
    const summarySrc = usableParas.find((p, i) => paraOk[i]) || usableParas[0] || primary.summary;
    otherSummary =
      summarySrc && summarySrc.length > 220 ? `${summarySrc.slice(0, 217)}…` : summarySrc || primary.summary;
    otherFacts = filterDisclaimerFacts(
      await translateLines(primary.keyFacts, input.sourceLang, otherLang)
    ).slice(0, 3);
    otherBriefBody = briefBodyFromParagraphs(usableParas);
  } else if (otherLang === 'zh') {
    // EN→ZH unavailable: keep Chinese chrome + short pointer.
    const notice =
      '（翻译通道暂繁忙：完整英文电讯见默认英文版；恢复后将自动补中文改写。以下为标题级摘要占位。）';
    otherBody = wrapBriefBody(
      [notice, `原题：${headlineOther}`],
      'zh',
      input.sourceName,
      headlineOther,
      input.link
    );
    otherSummary = notice;
    otherFacts = [
      '事件要点见英文电讯。',
      '行业影响待中文改写补齐。',
      '关键技术细节见默认英文版。',
    ];
    otherBriefBody = notice;
  } else {
    // ZH→EN unavailable: NEVER concatenate English scaffolds onto raw Chinese.
    const deskEn = asciiDeskName(input.sourceName);
    const enHeadline = latinSlugTokens(input.title).length
      ? `${titleCaseTokens(latinSlugTokens(input.title))} — brief from ${deskEn}`
      : `Wire brief from ${deskEn}`;
    otherSummary = `Paraphrased Silicon News Wire brief filed from ${deskEn}. Open the Chinese edition (?lang=zh) for the full editorial rewrite.`;
    otherBody = wrapBriefBody(
      [
        otherSummary,
        `The Chinese paraphrased brief is the reading surface until an English rewrite is available.`,
        'This English record keeps citable metadata only — not a bilingual mashup.',
      ],
      'en',
      input.sourceName,
      enHeadline,
      input.link
    );
    otherFacts = [
      `What happened: filing from ${deskEn} (Chinese original).`,
      'Why it matters: English rewrite pending — use ?lang=zh for full brief.',
      'Key technical detail: see Chinese edition.',
    ];
    otherBriefBody = otherSummary;
    return {
      headlineEn: enHeadline,
      headlineZh: input.title,
      summaryEn: otherSummary,
      summaryZh: primary.summary,
      bodyEn: otherBody,
      bodyZh: primary.bodyMd,
      factsEn: otherFacts,
      factsZh: primary.keyFacts,
      tldrEn: otherFacts,
      tldrZh: primary.tldr,
      briefBodyEn: otherBriefBody,
      briefBodyZh: primary.briefBody,
      entities: primary.entities,
      signalType: primary.signalType,
      impactScore: primary.impactScore,
      keyMetrics: primary.keyMetrics,
    };
  }

  const packetShared = {
    entities: primary.entities,
    signalType: primary.signalType,
    impactScore: primary.impactScore,
    keyMetrics: primary.keyMetrics,
  };

  if (input.sourceLang === 'en') {
    return {
      headlineEn: primaryHeadline,
      headlineZh: translationOk || otherLang === 'zh' ? headlineOther : primaryHeadline,
      summaryEn: primary.summary,
      summaryZh: otherSummary,
      bodyEn: primary.bodyMd,
      bodyZh: otherBody,
      factsEn: primary.keyFacts,
      factsZh: otherFacts,
      tldrEn: primary.tldr,
      tldrZh: otherFacts,
      briefBodyEn: primary.briefBody,
      briefBodyZh: otherBriefBody,
      ...packetShared,
    };
  }

  return {
    headlineEn: headlineOther,
    headlineZh: primaryHeadline,
    summaryEn: otherSummary,
    summaryZh: primary.summary,
    bodyEn: otherBody,
    bodyZh: primary.bodyMd,
    factsEn: otherFacts,
    factsZh: primary.keyFacts,
    tldrEn: otherFacts,
    tldrZh: primary.tldr,
    briefBodyEn: otherBriefBody,
    briefBodyZh: primary.briefBody,
    ...packetShared,
  };
}

function asciiDeskName(sourceName: string): string {
  const raw = (sourceName || '').trim();
  if (!raw || /[\u4e00-\u9fff]/.test(raw)) {
    if (/it.?home|ithome|it之家/i.test(raw)) return 'IT Home';
    if (/量子位|qbit/i.test(raw)) return 'QbitAI';
    if (/机器之心|synced/i.test(raw)) return 'Synced';
    return 'the source desk';
  }
  return raw;
}

/** Latin / numeric tokens for semantic English slugs from mixed titles. */
export function latinSlugTokens(title: string): string[] {
  return (title.toLowerCase().match(/[a-z0-9]+/g) || []).filter((t) => t.length > 0);
}

function titleCaseTokens(tokens: string[]): string {
  return tokens
    .slice(0, 8)
    .map((t) => (t.length <= 3 ? t.toUpperCase() : t.charAt(0).toUpperCase() + t.slice(1)))
    .join(' ');
}

/** Collapse hyphen runs and trim edges for wire article slugs. */
export function sanitizeWireSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
