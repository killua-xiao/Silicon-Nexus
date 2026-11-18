/**
 * Lightweight translation for wire digests.
 * Prefer DeepSeek (DEEPSEEK_API_KEY) when present — cheap OpenAI-compatible chat
 * completions; then Gemini (GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY),
 * then NEXUS_TRANSLATE_URL (LibreTranslate-compatible) or OPENAI_API_KEY;
 * falls back to Bing (cn.bing.com; no key), MyMemory, then optional google-translate-api-x.
 *
 * Optional GEMINI_API_BASE + CF_AIG_TOKEN (alias GEMINI_GATEWAY_TOKEN) route
 * generateContent through Cloudflare AI Gateway. The Gemini key is sent as
 * x-goog-api-key and as the `key` query param (BYOK; the gateway requires the
 * query form on native :generateContent). Unset, requests go to Google directly.
 *
 * A configured API key does NOT mean the channel works —
 * translationChannelReady() probes a real en→zh sample. When LLM providers fail,
 * chunks are re-split to MyMemory-safe sizes so free fallbacks run.
 *
 * Cost discipline: prefer deepseek-chat (not reasoner), large LLM chunks, in-memory
 * cache, and batched translateLines so we do not pay per-paragraph system prompts.
 */

const DEFAULT_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com';
const DEFAULT_GEMINI_TRANSLATE_MODEL = 'gemini-3.8-flash';
const DEFAULT_DEEPSEEK_API_BASE = 'https://api.deepseek.com';
const DEFAULT_DEEPSEEK_TRANSLATE_MODEL = 'deepseek-chat';
const LLM_CHUNK_CHARS = 8000;
/** MyMemory free tier rejects queries over ~500 chars. */
const FALLBACK_CHUNK_CHARS = 450;
const LLM_TIMEOUT_MS = 20000;
const FALLBACK_TIMEOUT_MS = 6000;
/** After this many consecutive LLM failures, skip that provider for the process lifetime. */
const LLM_FAIL_SKIP_AFTER = 2;
const LINE_BATCH_SEP = '\n\n§§§NEXUS§§§\n\n';

export function geminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY || '').trim();
}

/** Official Gemini generateContent origin. Trailing slashes are stripped. */
export function geminiApiBase(): string {
  const raw = (process.env.GEMINI_API_BASE || '').trim();
  if (!raw) return DEFAULT_GEMINI_API_BASE;
  return raw.replace(/\/+$/, '');
}

/** Cloudflare AI Gateway token, if any. Prefer CF_AIG_TOKEN over GEMINI_GATEWAY_TOKEN. */
export function geminiGatewayToken(): string {
  return (process.env.CF_AIG_TOKEN || process.env.GEMINI_GATEWAY_TOKEN || '').trim();
}

/** Official Gemini Flash model, overridable. Shared NEXUS_TRANSLATE_MODEL is used only if it is a gemini-* id. */
export function geminiTranslateModel(): string {
  const specific = (process.env.GEMINI_TRANSLATE_MODEL || '').trim();
  if (specific) return specific;
  const shared = (process.env.NEXUS_TRANSLATE_MODEL || '').trim();
  if (/^gemini[-/]/i.test(shared)) return shared.replace(/^models\//i, '');
  return DEFAULT_GEMINI_TRANSLATE_MODEL;
}

export function deepseekApiKey(): string {
  return (process.env.DEEPSEEK_API_KEY || '').trim();
}

/**
 * DeepSeek OpenAI-compatible origin without a trailing `/v1`.
 * Callers append `/v1/chat/completions`.
 */
export function deepseekApiBase(): string {
  const raw = (process.env.DEEPSEEK_API_BASE || '').trim();
  if (!raw) return DEFAULT_DEEPSEEK_API_BASE;
  return raw.replace(/\/+$/, '').replace(/\/v1$/i, '');
}

/** Prefer deepseek-chat (cheap). Ignore shared gpt/gemini model ids. */
export function deepseekTranslateModel(): string {
  const specific = (process.env.DEEPSEEK_TRANSLATE_MODEL || '').trim();
  if (specific) return specific;
  const shared = (process.env.NEXUS_TRANSLATE_MODEL || '').trim();
  if (/^deepseek/i.test(shared)) return shared;
  return DEFAULT_DEEPSEEK_TRANSLATE_MODEL;
}

export type TranslateLang = 'en' | 'zh';

type CacheKey = string;
const cache = new Map<CacheKey, string>();

let geminiFailStreak = 0;
let geminiSkipped = false;
let deepseekFailStreak = 0;
let deepseekSkipped = false;
let channelReady: boolean | null = null;

/** Test helper — clears in-memory translation readiness / LLM circuit state. */
export function resetTranslationRuntimeState(): void {
  cache.clear();
  geminiFailStreak = 0;
  geminiSkipped = false;
  deepseekFailStreak = 0;
  deepseekSkipped = false;
  channelReady = null;
}

function cacheKey(text: string, from: TranslateLang, to: TranslateLang): CacheKey {
  return `${from}|${to}|${text}`;
}

function looksLikeTargetLang(text: string, to: TranslateLang): boolean {
  const zh = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  if (to === 'zh') {
    // Short titles often keep Latin product names (DeepMind, Gemini, ASIMOV…).
    if (text.length < 120) return zh >= 2;
    return zh >= Math.max(3, en * 0.35);
  }
  return en >= Math.max(8, zh * 0.6);
}

function chunkText(text: string, max = FALLBACK_CHUNK_CHARS): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= max) return [trimmed];
  const parts: string[] = [];
  let buf = '';
  for (const para of trimmed.split(/\n+/)) {
    if (!para.trim()) continue;
    if ((buf + '\n' + para).length > max && buf) {
      parts.push(buf);
      buf = para;
    } else {
      buf = buf ? `${buf}\n${para}` : para;
    }
  }
  if (buf) parts.push(buf);
  // Hard-split any oversized remnant (single long paragraph).
  const hard: string[] = [];
  for (const part of parts) {
    if (part.length <= max) {
      hard.push(part);
      continue;
    }
    for (let i = 0; i < part.length; i += max) {
      hard.push(part.slice(i, i + max));
    }
  }
  return hard;
}

