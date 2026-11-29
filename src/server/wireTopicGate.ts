/**
 * Topic Gate — pre-ingest denoise for broad desks (Cloudflare, domestic L3, general tech).
 * Blacklist blocks consumer noise; whitelist requires core AI/chips/robotics/platform signals.
 */

/** Consumer / retail / entertainment noise that must not enter the wire. */
export const TOPIC_GATE_BLACKLIST: RegExp[] = [
  // Phone industrial design / thickness / consumer handset cosmetics
  /\b(?:phone|smartphone|handset)\b.*\b(?:mm|thickness|thinner|ultrathin|foldable)\b/i,
  /\b(?:thickness|thinner|ultrathin)\b.*\b(?:phone|smartphone|handset|iPhone|Galaxy)\b/i,
  /手机.*(?:厚度|薄至|超薄|外观|中框|配色|壁纸)/,
  /(?:厚度|超薄|外观设计|配色).*(?:手机|iPhone|华为|小米|OPPO|vivo)/,
  // Auto sales / EV mass production volume (not robotics/VLA)
  /\b(?:vehicle|car|EV|electric vehicle)s?\b.*\b(?:sales|deliveries|shipped|units sold|volume)\b/i,
  /\b(?:sales|deliveries|ASP|inventory)\b.*\b(?:vehicle|car|EV)s?\b/i,
  /(?:汽车|新车|电车|电动车).*(?:销量|交付|量产|批发|零售)/,
  /(?:销量|交付|量产).*(?:汽车|新车|电车|电动车)/,
  /电驱.*量产|量产.*电驱/,
  // E-commerce / retail stats
  /\b(?:e-?commerce|retail sales|GMV|same[- ]store sales|Black Friday deals)\b/i,
  /电商|双十一|双12|购物节|零售额|GMV|成交额/,
  // Celebrity / entertainment gossip
  /\b(?:celebrity|gossip|box office|reality show|variety show)\b/i,
  /娱乐圈|八卦|综艺|明星绯闻|票房/,
];

/** Core on-brief signals — at least one must hit when requireTopicFilter is set. */
export const TOPIC_GATE_WHITELIST: RegExp[] = [
  // AI / LLM / agents / protocols
  /\bAI\b/,
  /\bAIs\b/,
  /\bLLM(?:s)?\b/,
  /\bGPT\b/,
  /\bAGI\b/,
  /\bMLOps\b/i,
  /\bagents?\b/i,
  /\bagentic\b/i,
  /\bMCP\b/,
  /\bA2A\b/,
  /\bmodel context protocol\b/i,
  /\bvLLM\b/i,
  /\bSGLang\b/i,
  /\bllama\.?cpp\b/i,
  /\binference\b/i,
  /\beval(?:uation|s)?\b/i,
  /\bbenchmark(?:s|ing)?\b/i,
  /大模型|人工智能|生成式|智能体|推理|评测|基准测试/,
  // Chips / semiconductors / compute / memory / photonics
  /\bsemiconductor/i,
  /\bchips?\b/i,
  /\bGPU(?:s)?\b/,
  /\bTPU(?:s)?\b/,
  /\bHBM\d?\b/i,
  /\bNPU(?:s)?\b/,
  /\bfoundry\b/i,
  /\bwafer\b/i,
  /\bphotonic|optical computing|光计算/i,
  /\b(?:DRAM|HBM|SRAM|NAND|SSD)\b/,
  /芯片|半导体|晶圆|算力|光计算|存储/,
  /\bNVIDIA\b|\bTSMC\b|\bASML\b|\bAMD\b|\bIntel\b/i,
  // Embodied / robotics / VLA
  /\brobot(?:ics|s)?\b/i,
  /\bembodied\b/i,
  /\bhumanoid\b/i,
  /\bVLA\b/,
  /\bvision[- ]language[- ]action\b/i,
  /具身|机器人|人形|自动驾驶|智能驾驶/,
  // Frontier science adjacent to the brief
  /\bquantum\b/i,
  /\bfusion\b/i,
  /量子|前沿科学/,
  // Platform / infra
  /\bCloudflare Workers\b/i,
  /\bedge (?:AI|inference|compute)\b/i,
  /\bvector (?:db|database|search)\b/i,
  /\brag\b/i,
];

export type TopicGateVerdict =
  | { ok: true; matchedWhitelist: string }
  | { ok: false; reason: 'blacklist' | 'whitelist_miss'; detail?: string };

function blobOf(title: string, summary: string): string {
  return `${title}\n${summary}`.trim();
}

function firstMatch(patterns: RegExp[], blob: string): RegExp | null {
  for (const p of patterns) {
    if (p.test(blob)) return p;
  }
  return null;
}

/**
 * Strict topic gate for desks marked requireTopicFilter.
 * Order: blacklist reject → whitelist require.
 */
export function evaluateTopicGate(title: string, summary: string): TopicGateVerdict {
  const blob = blobOf(title, summary);
  const blocked = firstMatch(TOPIC_GATE_BLACKLIST, blob);
  if (blocked) {
    return { ok: false, reason: 'blacklist', detail: blocked.source.slice(0, 80) };
  }
  const allowed = firstMatch(TOPIC_GATE_WHITELIST, blob);
  if (!allowed) {
    return { ok: false, reason: 'whitelist_miss' };
  }
  return { ok: true, matchedWhitelist: allowed.source.slice(0, 80) };
}

export function passesTopicGate(title: string, summary: string): boolean {
  return evaluateTopicGate(title, summary).ok;
}
