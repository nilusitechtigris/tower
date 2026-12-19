#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

PORT=4399
BASE="http://127.0.0.1:$PORT"
TMP_ROOT="${TMPDIR:-/tmp}"
WORK="$(mktemp -d "${TMP_ROOT%/}/tower-smoke.XXXXXX")"
DATA_DIR="$WORK/data"
LOG="$WORK/server.log"
SERVER_PID=""

cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() {
  echo "FAIL $1" >&2
  echo "--- server log ---" >&2
  cat "$LOG" >&2 || true
  exit 1
}

pass() {
  echo "ok   $1"
}

check() {
  node -e 'const [json, expr, ...a] = process.argv.slice(1); const j = JSON.parse(json); process.exit(new Function("j", "a", `return (${expr})`)(j, a) ? 0 : 1)' "$@"
}

post() {
  curl -s -o "$WORK/body.json" -w '%{http_code}' -X POST "$BASE$1" -H 'content-type: application/json' "${@:3}" -d "$2"
}

body() {
  cat "$WORK/body.json"
}

TOWER_HOST=127.0.0.1 TOWER_PORT=$PORT TOWER_DATA_DIR="$DATA_DIR" TOWER_TOKEN= \
  ANTHROPIC_API_KEY= ANTHROPIC_AUTH_TOKEN= GMAIL_USER= GMAIL_APP_PASSWORD= GMAIL_SEARCH= \
  node --import tsx server/index.ts >"$LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 100); do
  curl -sf "$BASE/api/info" >/dev/null 2>&1 && break
  kill -0 "$SERVER_PID" 2>/dev/null || fail "server exited during startup"
  sleep 0.2
done

INFO="$(curl -sf "$BASE/api/info")" || fail "GET /api/info did not answer within 20 s"
check "$INFO" "j.mode === 'live' && j.ai === 'heuristic' && j.gmail === 'off' && j.scenario === true && j.scenarioRunning === false && j.serverUrl === a[0]" "$BASE" \
  || fail "GET /api/info returned $INFO"
pass "GET /api/info"

STATE="$(curl -sf "$BASE/api/state")" || fail "GET /api/state failed"
check "$STATE" "Array.isArray(j.people) && j.people.length > 0 && j.emails.length > 0" || fail "GET /api/state has no people or no emails"
EMAIL_ID="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).emails[0].id)' "$STATE")"
pass "GET /api/state has people and emails"

[ -s "$DATA_DIR/token" ] || fail "no token file at $DATA_DIR/token"
TOKEN="$(cat "$DATA_DIR/token")"
MODE="$(node -e 'process.stdout.write((require("fs").statSync(process.argv[1]).mode & 0o777).toString(8))' "$DATA_DIR/token")"
[ "$MODE" = "600" ] || fail "token file mode is $MODE, expected 600"
if grep -q "$TOKEN" "$LOG"; then fail "server log contains the token value"; fi
grep -q "$DATA_DIR/token" "$LOG" || fail "server log does not name the token file"
pass "token file is mode 600, log names its path, not its value"

HOOK='{"client":"claude-code","event":"prompt","sessionId":"smoke-session-1","person":"lukas","repo":"ledgerline","prompt":"Fix the CSV export timeout in src/export/csv.ts","files":["src/export/csv.ts"]}'

CODE="$(post /api/hook "$HOOK" -H "Authorization: Bearer $TOKEN")"
[ "$CODE" = "200" ] || fail "POST /api/hook with token returned $CODE: $(body)"
check "$(body)" "['allow', 'warn', 'block'].includes(j.decision) && typeof j.context === 'string' && Array.isArray(j.conflicts)" \
  || fail "POST /api/hook returned $(body)"
pass "POST /api/hook with token returns a decision"

CODE="$(post /api/hook "$HOOK")"
[ "$CODE" = "401" ] || fail "POST /api/hook without token returned $CODE, expected 401"
CODE="$(post /api/hook "$HOOK" -H 'Authorization: Bearer wrong-token')"
[ "$CODE" = "401" ] || fail "POST /api/hook with a wrong token returned $CODE, expected 401"
pass "POST /api/hook without or with a wrong token returns 401"

