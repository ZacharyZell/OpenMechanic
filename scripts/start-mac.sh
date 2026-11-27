#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f "$ROOT_DIR/.env" ]; then
  echo "Missing .env — running setup first..."
  bash "$ROOT_DIR/scripts/setup-mac.sh"
fi

set -a
# shellcheck source=/dev/null
source "$ROOT_DIR/.env"
set +a

PG_BIN="/opt/homebrew/bin"
if ! command -v "$PG_BIN/pg_isready" >/dev/null 2>&1; then
  PG_BIN="$(dirname "$(command -v pg_isready)")"
fi

if ! "$PG_BIN/pg_isready" -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  brew services start postgresql@17 >/dev/null 2>&1 || true
  for _ in $(seq 1 15); do
    if "$PG_BIN/pg_isready" -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

"$PG_BIN/pg_isready" -h 127.0.0.1 -p 5432

API_PID=""
WEB_PID=""

cleanup() {
  echo ""
  echo "Stopping OpenMechanic..."
  if [ -n "$WEB_PID" ] && kill -0 "$WEB_PID" 2>/dev/null; then
    kill "$WEB_PID" 2>/dev/null || true
  fi
  if [ -n "$API_PID" ] && kill -0 "$API_PID" 2>/dev/null; then
    kill "$API_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}

trap cleanup INT TERM EXIT

echo "Starting OpenMechanic API on http://127.0.0.1:${PORT:-4100} ..."
pnpm --filter @openmechanic/api start &
API_PID=$!

echo "Starting OpenMechanic Web PWA on http://localhost:3100 ..."
pnpm --filter @openmechanic/web start &
WEB_PID=$!

echo "OpenMechanic running at http://localhost:3100 (Press Ctrl+C to stop)"
wait "$API_PID" "$WEB_PID"