function extractGeminiText(data: unknown): string | null {
  const candidates = (data as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  }).candidates;
  const parts = candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text as string)
    .join('')
    .trim();
  return text || null;
}

function noteGeminiFailure(): void {
  geminiFailStreak += 1;
  if (geminiFailStreak >= LLM_FAIL_SKIP_AFTER) {
    geminiSkipped = true;
  }
}

function noteGeminiSuccess(): void {
  geminiFailStreak = 0;
  geminiSkipped = false;
}

function shouldTryGemini(): boolean {
  return Boolean(geminiApiKey()) && !geminiSkipped;
}

function noteDeepseekFailure(): void {
  deepseekFailStreak += 1;
  if (deepseekFailStreak >= LLM_FAIL_SKIP_AFTER) {
    deepseekSkipped = true;
  }
}

function noteDeepseekSuccess(): void {
  deepseekFailStreak = 0;
  deepseekSkipped = false;
}

function shouldTryDeepseek(): boolean {
  return Boolean(deepseekApiKey()) && !deepseekSkipped;
}

function shouldTryLlm(): boolean {
  return shouldTryDeepseek() || shouldTryGemini();
}

function translationSystemPrompt(from: TranslateLang, to: TranslateLang): string {
  const toLabel = to === 'zh' ? 'Simplified Chinese (大陆简体)' : 'English';
  const fromLabel = from === 'zh' ? 'Simplified Chinese' : 'English';
  return (
    `Translate the following ${fromLabel} tech/long-form news digest into ${toLabel}. ` +
    'Write natural journalistic prose, not a word-for-word calque. ' +
    'Keep markdown links, code spans, and established proper nouns. Return only the translation.'
  );
}

async function viaDeepseek(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  const key = deepseekApiKey();
  if (!key || deepseekSkipped) return null;
  const model = deepseekTranslateModel();
  const base = deepseekApiBase();
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      stream: false,
      messages: [
        { role: 'system', content: translationSystemPrompt(from, to) },
        { role: 'user', content: text },
      ],
    }),
  });
  if (!res.ok) {
    noteDeepseekFailure();
    return null;
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const out = data.choices?.[0]?.message?.content?.trim() || null;
  if (out) noteDeepseekSuccess();
  else noteDeepseekFailure();
  return out;
}

async function viaGemini(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  const key = geminiApiKey();
  if (!key || geminiSkipped) return null;
  const model = geminiTranslateModel();
  // Do not log this URL — it includes the provider key as a query param.
  const url = `${geminiApiBase()}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': key,
  };
  const gatewayToken = geminiGatewayToken();
  if (gatewayToken) headers['cf-aig-authorization'] = `Bearer ${gatewayToken}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: translationSystemPrompt(from, to) }],
      },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        thinkingConfig: { thinkingLevel: 'low' },
      },
    }),
  });
  if (!res.ok) {
    noteGeminiFailure();
    return null;
  }
  const data: unknown = await res.json();
  const out = extractGeminiText(data);
  if (out) noteGeminiSuccess();
  else noteGeminiFailure();
  return out;
}

