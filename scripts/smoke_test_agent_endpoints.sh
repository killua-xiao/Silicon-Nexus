#!/usr/bin/env bash
# Smoke-test silinex machine endpoints: status, latency, X-Token-Estimate, Ed25519.
# Usage: ./scripts/smoke_test_agent_endpoints.sh [BASE_URL]
# Example: ./scripts/smoke_test_agent_endpoints.sh https://silinex.xyz
set -euo pipefail

BASE="${1:-https://silinex.xyz}"
BASE="${BASE%/}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
WARN=0

green() { printf '\033[32m%s\033[0m\n' "$*"; }
red() { printf '\033[31m%s\033[0m\n' "$*"; }
yellow() { printf '\033[33m%s\033[0m\n' "$*"; }

check_headers() {
  local name="$1" url="$2" method="${3:-GET}" body_file="${4:-}"
  local safe="${name//\//_}"
  safe="${safe// /_}"
  local hdr="$TMP/${safe}.hdr" out="$TMP/${safe}.body" code time_s
  local args=(-sS -D "$hdr" -o "$out" -w '%{http_code} %{time_total}' -X "$method")
  args+=(-H 'Accept: application/json, text/plain, text/event-stream, */*')
  if [[ "$method" == "POST" ]]; then
    args+=(-H 'Content-Type: application/json')
    if [[ -n "$body_file" ]]; then
      args+=(--data-binary @"$body_file")
    else
      args+=(-d '{}')
    fi
  fi
  local meta ec=0
  meta="$(curl "${args[@]}" "$url")" || ec=$?
  if [[ "$ec" -ne 0 && "$ec" -ne 23 ]]; then
    # 23 = write error (rare race on tmp); still parse if files exist
    red "FAIL  $name  curl_exit=$ec"
    FAIL=$((FAIL + 1))
    return
  fi
  code="${meta%% *}"
  time_s="${meta##* }"
  code="${code:-000}"
  time_s="${time_s:-0}"
  local node tok ctype cache acao
  node="$(awk -F': ' 'BEGIN{IGNORECASE=1} /^X-Silicon-Node:/{print $2}' "$hdr" | tr -d '\r')"
  tok="$(awk -F': ' 'BEGIN{IGNORECASE=1} /^X-Token-Estimate:/{print $2}' "$hdr" | tr -d '\r')"
  ctype="$(awk -F': ' 'BEGIN{IGNORECASE=1} /^Content-Type:/{print $2}' "$hdr" | tr -d '\r')"
  cache="$(awk -F': ' 'BEGIN{IGNORECASE=1} /^Cache-Control:/{print $2}' "$hdr" | tr -d '\r')"
  acao="$(awk -F': ' 'BEGIN{IGNORECASE=1} /^Access-Control-Allow-Origin:/{print $2}' "$hdr" | tr -d '\r')"

  local ok=1
  if [[ "$code" != "200" && "$code" != "204" ]]; then
    red "FAIL  $name  HTTP $code  ${time_s}s"
    ok=0
  fi
  if [[ "$node" != "silinex.xyz" ]]; then
    yellow "WARN  $name  missing/wrong X-Silicon-Node='$node'"
    WARN=$((WARN + 1))
  fi
  if [[ -z "$tok" ]]; then
    yellow "WARN  $name  missing X-Token-Estimate"
    WARN=$((WARN + 1))
  fi
  if [[ -z "$acao" || "$acao" != "*" ]]; then
    yellow "WARN  $name  Access-Control-Allow-Origin='$acao' (want *)"
    WARN=$((WARN + 1))
  fi
  if [[ "$ok" -eq 1 ]]; then
    green "OK    $name  HTTP $code  ${time_s}s  tokens≈${tok:-?}  cache=${cache:--}  ctype=${ctype:-}"
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    sed -n '1,5p' "$out" >&2 || true
  fi
}

echo "== smoke_test_agent_endpoints =="
echo "BASE=$BASE"
echo

check_headers "llms.txt" "$BASE/llms.txt"
check_headers "agent-card.json" "$BASE/agent-card.json"
check_headers "feed.json" "$BASE/feed.json"
check_headers "lod/l0" "$BASE/api/lod/l0"
check_headers "lod/l1" "$BASE/api/lod/l1?limit=5"
check_headers "signal-card" "$BASE/.well-known/mcp/signal/server-card.json"

cat >"$TMP/a2a.json" <<'EOF'
{"intent":"AI chips robotics","max_tokens":400,"hours":168}
EOF
check_headers "a2a/query" "$BASE/api/a2a/query" POST "$TMP/a2a.json"

cat >"$TMP/mcp_list.json" <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"tools/list"}
EOF
check_headers "mcp/signal tools/list" "$BASE/mcp/signal" POST "$TMP/mcp_list.json"

# Resolve a slug for L2
curl -sS "$BASE/api/lod/l1?limit=1" -o "$TMP/l1.json" || true
SLUG="$(
  python3 -c 'import json,sys
try:
  d=json.load(open(sys.argv[1]))
  facts=d.get("facts") or []
  print(facts[0]["slug"] if facts else "")
except Exception:
  print("")' "$TMP/l1.json"
)"
if [[ -n "$SLUG" ]]; then
  ENC_SLUG="$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))' "$SLUG")"
  check_headers "lod/l2" "$BASE/api/lod/l2?slug=${ENC_SLUG}"
else
  yellow "WARN  lod/l2 skipped (no slug from L1)"
  WARN=$((WARN + 1))
fi

echo
echo "== Ed25519 verify =="
VERIFY_OUT="$(node "$ROOT/scripts/verify_agent_envelopes.mjs" "$BASE" 2>"$TMP/verify.err" || true)"
if [[ -z "$VERIFY_OUT" ]]; then
  red "FAIL  Ed25519 verify runner failed"
  [[ -s "$TMP/verify.err" ]] && sed -n '1,20p' "$TMP/verify.err" >&2
  FAIL=$((FAIL + 1))
else
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    name="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['name'])" "$line")"
    status="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['status'])" "$line")"
    verified="$(python3 -c "import json,sys; print(json.loads(sys.argv[1]).get('verified'))" "$line")"
    if [[ "$status" == "200" && ( "$verified" == "True" || "$verified" == "true" ) ]]; then
      green "OK    verify $name  verified=true"
      PASS=$((PASS + 1))
    elif [[ "$verified" == "None" || "$verified" == "null" ]]; then
      yellow "WARN  verify $name  skipped"
      WARN=$((WARN + 1))
    else
      red "FAIL  verify $name  status=$status verified=$verified"
      FAIL=$((FAIL + 1))
    fi
  done <<<"$VERIFY_OUT"
fi

echo
echo "PASS=$PASS  FAIL=$FAIL  WARN=$WARN"
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi
exit 0
