# Agent gateway checklist (Nginx / Cloudflare)

Self-use reference so external AI agents reach `silinex.xyz` machine surfaces through the edge without cookie/WAF friction.

Public surfaces covered by app middleware (`X-Silicon-Node`, `X-Token-Estimate`, `Access-Control-Allow-Origin: *`, charset `Content-Type`, tiered `Cache-Control`):

| Path | Role | Suggested edge cache |
|------|------|----------------------|
| `/llms.txt` | Discovery index | 5m |
| `/agent-card.json` · `/.well-known/agent-card.json` | A2A card + Ed25519 pubkey | 5m |
| `/feed.json` | JSON Feed 1.1 | 2m |
| `/api/lod/l0` | Heartbeat | **30s** |
| `/api/lod/l1` | Signed fact graph | 60s |
| `/api/lod/l2?slug=` | Signed Markdown corpus | **5m** |
| `/api/a2a/query` | Intent POST | **no cache** |
| `/mcp` · `/mcp/signal` · `/mcp/wire` | Streamable HTTP MCP | **no cache** |

App already sets these headers. Edge config should **not strip** `X-Silicon-Node` / `X-Token-Estimate` / `Access-Control-*`.

---

## Nginx — dedicated locations + independent rate limits

Drop-in fragments for [`deploy/nginx-silinex.xyz.conf`](../deploy/nginx-silinex.xyz.conf). Place **before** the catch-all `location /`.

```nginx
# --- rate limit zones (http {} context) ---
limit_req_zone $binary_remote_addr zone=agent_lod:10m rate=30r/s;
limit_req_zone $binary_remote_addr zone=agent_mcp:10m rate=20r/s;
limit_req_zone $binary_remote_addr zone=agent_disc:10m rate=10r/s;

# --- inside server { server_name silinex.xyz; ... } ---

# Discovery (llms / cards / feed) — light cache at edge optional
location ~ ^/(llms\.txt|agent-card\.json|agent\.json|feed\.json)$ {
    limit_req zone=agent_disc burst=40 nodelay;
    proxy_pass http://silicon_nexus;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_hide_header Access-Control-Allow-Credentials;
    # Do not override ACAO / X-Silicon-* — app sets them.
}

location ^~ /.well-known/ {
    limit_req zone=agent_disc burst=40 nodelay;
    proxy_pass http://silicon_nexus;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

# LOD — short cache for L0; longer for L2
location ^~ /api/lod/ {
    limit_req zone=agent_lod burst=60 nodelay;
    proxy_pass http://silicon_nexus;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # Optional micro-cache only for GET L0 (uncomment if using proxy_cache):
    # proxy_cache agent_cache;
    # proxy_cache_valid 200 30s;
    # proxy_cache_methods GET HEAD;
}

location ^~ /api/a2a/ {
    limit_req zone=agent_lod burst=40 nodelay;
    proxy_pass http://silicon_nexus;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 60s;
}

# MCP Streamable HTTP — POST body, no shared cache
location ^~ /mcp {
    limit_req zone=agent_mcp burst=40 nodelay;
    proxy_pass http://silicon_nexus;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 120s;
    proxy_request_buffering on;
}
```

Reload:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## Cloudflare — avoid killing cookieless agent traffic

1. **WAF custom rule (Skip)** — order high priority:

   - Expression (example):
     ```text
     (http.request.uri.path eq "/llms.txt")
     or (http.request.uri.path eq "/feed.json")
     or (http.request.uri.path eq "/agent-card.json")
     or (starts_with(http.request.uri.path, "/.well-known/"))
     or (starts_with(http.request.uri.path, "/api/lod/"))
     or (starts_with(http.request.uri.path, "/api/a2a/"))
     or (starts_with(http.request.uri.path, "/mcp"))
     ```
   - Action: **Skip** → Bot Fight Mode / Super Bot Fight Mode / Managed WAF (selected), **do not** require JS challenge or managed challenge.

2. **Bot Fight / Browser Integrity** — disable or Skip for the paths above. Agents send bare `curl` / SDK User-Agents with **no Cookie**.

3. **Cache Rules** (optional):
   - Bypass cache for `/mcp*`, `/api/a2a/*`.
   - Eligible for cache: `/api/lod/l0` (Edge TTL 30s), `/api/lod/l2*` (Edge TTL 5m), `/feed.json` (2m). Prefer respecting origin `Cache-Control`.

4. **CORS**: do not overwrite `Access-Control-Allow-Origin` at the edge; origin already emits `*`.

5. **Rate limiting** (CF): separate rules for `/mcp` vs `/api/lod` so a chatty MCP client does not starve L0 heartbeats.

---

## Quick verify

```bash
./scripts/smoke_test_agent_endpoints.sh https://silinex.xyz
```

Expect: HTTP 200, `X-Silicon-Node: silinex.xyz`, `X-Token-Estimate` present, Ed25519 verify OK on L1 / A2A / L2 / archival.
