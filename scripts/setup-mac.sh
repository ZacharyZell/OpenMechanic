#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

CLEAN_INSTALL=false
for arg in "$@"; do
  case "$arg" in
    --clean)
      CLEAN_INSTALL=true
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

PG_BIN="/opt/homebrew/bin"
if ! command -v "$PG_BIN/pg_isready" >/dev/null 2>&1; then
  PG_BIN="$(dirname "$(command -v pg_isready)")"
fi

echo "==> Starting Homebrew PostgreSQL 17..."
brew services start postgresql@17 >/dev/null 2>&1 || true

for _ in $(seq 1 15); do
  if "$PG_BIN/pg_isready" -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

"$PG_BIN/pg_isready" -h 127.0.0.1 -p 5432

echo "==> Ensuring openmechanic database exists..."
if ! "$PG_BIN/psql" -h 127.0.0.1 -p 5432 -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'openmechanic'" | grep -q 1; then
  "$PG_BIN/createdb" -h 127.0.0.1 -p 5432 openmechanic
fi

mkdir -p "$ROOT_DIR/.data/media"

if [ ! -f "$ROOT_DIR/.env" ]; then
  echo "==> Generating .env with fresh local secrets..."
  SESSION_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  ENCRYPTION_MASTER_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  DEMO_FLAG="true"
  if [ "$CLEAN_INSTALL" = true ]; then
    DEMO_FLAG="false"
  fi
  cat > "$ROOT_DIR/.env" <<EOF
NODE_ENV=production
PORT=4100
HOST=127.0.0.1
APP_ORIGIN=http://localhost:3100
CORS_ORIGINS=http://localhost:3100,http://127.0.0.1:3100
API_INTERNAL_URL=http://127.0.0.1:4100
DATABASE_URL=postgresql://om_app:om_app_local_dev@127.0.0.1:5432/openmechanic
PORTAL_DATABASE_URL=postgresql://om_portal:om_portal_local_dev@127.0.0.1:5432/openmechanic
MIGRATION_DATABASE_URL=postgresql://127.0.0.1:5432/openmechanic
MEDIA_STORAGE_DIR=$ROOT_DIR/.data/media
ENABLE_DEMO_LOGIN=$DEMO_FLAG
DEMO_PASSWORD=demo1234
SESSION_SECRET=$SESSION_SECRET
ENCRYPTION_MASTER_KEY=$ENCRYPTION_MASTER_KEY
EOF
fi

set -a
# shellcheck source=/dev/null
source "$ROOT_DIR/.env"
set +a

echo "==> Installing dependencies & running database migrations..."
pnpm install --frozen-lockfile || pnpm install
pnpm --filter @openmechanic/db exec tsx src/migrate.ts

if [ "$CLEAN_INSTALL" = true ]; then
  echo "==> Clean install (--clean): skipping demo seed — open http://localhost:3100/setup on first launch."
else
  echo "==> Checking seed status..."
  pnpm exec tsx -e "
(async () => {
  const { createDbPool, seedTwoShops, seedGenuineMotorsDemoExtras } = await import('./packages/db/src/index.ts');
  const pool = createDbPool(process.env.MIGRATION_DATABASE_URL!);
  try {
    const res = await pool.query('SELECT count(*)::int AS cnt FROM organizations');
    if (res.rows[0]?.cnt === 0) {
      const seeded = await seedTwoShops(pool);
      await seedGenuineMotorsDemoExtras(pool, seeded);
      console.log('Seeded demo shop. Portal URL: http://localhost:3100/approve/' + seeded.rawApprovalTokenA);
    } else {
      const shops = await pool.query('SELECT count(*)::int AS cnt FROM shops');
      console.log('Database already seeded (' + shops.rows[0]?.cnt + ' shops).');
    }
  } finally {
    await pool.end();
  }
})().catch((err) => { console.error(err); process.exit(1); });
"
fi

echo "==> Building OpenMechanic production bundles..."
pnpm build
echo "==> Setup complete! Run 'pnpm start:mac' to launch OpenMechanic."