CODE="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/state" -H 'Host: tower.attacker.example')"
[ "$CODE" = "401" ] || fail "GET /api/state with a foreign Host returned $CODE, expected 401"
CODE="$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/state" -H 'Host: tower.attacker.example' -H "Authorization: Bearer $TOKEN")"
[ "$CODE" = "200" ] || fail "GET /api/state with a foreign Host and the token returned $CODE, expected 200"
CODE="$(post /api/act '{"type":"scenario","op":"stop"}' -H 'X-Forwarded-For: 203.0.113.9')"
[ "$CODE" = "401" ] || fail "POST /api/act through a proxy without the token returned $CODE, expected 401"
REMOTE_STREAM="$(curl -sN --max-time 2 "$BASE/api/stream?token=$TOKEN" -H 'X-Forwarded-For: 203.0.113.9' || true)"
case "$REMOTE_STREAM" in *"event: state"*) ;; *) fail "GET /api/stream through a proxy with ?token= sent no state" ;; esac
CODE="$(post /api/act '{"type":"scenario","op":"stop"}' -H 'Origin: http://attacker.example')"
[ "$CODE" = "403" ] || fail "POST /api/act from a foreign origin returned $CODE, expected 403"
pass "forwarded or foreign-Host requests need the token, foreign Origin is blocked"

CODE="$(post /api/act '{"type":"launch-rockets"}')"
[ "$CODE" = "400" ] || fail "POST /api/act with an unknown action returned $CODE, expected 400"
check "$(body)" "j.ok === false && typeof j.error === 'string'" || fail "invalid action returned $(body)"
pass "POST /api/act rejects an unknown action with 400"

CODE="$(post /api/act "{\"type\":\"triage\",\"emailId\":\"$EMAIL_ID\"}")"
[ "$CODE" = "200" ] || fail "triage of $EMAIL_ID returned $CODE: $(body)"
check "$(body)" "j.ok === true && j.plan && j.plan.emailId === a[0] && Array.isArray(j.plan.asks) && j.plan.engine === 'heuristic'" "$EMAIL_ID" \
  || fail "triage returned $(body)"
pass "POST /api/act triage returns a heuristic plan for $EMAIL_ID"

post /api/act '{"type":"gmail-import"}' >/dev/null
check "$(body)" "j.ok === false && j.error.startsWith('Gmail is not connected')" || fail "gmail-import without Gmail returned $(body)"
pass "POST /api/act gmail-import explains that Gmail is off"

CODE="$(curl -s -o "$WORK/body.json" -w '%{http_code}' "$BASE/api/inbox?person=lukas" -H "Authorization: Bearer $TOKEN")"
[ "$CODE" = "200" ] || fail "GET /api/inbox returned $CODE: $(body)"
check "$(body)" "j.person.handle === 'lukas' && Array.isArray(j.tasks) && Array.isArray(j.messages)" || fail "GET /api/inbox returned $(body)"
CODE="$(curl -s -o "$WORK/body.json" -w '%{http_code}' "$BASE/api/memory?q=csv%20export" -H "Authorization: Bearer $TOKEN")"
[ "$CODE" = "200" ] || fail "GET /api/memory returned $CODE: $(body)"
check "$(body)" "Array.isArray(j) && j.every(hit => typeof hit.score === 'number' && hit.item.id)" || fail "GET /api/memory returned $(body)"
pass "GET /api/inbox and /api/memory with token"

