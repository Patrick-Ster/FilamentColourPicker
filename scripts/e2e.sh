#!/bin/sh
# Draait alle browsertests tegen een tijdelijke server met een eigen, lege database.
# Nodig: Python-omgeving met requirements-dev.txt, Node.js en Playwright (npm i -D playwright).
#   sh scripts/e2e.sh
# Met E2E_KOTLIN=1 draait de app-logica (Kotlin, mobile/shared) als server, zie scripts/kotlin-server.sh.
set -e
cd "$(dirname "$0")/.."
PORT="${E2E_PORT:-8099}"
TMP="$(mktemp -d)"
export BASE_URL="http://127.0.0.1:$PORT" SHOTS_DIR="$TMP/shots/" SAMPLE_JPG="$PWD/tests/e2e/sample.jpg"
mkdir -p "$SHOTS_DIR"

start() {
  rm -rf "$TMP/data"
  if [ -n "$E2E_KOTLIN" ]; then
    bash scripts/kotlin-server.sh "$PORT" "$TMP/data" >"$TMP/server.log" 2>&1 &
  else
    DATA_DIR="$TMP/data" uvicorn app.main:app --host 127.0.0.1 --port "$PORT" >"$TMP/server.log" 2>&1 &
  fi
  PID=$!
  for _ in $(seq 1 100); do curl -sf "$BASE_URL/healthz" >/dev/null && return; sleep 0.2; done
  echo "Server start niet, zie $TMP/server.log" >&2; exit 1
}
seed() { curl -sf -F "file=@seed/example.csv" "$BASE_URL/api/import?dry_run=false" >/dev/null; }
stop() { kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; }
trap stop EXIT

FAILED=0
run() {
  echo "== $1"
  OUT="$(node "tests/e2e/$1")" || FAILED=1
  echo "$OUT"
  echo "$OUT" | grep -q "^FAIL" && FAILED=1 || true
}

start; run transfer.e2e.js; stop     # verwacht een lege database
start; run many.e2e.js; stop         # maakt zelf 80 filamenten aan
start; seed; run wheel.e2e.js; stop
start; seed; run form.e2e.js; stop
start; seed; run stock.e2e.js; stop
start; seed; run tags.e2e.js; stop
start; seed; run slicer.e2e.js; stop
start; seed; run printer.e2e.js; stop
start; seed; run drying.e2e.js; stop
start; seed; run settings.e2e.js; stop
start; seed; run undo.e2e.js; stop
start; seed; run forecast.e2e.js; stop
start; seed; run spoolmandb.e2e.js; stop
start; seed; run printfile.e2e.js; stop
start; seed; run i18n.e2e.js; stop
start; seed; run applang.e2e.js; stop
start; seed; run shopping.e2e.js; stop
start; seed; run advice.e2e.js; stop
start; seed; run prices.e2e.js; stop
start; seed; run stats.e2e.js; stop
start; seed; run bambu.e2e.js; stop
start; seed; run nozzle.e2e.js; stop
start; seed; run match.e2e.js; stop
start; seed; run history.e2e.js; stop
start; seed; run mobile.e2e.js; stop
start; seed; run today.e2e.js; stop
start; seed; run jobs.e2e.js; stop
start; seed; run backup.e2e.js; stop
start; seed; run labels.e2e.js; stop
start; seed; run android.e2e.js; stop
start; seed; run local.e2e.js; stop      # lokale modus van de app (FilamentLocal-brug)
start; seed; run copy.e2e.js; stop
start; seed; run audit.e2e.js; stop      # ontwerp-audit telefoon (360/412 px, 100/135% tekst)

echo "Screenshots: $SHOTS_DIR"
[ "$FAILED" = 0 ] && echo "Alle browsertests geslaagd" || { echo "Er zijn browsertests mislukt"; exit 1; }
