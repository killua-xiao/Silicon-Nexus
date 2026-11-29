import { Link } from 'react-router-dom';
import { WirePublicShell } from '../components/WirePublicShell';
import { SignalTokenBill } from '../components/SignalTokenBill';
import { SignalAccessPanel } from '../components/SignalAccessPanel';
import { McpConfigPanel } from '../components/McpConfigPanel';
import { useT } from '../i18n/I18nProvider';

export function ConnectPage() {
  const t = useT();

  return (
    <WirePublicShell>
      <p className="nx-kicker mb-2">{t.connect.eyebrow}</p>
      <h1 className="max-w-3xl font-display text-[1.75rem] font-semibold tracking-tight text-ink sm:text-[2rem]">
        {t.connect.pageTitle}
      </h1>
      <p className="mt-3 max-w-2xl text-ink-muted leading-relaxed">{t.connect.pageIntro}</p>

      <div className="mt-6 flex flex-wrap gap-2 font-mono text-[11px] uppercase tracking-wider">
        <a
          href="/mcp/signal"
          className="border border-wire-blue/40 bg-wire-blue/5 px-2.5 py-1.5 text-wire-blue"
        >
          /mcp/signal
        </a>
        <a
          href="/.well-known/mcp/signal/server-card.json"
          className="border border-grid-line px-2.5 py-1.5 text-ink-muted hover:border-wire-blue hover:text-wire-blue"
          target="_blank"
          rel="noreferrer"
        >
          server-card.json
        </a>
        <a
          href="/api/agent/telemetry"
          className="border border-grid-line px-2.5 py-1.5 text-ink-muted hover:border-wire-blue hover:text-wire-blue"
          target="_blank"
          rel="noreferrer"
        >
          AGENT NEGOTIATION LOG
        </a>
      </div>

      <SignalTokenBill />
      <SignalAccessPanel />

      <section className="mt-10 border border-grid-line bg-carbon-card p-4 sm:p-5">
        <h2 className="font-mono text-xs uppercase tracking-wider text-copper">
          {t.connect.hubMcpTitle}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-muted">{t.connect.hubMcpBody}</p>
        <div className="mt-4">
          <McpConfigPanel />
        </div>
      </section>

      <div className="mt-8 flex flex-wrap gap-3 text-sm">
        <Link to="/console/agents" className="nx-btn nx-btn-primary">
          {t.connect.openAgents}
        </Link>
        <a
          href="/.well-known/mcp/signal/server-card.json"
          target="_blank"
          rel="noreferrer"
          className="nx-btn nx-btn-ghost"
        >
          {t.connect.viewSignalCard}
        </a>
        <a
          href="/.well-known/mcp/server-card.json"
          target="_blank"
          rel="noreferrer"
          className="nx-btn nx-btn-ghost"
        >
          {t.connect.viewMcpCard}
        </a>
      </div>

      <p className="mt-8 text-xs text-ink-muted">
        {t.connect.fullDocs}{' '}
        <a href="/docs" className="text-wire-blue/80 hover:underline">
          /docs
        </a>
        {' · '}
        <a href="/connect.md" className="font-mono text-wire-blue/80 hover:underline">
          /connect.md
        </a>
      </p>
    </WirePublicShell>
  );
}
