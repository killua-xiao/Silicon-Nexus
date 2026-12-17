import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Eye, RefreshCw, Users } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useToast } from '../components/Toast';
import { Skeleton } from '../components/EmptyState';
import { useT } from '../i18n/I18nProvider';
import { interpolate, type Messages } from '../i18n/messages';
import { cn } from '../lib/cn';

type TrafficDayPoint = {
  day: string;
  pv: number;
  uv: number;
  humanPv: number;
  humanUv: number;
};

type TrafficSummary = {
  at: string;
  days: number;
  timezone: string;
  range: { from: string; to: string };
  totals: { pv: number; uv: number; humanPv: number; humanUv: number; botPv: number };
  today: { day: string; pv: number; uv: number; humanPv: number; humanUv: number };
  yesterday: { day: string; pv: number; uv: number };
  series: TrafficDayPoint[];
  topPages: Array<{ path: string; routeGroup: string; pv: number; uv: number }>;
  referrers: Array<{ host: string; pv: number }>;
  devices: Array<{ device: string; pv: number }>;
  browsers: Array<{ browser: string; pv: number }>;
  countries: Array<{ country: string; pv: number }>;
  crawlers: Array<{ name: string; hits: number }>;
  note: string;
};

const RANGES = [7, 14, 30] as const;

function pct(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 100);
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function shortDay(day: string): string {
  return day.length >= 10 ? day.slice(5) : day;
}

function deltaText(cur: number, prev: number, suffix: string): string {
  if (prev <= 0) return '—';
  const diff = Math.round(((cur - prev) / prev) * 100);
  return `${diff >= 0 ? '+' : ''}${diff}% ${suffix}`;
}

function groupLabel(group: string, tr: Messages['traffic']): string {
  switch (group) {
    case 'wire_home':
      return tr.groupWireHome;
    case 'wire_article':
      return tr.groupWireArticle;
    case 'wire_topic':
      return tr.groupWireTopic;
    case 'wire_entity':
      return tr.groupWireEntity;
    case 'site_hub':
      return tr.groupSiteHub;
    default:
      return tr.groupHubPage;
  }
}

function hostLabel(host: string, tr: Messages['traffic']): string {
  if (host === 'direct') return tr.direct;
  if (host === 'unknown') return tr.unknown;
  return host;
}

function deviceLabel(device: string, tr: Messages['traffic']): string {
  if (device === 'desktop') return tr.deviceDesktop;
  if (device === 'mobile') return tr.deviceMobile;
  if (device === 'tablet') return tr.deviceTablet;
  return tr.unknown;
}

function crawlerLabel(name: string, tr: Messages['traffic']): string {
  if (name === 'other-bot') return tr.otherBot;
  if (name === 'unknown') return tr.unknown;
  return name;
}

function browserLabel(browser: string, tr: Messages['traffic']): string {
  if (browser === 'other') return tr.other;
  if (browser === 'unknown') return tr.unknown;
  return browser.charAt(0).toUpperCase() + browser.slice(1);
}

