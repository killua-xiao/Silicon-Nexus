/**
 * Dynamic terminal-style Open Graph cards for Wire dispatches (SVG).
 * Swiss-grid carbon paper + silicon telemetry bar — no native image deps.
 */
import { tierBadgeLabel } from './wireCluster.ts';
import type { WireArticle } from './wireTypes.ts';

function escXml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapTitle(title: string, maxChars = 42, maxLines = 3): string[] {
  const words = (title || 'Untitled dispatch').trim().split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars && cur) {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) break;
    } else {
      cur = next;
    }
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, maxChars - 1)}…`;
  } else if (lines[lines.length - 1] && lines[lines.length - 1].length > maxChars) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, maxChars - 1)}…`;
  }
  return lines.slice(0, maxLines);
}

export function wireOgImageUrl(appUrl: string, slug: string): string {
  return `${appUrl.replace(/\/$/, '')}/api/og?slug=${encodeURIComponent(slug)}`;
}

/** 1200×630 SVG card matching Wire terminal aesthetics. */
export function renderWireOgSvg(article: WireArticle): string {
  const human = article.observations?.human || 0;
  const bot = article.observations?.bot || 0;
  const total = human + bot;
  const carbonPct = total === 0 ? 50 : Math.round((human / total) * 100);
  const siliconPct = total === 0 ? 50 : 100 - carbonPct;
  const carbonW = Math.round((carbonPct / 100) * 720);
  const siliconW = 720 - carbonW;

  const tier = article.sourceTier;
  const tierLabel = tierBadgeLabel(tier) || (tier ? `${tier}` : null);
  const category = (article.category || 'wire').toUpperCase();
  const source = (article.sourceName || 'Silicon Nexus').slice(0, 40);
  const titleLines = wrapTitle(article.headline || 'Silicon News Wire', 40, 3);

  const titleTspans = titleLines
    .map((line, i) => {
      const y = 210 + i * 58;
      return `<tspan x="72" y="${y}">${escXml(line)}</tspan>`;
    })
    .join('');

  const badge = tierLabel
    ? `<rect x="72" y="118" width="${Math.max(110, tierLabel.length * 11 + 24)}" height="28" fill="none" stroke="#10B981" stroke-width="1.5"/>
       <text x="84" y="137" fill="#10B981" font-family="JetBrains Mono, ui-monospace, monospace" font-size="14" letter-spacing="1.5">[${escXml(tierLabel)}]</text>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img">
  <title>${escXml(article.headline || 'Silicon Nexus')}</title>
  <defs>
    <pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M48 0H0V48" fill="none" stroke="#DCE0E6" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="1200" height="630" fill="#F4F6F8"/>
  <rect width="1200" height="630" fill="url(#grid)" opacity="0.55"/>
  <rect x="0" y="0" width="1200" height="48" fill="#0B0D10"/>
  <circle cx="28" cy="24" r="5" fill="#10B981"/>
  <text x="44" y="30" fill="#E2E8F0" font-family="JetBrains Mono, ui-monospace, monospace" font-size="14" letter-spacing="2">SILICON NEXUS WIRE · LIVE SIGNAL</text>
  <text x="1128" y="30" text-anchor="end" fill="#94A3B8" font-family="JetBrains Mono, ui-monospace, monospace" font-size="12" letter-spacing="1.5">OG / DISPATCH</text>

  <rect x="48" y="80" width="1104" height="470" fill="#FFFFFF" stroke="#DCE0E6" stroke-width="1"/>
  <text x="72" y="120" fill="#0052FF" font-family="JetBrains Mono, ui-monospace, monospace" font-size="14" letter-spacing="2">${escXml(category)}</text>
  ${badge}

  <text fill="#0B0D10" font-family="Space Grotesk, Plus Jakarta Sans, ui-sans-serif, sans-serif" font-size="48" font-weight="700" letter-spacing="-1.2">${titleTspans}</text>

  <text x="72" y="420" fill="#5B6472" font-family="JetBrains Mono, ui-monospace, monospace" font-size="16" letter-spacing="1">SOURCE · ${escXml(source)}</text>

  <text x="72" y="470" fill="#5B6472" font-family="JetBrains Mono, ui-monospace, monospace" font-size="13" letter-spacing="1.5">REQUEST RATIO</text>
  <text x="72" y="498" fill="#0B0D10" font-family="JetBrains Mono, ui-monospace, monospace" font-size="18" letter-spacing="1">CARBON ${carbonPct}%</text>
  <text x="280" y="498" fill="#0052FF" font-family="JetBrains Mono, ui-monospace, monospace" font-size="18" letter-spacing="1">SILICON ${siliconPct}%</text>
  <rect x="72" y="516" width="720" height="10" fill="#DCE0E6"/>
  <rect x="72" y="516" width="${carbonW}" height="10" fill="#5B6472"/>
  <rect x="${72 + carbonW}" y="516" width="${siliconW}" height="10" fill="#0052FF"/>

  <text x="1128" y="530" text-anchor="end" fill="#5B6472" font-family="JetBrains Mono, ui-monospace, monospace" font-size="12" letter-spacing="1">silinex.xyz</text>
</svg>`;
}
