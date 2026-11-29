import { useEffect, useState } from 'react';
import { useT } from '../i18n/I18nProvider';

/** Rough bilingual heuristic mirrored from server estimateTokens. */
function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const rest = Math.max(0, text.length - cjk);
  return Math.max(1, Math.ceil(cjk / 1.5 + rest / 4));
}

const SCRAPE_BASELINE = 18_000;

type LiveTokens = {
  l0: number | null;
  l1: number | null;
  loading: boolean;
};

export function SignalTokenBill() {
  const t = useT();
  const [live, setLive] = useState<LiveTokens>({ l0: null, l1: null, loading: true });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [l0Res, a2aRes] = await Promise.all([
          fetch('/api/lod/l0'),
          fetch('/api/a2a/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              intent: 'AI chips robotics agents',
              max_tokens: 450,
              hours: 72,
            }),
          }),
        ]);
        const l0 = (await l0Res.json()) as { status_summary?: string };
        const a2a = (await a2aRes.json()) as { tokens_used?: number; results?: unknown[] };
        if (cancelled) return;
        const l1Tok =
          typeof a2a.tokens_used === 'number' && Number.isFinite(a2a.tokens_used)
            ? Math.round(a2a.tokens_used)
            : estimateTokens(JSON.stringify(a2a.results || []));
        setLive({
          l0: estimateTokens(String(l0.status_summary || '')),
          l1: l1Tok,
          loading: false,
        });
      } catch {
        if (!cancelled) setLive({ l0: 30, l1: 450, loading: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const l0 = live.l0 ?? 30;
  const l1 = live.l1 ?? 450;
  const silinex = l0 + l1;
  const savedPct = Math.max(0, Math.round((1 - silinex / SCRAPE_BASELINE) * 1000) / 10);
  const silinexBar = Math.max(2, Math.round((silinex / SCRAPE_BASELINE) * 100));

  return (
    <section className="mt-10 border border-grid-line bg-carbon-card" aria-labelledby="token-bill-title">
      <div className="border-b border-grid-line bg-ink px-4 py-3 sm:px-5">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ok">
          {t.connect.tokenBillKicker}
        </p>
        <h2
          id="token-bill-title"
          className="mt-1 font-display text-lg font-semibold tracking-tight text-foundry-100"
        >
          {t.connect.tokenBillTitle}
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-foundry-400">{t.connect.tokenBillIntro}</p>
      </div>

      <div className="grid gap-0 md:grid-cols-2">
        <div className="border-b border-grid-line p-4 sm:p-5 md:border-b-0 md:border-r">
          <p className="font-mono text-[10px] uppercase tracking-wider text-copper">
            {t.connect.tokenBillScrapeLabel}
          </p>
          <p className="mt-2 font-mono text-2xl tabular-nums text-ink">
            ≈{SCRAPE_BASELINE.toLocaleString()}
            <span className="ml-2 text-sm text-ink-muted">tokens</span>
          </p>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">{t.connect.tokenBillScrapeHint}</p>
          <div className="mt-4 h-2 w-full bg-grid-line" aria-hidden="true">
            <div className="h-2 bg-copper" style={{ width: '100%' }} />
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <p className="font-mono text-[10px] uppercase tracking-wider text-wire-blue">
            {t.connect.tokenBillSilinexLabel}
          </p>
          <p className="mt-2 font-mono text-2xl tabular-nums text-ink">
            ≈{live.loading ? '…' : silinex.toLocaleString()}
            <span className="ml-2 text-sm text-ink-muted">tokens</span>
          </p>
          <ul className="mt-2 space-y-1 font-mono text-[12px] text-ink-muted">
            <li>L0 heartbeat · ≈{live.loading ? '…' : l0} tok</li>
            <li>L1 fact pack · ≈{live.loading ? '…' : l1} tok</li>
          </ul>
          <div className="mt-4 h-2 w-full bg-grid-line" aria-hidden="true">
            <div className="h-2 bg-wire-blue" style={{ width: `${silinexBar}%` }} />
          </div>
        </div>
      </div>

      <div className="border-t border-grid-line bg-carbon-paper px-4 py-3 sm:px-5">
        <p className="font-mono text-sm text-ink">
          <span className="text-ok">{t.connect.tokenBillSaved.replace('{pct}', String(savedPct))}</span>
          <span className="mt-1 block text-[11px] text-ink-muted sm:mt-0 sm:ml-3 sm:inline">
            {t.connect.tokenBillNote}
          </span>
        </p>
      </div>
    </section>
  );
}
