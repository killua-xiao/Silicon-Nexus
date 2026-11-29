import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useToast } from './Toast';
import { useT } from '../i18n/I18nProvider';

const APP_URL = 'https://silinex.xyz';
const MCP_URL = `${APP_URL}/mcp/signal`;

type TabId = 'cursor' | 'python' | 'curl';

function cursorConfig(): string {
  return JSON.stringify(
    {
      mcpServers: {
        'silinex-signal': {
          url: MCP_URL,
        },
      },
    },
    null,
    2
  );
}

function pythonSample(): string {
  return `import json, urllib.request

MCP = "${MCP_URL}"

def mcp_call(method, params=None, id=1):
    body = json.dumps({"jsonrpc": "2.0", "id": id, "method": method, "params": params or {}}).encode()
    req = urllib.request.Request(
        MCP,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)

# 1) List tools
print(mcp_call("tools/list")["result"]["tools"])

# 2) L0 heartbeat (~30 tokens)
hb = mcp_call("tools/call", {"name": "get_wire_heartbeat", "arguments": {}})
print(hb["result"]["content"][0]["text"][:400])

# 3) Signed L1 / A2A facts
q = mcp_call(
    "tools/call",
    {
        "name": "query_verified_signals",
        "arguments": {
            "topic": "AI chips robotics agents",
            "max_tokens": 450,
            "hours": 72,
        },
    },
)
print(q["result"]["content"][0]["text"][:800])
`;
}

function curlSample(): string {
  return `# tools/list
curl -sS -X POST ${MCP_URL} \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# L0 heartbeat
curl -sS -X POST ${MCP_URL} \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_wire_heartbeat","arguments":{}}}'

# A2A / L1 query (signed)
curl -sS -X POST ${MCP_URL} \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"query_verified_signals","arguments":{"topic":"AI chips robotics","max_tokens":450,"hours":72}}}'

# L2 detail by slug (replace SLUG)
curl -sS -X POST ${MCP_URL} \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_dispatch_detail","arguments":{"slug":"SLUG"}}}'

# REST twin — verify Ed25519 on L1 envelope
curl -sS '${APP_URL}/api/lod/l1?limit=5' | jq '{count,sig:.signature.alg,public_key:.signature.public_key}'
`;
}

export function SignalAccessPanel() {
  const t = useT();
  const { push } = useToast();
  const [tab, setTab] = useState<TabId>('cursor');
  const [copied, setCopied] = useState(false);

  const snippets = useMemo(
    () =>
      ({
        cursor: cursorConfig(),
        python: pythonSample(),
        curl: curlSample(),
      }) as Record<TabId, string>,
    []
  );

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: 'cursor', label: t.connect.tabCursor },
    { id: 'python', label: t.connect.tabPython },
    { id: 'curl', label: t.connect.tabCurl },
  ];

  const text = snippets[tab];

  return (
    <section className="mt-10 border border-grid-line bg-carbon-card" aria-labelledby="access-title">
      <div className="border-b border-grid-line px-4 py-4 sm:px-5">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-wire-blue">
          {t.connect.accessKicker}
        </p>
        <h2 id="access-title" className="mt-1 font-display text-lg font-semibold tracking-tight text-ink">
          {t.connect.accessTitle}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">{t.connect.accessIntro}</p>
        <p className="mt-3 break-all font-mono text-[12px] text-wire-blue">{MCP_URL}</p>
      </div>

      <div
        className="flex gap-0 overflow-x-auto border-b border-grid-line"
        role="tablist"
        aria-label={t.connect.accessTitle}
      >
        {tabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={
                active
                  ? 'shrink-0 border-b-2 border-wire-blue px-3 py-2.5 font-mono text-[11px] uppercase tracking-wider text-wire-blue sm:px-4'
                  : 'shrink-0 border-b-2 border-transparent px-3 py-2.5 font-mono text-[11px] uppercase tracking-wider text-ink-muted hover:text-ink sm:px-4'
              }
              onClick={() => {
                setTab(item.id);
                setCopied(false);
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="relative">
        <pre className="max-h-[min(420px,60vh)] overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-[11px] leading-relaxed text-ink sm:p-5">
          {text}
        </pre>
        <button
          type="button"
          className="absolute right-3 top-3 inline-flex min-h-9 items-center gap-1.5 border border-grid-line bg-carbon-card px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-wire-blue hover:border-wire-blue"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              push(t.connect.copiedSnippet, 'success');
              window.setTimeout(() => setCopied(false), 1600);
            } catch {
              push(t.connect.copyFailed, 'error');
            }
          }}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? t.connect.copied : t.connect.copy}
        </button>
      </div>

      <div className="border-t border-grid-line bg-carbon-paper px-4 py-3 font-mono text-[11px] text-ink-muted sm:px-5">
        {t.connect.accessTools}
      </div>
    </section>
  );
}