function TrendChart({
  series,
  pvLabel,
  uvLabel,
}: {
  series: TrafficDayPoint[];
  pvLabel: string;
  uvLabel: string;
}) {
  const W = 640;
  const H = 180;
  const padL = 36;
  const padR = 8;
  const padT = 12;
  const padB = 22;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const max = Math.max(1, ...series.map((d) => Math.max(d.pv, d.uv)));
  const n = Math.max(1, series.length);
  const step = innerW / n;
  const barW = Math.max(2, Math.min(18, step * 0.55));
  const cx = (i: number) => padL + step * i + step / 2;
  const cy = (v: number) => padT + innerH - (v / max) * innerH;
  const linePts = series.map((d, i) => `${cx(i).toFixed(1)},${cy(d.uv).toFixed(1)}`).join(' ');
  const ticks = [0, Math.round(max / 2), max];
  const first = series[0];
  const last = series[series.length - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-48 w-full" role="img" aria-label={pvLabel}>
      {ticks.map((tv) => (
        <g key={tv}>
          <line
            x1={padL}
            x2={W - padR}
            y1={cy(tv)}
            y2={cy(tv)}
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1"
          />
          <text
            x={padL - 6}
            y={cy(tv) + 3}
            textAnchor="end"
            fill="var(--color-foundry-500)"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fontSize="9"
          >
            {tv}
          </text>
        </g>
      ))}
      {series.map((d, i) => {
        const top = cy(d.pv);
        const height = Math.max(0, padT + innerH - top);
        return (
          <rect
            key={d.day}
            x={cx(i) - barW / 2}
            y={top}
            width={barW}
            height={height}
            rx="1"
            fill="var(--color-accent)"
            opacity="0.38"
          >
            <title>{`${d.day} · ${pvLabel} ${d.pv} · ${uvLabel} ${d.uv}`}</title>
          </rect>
        );
      })}
      {series.length > 0 ? (
        <polyline
          points={linePts}
          fill="none"
          stroke="var(--color-accent-hover)"
          strokeWidth="1.6"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ) : null}
      {first && last ? (
        <>
          <text
            x={padL}
            y={H - 6}
            fill="var(--color-foundry-500)"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fontSize="9"
          >
            {shortDay(first.day)}
          </text>
          <text
            x={W - padR}
            y={H - 6}
            textAnchor="end"
            fill="var(--color-foundry-500)"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fontSize="9"
          >
            {shortDay(last.day)}
          </text>
        </>
      ) : null}
    </svg>
  );
}

