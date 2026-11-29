/**
 * Ingestion sanitizer — strip sponsor blurbs / email footers before brief generation,
 * and repair casing artifacts like `lVMH's`.
 */

/** Sponsor intros, newsletter footers, and soft-CTA crumbs that are not news. */
export const JUNK_SUMMARY_RE =
  /\bbrought\s+to\s+you\s+by\b|\boriginally\s+appeared\s+in\b|\bsign\s+up\s+for\b|\bread\s+more\s+at\b|\bsubscribe\s+to\s+(?:our|the)\b|\bthis\s+(?:email|newsletter)\s+was\s+sent\b|\bunsubscribe\b|\bview\s+in\s+browser\b|\badvertisement\b|\bsponsored\s+content\b|\bpartner\s+content\b|\bclick\s+here\s+to\s+read\b|\bcontinue\s+reading\s+at\b|\bfor\s+more\s+stories?\b|\bdon'?t\s+miss\b|\bshare\s+this\s+(?:article|story)\b|\bfollow\s+us\s+on\b|\bdownload\s+our\s+app\b|\bin\s+related\s+context\b|扫码关注|点击阅读原文|更多精彩内容|欢迎订阅|广告投放|商务合作/i;

/** Standalone page-chrome tokens that glue onto English leads (e.g. ShareSafeguards → Safeguards). */
export const UI_CHROME_TOKEN_RE =
  /^(?:Share|Tweet|Follow|Subscribe|Related|Advertisement|Sponsored|Comment|Comments|Reply|Save|Bookmark|Copy\s+link|In\s+related\s+context)\b[\s:,\-–—]*/i;

const MIN_SUBSTANTIVE_WORDS = 30;

export function normalizeSpace(s: string): string {
  return (s || '').replace(/\s+/g, ' ').trim();
}

/** Count words for EN; for ZH approximate by CJK chars / 2 + latin tokens. */
export function substantiveWordCount(text: string): number {
  const t = normalizeSpace(text);
  if (!t) return 0;
  const zh = (t.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (t.match(/[A-Za-z0-9]+(?:['’][A-Za-z]+)?/g) || []).length;
  if (zh >= latin) return Math.max(latin, Math.round(zh / 2));
  return latin;
}

export function looksLikeJunkSummary(text: string): boolean {
  const t = normalizeSpace(text);
  if (!t) return true;
  if (JUNK_SUMMARY_RE.test(t)) return true;
  // Mostly CTA / short footer crumbs
  if (t.length < 40 && /sign\s*up|subscribe|read\s+more|点击|订阅/i.test(t)) return true;
  return false;
}

/** True when RSS blurb must not be trusted as brief seed — force page extract + LLM. */
export function needsBodyExtract(rssSummary: string): boolean {
  if (looksLikeJunkSummary(rssSummary)) return true;
  return substantiveWordCount(rssSummary) < MIN_SUBSTANTIVE_WORDS;
}

/**
 * Strip junk sentences from an RSS blurb. Returns empty string when nothing usable remains.
 */
export function sanitizeRssSummary(raw: string): string {
  const text = normalizeSpace(raw);
  if (!text) return '';
  if (looksLikeJunkSummary(text) && substantiveWordCount(text) < MIN_SUBSTANTIVE_WORDS) {
    return '';
  }
  const parts = text
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((p) => normalizeSpace(p))
    .filter(Boolean)
    .filter((p) => !JUNK_SUMMARY_RE.test(p));
  const cleaned = parts.join(' ').trim();
  if (!cleaned || looksLikeJunkSummary(cleaned)) return '';
  return cleaned.slice(0, 2400);
}

/**
 * Repair broken acronym casing: `lVMH's` → `LVMH's`, `nVIDIA` → `NVIDIA`.
 */
export function repairBrokenAcronymCase(text: string): string {
  if (!text) return text;
  return text.replace(/\b([a-z])([A-Z]{2,})(['’]s)?\b/g, (_m, first: string, rest: string, poss = '') => {
    return `${(first + rest).toUpperCase()}${poss || ''}`;
  });
}

/**
 * Strip leading UI chrome glued onto prose by HTML extract (Share / Tweet / …).
 * Also peels glued CamelCase chrome: `ShareSafeguards` → `Safeguards`.
 */
export function stripLeadingUiChrome(text: string): string {
  let s = normalizeSpace(text);
  if (!s) return s;
  for (let i = 0; i < 3; i++) {
    const next = s
      .replace(UI_CHROME_TOKEN_RE, '')
      .replace(/^(?:Share|Tweet|Follow|Subscribe|Related)(?=[A-Z])/g, '')
      .replace(/^In\s+related\s+context[,:]?\s*/i, '');
    const normalized = normalizeSpace(next);
    if (normalized === s) break;
    s = normalized;
  }
  return s;
}

/**
 * Lowercase only a normal sentence-leading capital — never crush acronyms / brand stems.
 * Fixes heuristic scaffolds that produced `lVMH's …` from `LVMH's …`.
 * Always strips UI chrome first so `ShareSafeguards` cannot become `afeguards`.
 */
export function lowercaseSentenceLead(text: string): string {
  const s = repairBrokenAcronymCase(stripLeadingUiChrome(text));
  if (!s) return s;
  // Acronym or ALL-CAPS token (optional possessive)
  if (/^[A-Z]{2,}(?:['’]s)?\b/.test(s)) return s;
  // Mixed brand starting with capital then internal capital (e.g. DeepMind) — keep
  if (/^[A-Z][A-Za-z]*[A-Z]/.test(s)) return s;
  // Single leading capital word → sentence-case join (preserve full token length)
  if (/^[A-Z][a-z]/.test(s)) return s.charAt(0).toLowerCase() + s.slice(1);
  return s;
}

/** Join a clause after an editorial prefix without dropping the lead letter. */
export function joinEditorialClause(prefix: string, body: string): string {
  const lead = stripLeadingUiChrome(body);
  if (!lead) return '';
  const softened = lowercaseSentenceLead(lead);
  const origTok = lead.match(/^[A-Za-z\u4e00-\u9fff]+/)?.[0] || '';
  const softTok = softened.match(/^[A-Za-z\u4e00-\u9fff]+/)?.[0] || '';
  // Guard against accidental truncation (e.g. Safeguards → afeguards)
  const safe =
    origTok && softTok && softTok.toLowerCase() !== origTok.toLowerCase() && softTok.length < origTok.length
      ? lead
      : softened;
  return `${prefix}${safe}`;
}

/** Copyright / attribution crumbs that must never appear inside TL;DR bullets. */
export const TLDR_DISCLAIMER_RE =
  /not a verbatim|full-text reprint|全文转载|完整(?:措辞|细节|表述)|origin page|原文(?:页面|为准)|Source desk:|信息来源：|agent_citable|本电讯由|This Silicon News Wire|Original brief|原创简讯|阅读原文|Read the original/i;

export function isDisclaimerFact(text: string): boolean {
  return TLDR_DISCLAIMER_RE.test(text || '');
}

export function filterDisclaimerFacts(facts: string[]): string[] {
  return facts.map((f) => normalizeSpace(f)).filter((f) => f && !isDisclaimerFact(f));
}
