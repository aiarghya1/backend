#!/usr/bin/env bash
# End-to-end demo for the 5-minute video. Self-contained: resets the local DB,
# runs every failure scenario via the CLI, then boots the API and exercises the
# HTTP endpoints. No external accounts required (uses PGlite + mock sources).
#
#   ./scripts/demo.sh
set -euo pipefail
cd "$(dirname "$0")/.."

API_KEY="${API_KEY:-dev-key}"
PORT="${PORT:-3000}"
BASE="http://localhost:${PORT}"
hr() { printf '\n\033[1;36m===== %s =====\033[0m\n' "$1"; }

hr "0. Fresh database + first full sync (all sources land)"
rm -rf .data
npm run --silent sync 2>/dev/null | grep -vE '^\{|^>' || true

hr "1. IDEMPOTENCY — re-run the sync; nothing new is written"
npm run --silent sync 2>/dev/null | grep -vE '^\{|^>' || true

hr "2. STALE CURSOR — HubSpot cursor goes stale → automatic FULL backfill"
FAULT_HUBSPOT=stale npm run --silent sync 2>/dev/null | grep -vE '^\{|^>' || true

hr "3. RESILIENCE — Stripe DOWN + Google GARBAGE → the other two still land"
FAULT_STRIPE=down FAULT_GOOGLE_CALENDAR=garbage npm run --silent sync 2>/dev/null | grep -vE '^\{|^>' || true

hr "Boot the API for HTTP demos"
PORT="$PORT" API_KEY="$API_KEY" node dist/index.js >/tmp/demo-server.log 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
for i in $(seq 1 30); do curl -sf "$BASE/health" >/dev/null 2>&1 && break; sleep 0.3; done
curl -s "$BASE/health"; echo

hr "4. METRICS — summary vs breakdown ALWAYS agree"
echo "-- summary --";   curl -s "$BASE/metrics/revenue/summary"   | python3 -m json.tool
echo "-- breakdown (week) --"; curl -s "$BASE/metrics/revenue/breakdown?granularity=week" | python3 -m json.tool

hr "5. ALLOW-LIST — audit shows 'disputed' classified as 'unknown' (NOT revenue)"
curl -s "$BASE/metrics/revenue/audit" | python3 -c "import sys,json;d=json.load(sys.stdin);print('viewsAgree:',d['viewsAgree']);[print(' ',r['source'],r['rawStatus'],'->',r['canonicalStatus'],'(\$%.2f)'%(r['totalMinor']/100)) for r in d['statuses']['byRawStatus']]"

hr "6. WEBHOOK IDEMPOTENCY — same event fired twice"
BODY='{"eventId":"evt-demo-1","data":{"id":"ch_demo_1","amount":5555,"currency":"usd","status":"succeeded","created":1752000000,"customer":"cus_1","refunded":false}}'
echo "first:  $(curl -s -XPOST "$BASE/webhooks/stripe" -H "x-api-key: $API_KEY" -H 'content-type: application/json' -d "$BODY")"
echo "second: $(curl -s -XPOST "$BASE/webhooks/stripe" -H "x-api-key: $API_KEY" -H 'content-type: application/json' -d "$BODY")"

hr "Done"