function BarList({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: Array<{ label: string; value: number }>;
  empty: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="nx-panel p-4">
      <h2 className="nx-kicker mb-3">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-foundry-500">{empty}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.label}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="truncate font-mono text-foundry-200">{r.label}</span>
                <span className="font-mono text-foundry-400">{r.value}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/5">
                <div
                  className="h-full rounded-full bg-accent/70"
                  style={{ width: `${Math.max(2, Math.round((r.value / max) * 100))}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ConsoleTrafficPage() {
  const t = useT();
  const { push } = useToast();
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<TrafficSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setForbidden(false);
    try {
      const res = await apiFetch(`/api/admin/traffic?days=${days}`);
      const body = (await res.json().catch(() => ({}))) as TrafficSummary & {
        error?: string;
        message?: string;
      };
      if (res.status === 403) {
        setForbidden(true);
        setData(null);
        return;
      }
      if (!res.ok) {
        throw new Error(body.error || body.message || `Request failed (${res.status})`);
      }
      setData(body);
    } catch (e: any) {
      push(String(e?.message || t.common.cannotReach), 'error');
    } finally {
      setLoading(false);
    }
  }, [days, push, t.common.cannotReach]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const tr = t.traffic;

  if (forbidden) {
    return (
      <div className="nx-panel p-8">
        <h1 className="text-xl font-semibold text-foundry-100">{tr.title}</h1>
        <p className="mt-3 text-sm text-foundry-400">{tr.forbidden}</p>
        <Link to="/console/account" className="nx-btn nx-btn-ghost mt-6 inline-flex">
          {t.nav.account}
        </Link>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="nx-panel p-8">
        <h1 className="text-xl font-semibold text-foundry-100">{tr.title}</h1>
        <p className="mt-3 text-sm text-foundry-400">{tr.empty}</p>
      </div>
    );
  }

  const humanPct = pct(data.totals.humanPv, data.totals.pv);
  const cards = [
    {
      label: tr.statTodayPv,
      value: String(data.today.pv),
      hint: deltaText(data.today.pv, data.yesterday.pv, tr.vsYesterday),
      icon: Eye,
    },
    {
      label: tr.statTodayUv,
      value: String(data.today.uv),
      hint: deltaText(data.today.uv, data.yesterday.uv, tr.vsYesterday),
      icon: Users,
    },
    {
      label: interpolate(tr.statRangePv, { n: String(data.days) }),
      value: String(data.totals.pv),
      hint: `${data.range.from} → ${data.range.to}`,
      icon: Activity,
    },
    {
      label: interpolate(tr.statRangeUv, { n: String(data.days) }),
      value: String(data.totals.uv),
      hint: `${data.range.from} → ${data.range.to}`,
      icon: Users,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="nx-kicker mb-1">{tr.eyebrow}</p>
          <h1 className="text-2xl font-semibold tracking-tight text-foundry-100">{tr.title}</h1>
          <p className="mt-2 max-w-2xl text-sm text-foundry-400">{tr.intro}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded border border-white/10 p-0.5">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setDays(r)}
                className={cn(
                  'rounded px-2.5 py-1 font-mono text-xs transition',
                  days === r
                    ? 'bg-accent/10 text-accent'
                    : 'text-foundry-400 hover:text-foundry-100'
                )}
              >
                {r === 7 ? tr.range7 : r === 14 ? tr.range14 : tr.range30}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="nx-btn nx-btn-ghost inline-flex items-center gap-2"
            disabled={loading}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            {tr.refresh}
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className="nx-card p-4">
              <p className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-foundry-500">
                <Icon className="h-3.5 w-3.5" />
                {card.label}
              </p>
              <p className="mt-2 font-mono text-2xl text-foundry-100">{card.value}</p>
              <p className="mt-1 truncate font-mono text-[11px] text-foundry-500">{card.hint}</p>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-foundry-500">
        {interpolate(tr.splitLine, {
          human: String(data.totals.humanPv),
          pct: String(humanPct),
          bot: String(data.totals.botPv),
        })}
      </p>

      <section className="nx-panel p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="nx-kicker">{tr.trendTitle}</h2>
          <div className="flex items-center gap-3 font-mono text-[11px] text-foundry-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-accent/40" />
              {tr.trendPv}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 bg-accent" />
              {tr.trendUv}
            </span>
          </div>
        </div>
        <TrendChart series={data.series} pvLabel={tr.trendPv} uvLabel={tr.trendUv} />
      </section>

      <section className="nx-panel overflow-hidden">
        <div className="border-b border-white/5 px-4 py-3">
          <h2 className="nx-kicker">{tr.topPages}</h2>
        </div>
        {data.topPages.length === 0 ? (
          <p className="px-4 py-6 text-sm text-foundry-500">{tr.empty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b border-white/5 font-mono text-[11px] uppercase tracking-wider text-foundry-500">
                <tr>
                  <th className="px-4 py-2 font-medium">{tr.colPath}</th>
                  <th className="px-4 py-2 font-medium">{tr.colGroup}</th>
                  <th className="px-4 py-2 text-right font-medium">{tr.colPv}</th>
                  <th className="px-4 py-2 text-right font-medium">{tr.colUv}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {data.topPages.map((p) => (
                  <tr key={p.path} className="text-foundry-300">
                    <td
                      className="max-w-[28rem] truncate px-4 py-2 font-mono text-xs text-foundry-100"
                      title={p.path}
                    >
                      {p.path}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs text-foundry-500">
                      {groupLabel(p.routeGroup, tr)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs">{p.pv}</td>
                    <td className="px-4 py-2 text-right font-mono text-xs">{p.uv}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <BarList
          title={tr.referrers}
          rows={data.referrers.map((r) => ({ label: hostLabel(r.host, tr), value: r.pv }))}
          empty={tr.empty}
        />
        <BarList
          title={tr.crawlers}
          rows={data.crawlers.map((c) => ({ label: crawlerLabel(c.name, tr), value: c.hits }))}
          empty={tr.empty}
        />
        <BarList
          title={tr.devices}
          rows={data.devices.map((d) => ({ label: deviceLabel(d.device, tr), value: d.pv }))}
          empty={tr.empty}
        />
        <BarList
          title={tr.browsers}
          rows={data.browsers.map((b) => ({ label: browserLabel(b.browser, tr), value: b.pv }))}
          empty={tr.empty}
        />
        <BarList
          title={tr.countries}
          rows={data.countries.map((c) => ({
            label: c.country === 'unknown' ? tr.unknown : c.country,
            value: c.pv,
          }))}
          empty={tr.empty}
        />
      </div>

      <p className="text-xs text-ink-muted">
        {tr.note}
        {data.at ? (
          <span className="ml-2 font-mono">
            {tr.asOf} {formatWhen(data.at)}
          </span>
        ) : null}
      </p>
    </div>
  );
}