async function viaLibreTranslate(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  const base = (process.env.NEXUS_TRANSLATE_URL || '').replace(/\/$/, '');
  if (!base) return null;
  const source = from === 'zh' ? 'zh' : 'en';
  const target = to === 'zh' ? 'zh' : 'en';
  const res = await fetch(`${base}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      q: text,
      source,
      target,
      format: 'text',
      api_key: process.env.NEXUS_TRANSLATE_API_KEY || undefined,
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { translatedText?: string };
  return data.translatedText?.trim() || null;
}

async function viaOpenAI(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.NEXUS_TRANSLATE_MODEL || 'gpt-4o-mini';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: translationSystemPrompt(from, to) },
        { role: 'user', content: text },
      ],
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content?.trim() || null;
}

/** MyMemory raises anonymous daily caps when a contact email (`de=`) is supplied. */
function myMemoryContactEmail(): string {
  const explicit = (process.env.NEXUS_TRANSLATE_EMAIL || '').trim();
  if (explicit.includes('@')) return explicit;
  const from = (process.env.SMTP_FROM || '').trim();
  const angle = from.match(/<\s*([^>]+@[^>]+)\s*>/);
  if (angle?.[1]) return angle[1].trim();
  if (from.includes('@') && !/\s/.test(from)) return from;
  return '';
}

async function viaMyMemory(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  if (text.length > 500) return null;
  const langpair = `${from === 'zh' ? 'zh-CN' : 'en'}|${to === 'zh' ? 'zh-CN' : 'en'}`;
  const email = myMemoryContactEmail();
  let url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(langpair)}`;
  if (email) url += `&de=${encodeURIComponent(email)}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SiliconNexusWireBot/1.0 (+https://silinex.xyz)' },
    });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as {
      responseData?: { translatedText?: string };
      responseStatus?: number | string;
    };
    const status = Number(data.responseStatus);
    if (status && status !== 200) return null;
    const out = data.responseData?.translatedText?.trim();
    if (!out || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(out)) return null;
    return out;
  }
  return null;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function viaBingTranslate(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  // Bing/cn.bing.com is reachable from CN hosts where Google is not. Disable with NEXUS_TRANSLATE_BING=0.
  if (process.env.NEXUS_TRANSLATE_BING === '0') return null;
  try {
    const mod = await import('bing-translate-api');
    const translate = mod.translate;
    if (!translate) return null;
    const res = await withTimeout(
      translate(text, null, to === 'zh' ? 'zh-Hans' : 'en', false),
      FALLBACK_TIMEOUT_MS
    );
    if (!res) return null;
    const out = (res as { translation?: string }).translation?.trim();
    return out || null;
  } catch {
    return null;
  }
}

async function viaGoogleTranslateX(text: string, from: TranslateLang, to: TranslateLang): Promise<string | null> {
  // Disabled unless explicitly enabled — Google endpoints often hang on this host.
  if (process.env.NEXUS_TRANSLATE_GOOGLE !== '1') return null;
  try {
    const mod = await import('google-translate-api-x');
    const translate = mod.default || (mod as { translate?: typeof mod.default }).translate;
    if (!translate) return null;
    const res = await withTimeout(
      translate(text, {
        from: from === 'zh' ? 'zh-CN' : 'en',
        to: to === 'zh' ? 'zh-CN' : 'en',
      }),
      4000
    );
    if (!res) return null;
    const out = (res as { text?: string }).text?.trim();
    return out || null;
  } catch {
    return null;
  }
}

type Provider = (text: string, from: TranslateLang, to: TranslateLang) => Promise<string | null>;

function isLlmProvider(provider: Provider): boolean {
  return provider === viaDeepseek || provider === viaGemini;
}

async function tryProviders(
  text: string,
  from: TranslateLang,
  to: TranslateLang,
  providers: Provider[]
): Promise<string | null> {
  for (const provider of providers) {
    try {
      const timeoutMs = isLlmProvider(provider) ? LLM_TIMEOUT_MS : FALLBACK_TIMEOUT_MS;
      const out = await withTimeout(provider(text, from, to), timeoutMs);
      if (provider === viaDeepseek && !out) noteDeepseekFailure();
      if (provider === viaGemini && !out) noteGeminiFailure();
      if (out && looksLikeTargetLang(out, to)) {
        return out;
      }
    } catch {
      if (provider === viaDeepseek) noteDeepseekFailure();
      if (provider === viaGemini) noteGeminiFailure();
    }
  }
  return null;
}

function llmProviders(): Provider[] {
  const list: Provider[] = [];
  if (shouldTryDeepseek()) list.push(viaDeepseek);
  if (shouldTryGemini()) list.push(viaGemini);
  return list;
}

function fallbackProviders(): Provider[] {
  return [viaLibreTranslate, viaOpenAI, viaBingTranslate, viaMyMemory, viaGoogleTranslateX];
}

async function translateChunk(text: string, from: TranslateLang, to: TranslateLang): Promise<string> {
  const key = cacheKey(text, from, to);
  const hit = cache.get(key);
  if (hit) return hit;

  const providers: Provider[] = [...llmProviders(), ...fallbackProviders()];
  const viaPrimary = await tryProviders(text, from, to, providers);
  if (viaPrimary) {
    cache.set(key, viaPrimary);
    return viaPrimary;
  }

  // Do not cache failures — providers may recover (quota / network).
  return text;
}

async function tryLlmLargeChunks(
  text: string,
  from: TranslateLang,
  to: TranslateLang
): Promise<string | null> {
  const providers = llmProviders();
  if (!providers.length) return null;

  const largeChunks = chunkText(text, LLM_CHUNK_CHARS);
  if (!largeChunks.length) return null;

  const largeOut: string[] = [];
  for (const chunk of largeChunks) {
    const translated = await tryProviders(chunk, from, to, providers);
    if (!translated || translationLooksFailed(chunk, translated, to)) {
      return null;
    }
    largeOut.push(translated);
    await new Promise((r) => setTimeout(r, 80));
  }
  return largeOut.join('\n\n');
}

export async function translateText(
  text: string,
  from: TranslateLang,
  to: TranslateLang
): Promise<string> {
  if (!text.trim() || from === to) return text;

  const cached = cache.get(cacheKey(text, from, to));
  if (cached) return cached;

  // Large LLM-sized pieces first when DeepSeek / Gemini is still in play.
  if (shouldTryLlm()) {
    const joined = await tryLlmLargeChunks(text, from, to);
    if (joined) {
      cache.set(cacheKey(text, from, to), joined);
      return joined;
    }
  }

  // Free / alternate providers: MyMemory-safe chunk size.
  const chunks = chunkText(text, FALLBACK_CHUNK_CHARS);
  const out: string[] = [];
  for (const chunk of chunks) {
    out.push(await translateChunk(chunk, from, to));
    // MyMemory anonymous/email free tiers throttle quickly under ingest load.
    await new Promise((r) => setTimeout(r, 280));
  }
  return out.join('\n\n');
}

/**
 * Probe a real en→zh sample. Configured API keys alone are not enough —
 * Cloudflare gateway 403s / unreachable Google would otherwise leave English stubs.
 */
export async function translationChannelReady(): Promise<boolean> {
  if (channelReady != null) return channelReady;
  const sample = 'Silicon News Wire published a short technology brief.';
  const out = await translateText(sample, 'en', 'zh');
  channelReady = !translationLooksFailed(sample, out, 'zh');
  return channelReady;
}

function splitBatchedTranslation(translated: string, expected: number): string[] | null {
  const parts = translated.split(/\n*\s*§§§NEXUS§§§\s*\n*/);
  if (parts.length !== expected) return null;
  if (parts.some((p) => !p.trim())) return null;
  return parts.map((p) => p.trim());
}

export async function translateLines(
  lines: string[],
  from: TranslateLang,
  to: TranslateLang
): Promise<string[]> {
  if (!(await translationChannelReady())) {
    return lines.slice();
  }
  if (!lines.length) return [];
  if (from === to) return lines.slice();

  // Batch non-empty lines into one LLM call when possible (one system prompt, less spend).
  if (shouldTryLlm() && lines.length > 1) {
    const indexed = lines.map((line, i) => ({ i, line: line.trim() }));
    const nonempty = indexed.filter((x) => x.line);
    if (nonempty.length > 1) {
      const batch = nonempty.map((x) => x.line).join(LINE_BATCH_SEP);
      const translated = await tryLlmLargeChunks(batch, from, to);
      if (translated) {
        const parts = splitBatchedTranslation(translated, nonempty.length);
        if (parts) {
          const out = lines.slice();
          nonempty.forEach((item, j) => {
            out[item.i] = parts[j];
            cache.set(cacheKey(item.line, from, to), parts[j]);
          });
          return out;
        }
      }
    }
  }

  const out: string[] = [];
  for (const line of lines) {
    out.push(await translateText(line, from, to));
  }
  return out;
}

/** True when translated text still looks like the source language. */
export function translationLooksFailed(
  source: string,
  translated: string,
  to: TranslateLang
): boolean {
  if (!translated.trim()) return true;
  if (source.trim() === translated.trim()) return true;
  return !looksLikeTargetLang(translated, to);
}