CODE="$(post /api/inbound/email '{"from":"anna@alpenrose-hotels.example","fromName":"Anna Berger","subject":"Smoke test","body":"Hello from the smoke test.","messageId":"<smoke-1@alpenrose-hotels.example>"}' -H "Authorization: Bearer $TOKEN")"
[ "$CODE" = "200" ] || fail "POST /api/inbound/email returned $CODE: $(body)"
FIRST_ID="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).emailId ?? "")' "$(body)")"
[ -n "$FIRST_ID" ] || fail "POST /api/inbound/email returned no emailId: $(body)"
post /api/inbound/email '{"from":"anna@alpenrose-hotels.example","subject":"Smoke test","body":"Hello again.","messageId":"<smoke-1@alpenrose-hotels.example>"}' -H "Authorization: Bearer $TOKEN" >/dev/null
check "$(body)" "j.ok === true && j.emailId === a[0]" "$FIRST_ID" || fail "duplicate inbound email returned $(body)"
INFO="$(curl -sf "$BASE/api/info")"
check "$INFO" "j.gmail === 'webhook'" || fail "GET /api/info after a webhook email returned $INFO"
pass "POST /api/inbound/email stores once per messageId"

curl -sN --max-time 3 "$BASE/api/stream" >"$WORK/stream.txt" 2>/dev/null &
STREAM_PID=$!
sleep 1
CODE="$(post /api/act '{"type":"message","fromId":"person-sophie","text":"Smoke test message"}')"
[ "$CODE" = "200" ] || fail "POST /api/act message returned $CODE: $(body)"
wait "$STREAM_PID" || true
grep -q "^event: info" "$WORK/stream.txt" || fail "GET /api/stream sent no info event"
STATES="$(grep -c "^event: state" "$WORK/stream.txt" || true)"
[ "$STATES" -ge 2 ] || fail "GET /api/stream sent $STATES state events, expected the initial one and one after the message"
grep -q "Smoke test message" "$WORK/stream.txt" || fail "GET /api/stream did not carry the new message"
pass "GET /api/stream sends info, state, and a new state after a change"

sleep 0.5
[ -s "$DATA_DIR/tower.json" ] || fail "state was not written to $DATA_DIR/tower.json"
check "$(cat "$DATA_DIR/tower.json")" "j.people.length > 0 && j.triage.some(plan => plan.emailId === a[0])" "$EMAIL_ID" \
  || fail "tower.json does not hold the new triage plan"
pass "state persisted to tower.json"

head -c 300000 /dev/zero | tr '\0' 'a' >"$WORK/big.txt"
CODE="$(curl -s -o "$WORK/body.json" -w '%{http_code}' -X POST "$BASE/api/act" -H 'content-type: application/json' --data-binary @"$WORK/big.txt")"
[ "$CODE" = "413" ] || fail "POST /api/act with a 300 KB body returned $CODE, expected 413"
CODE="$(curl -s -o "$WORK/body.json" -w '%{http_code}' -X POST "$BASE/api/act" -H 'content-type: application/json' -H 'Transfer-Encoding: chunked' --data-binary @"$WORK/big.txt")"
[ "$CODE" = "413" ] || fail "POST /api/act with a chunked 300 KB body returned $CODE, expected 413"
pass "POST /api/act rejects bodies over 256 KB, with or without Content-Length"

CODE="$(post /api/act '{"type":"scenario","op":"start"}')"
[ "$CODE" = "200" ] || fail "scenario start returned $CODE: $(body)"
check "$(curl -sf "$BASE/api/info")" "j.scenarioRunning === true" || fail "scenario start did not set scenarioRunning"
CODE="$(post /api/act '{"type":"scenario","op":"reset"}')"
[ "$CODE" = "200" ] || fail "scenario reset returned $CODE: $(body)"
check "$(curl -sf "$BASE/api/info")" "j.scenarioRunning === false" || fail "scenario reset left scenarioRunning on"
check "$(curl -sf "$BASE/api/state")" "j.people.length > 0 && !JSON.stringify(j).includes('Smoke test message')" || fail "scenario reset did not restore the seed"
pass "scenario start sets scenarioRunning, reset restores the seed"

kill "$SERVER_PID"
wait "$SERVER_PID" || fail "server did not exit cleanly on SIGTERM"
SERVER_PID=""
pass "server stopped on SIGTERM"

echo "server smoke passed"
