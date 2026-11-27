#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-/tmp/openmechanic-dist}"
DMG_PATH="$OUT_DIR/OpenMechanic-macOS-installer.dmg"

if ! command -v hdiutil >/dev/null 2>&1; then
  echo "Error: hdiutil is required (macOS only)." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

VOL_ROOT="$STAGE_DIR/OpenMechanic Installer"
BUNDLE_REPO="$VOL_ROOT/OpenMechanic"
mkdir -p "$BUNDLE_REPO"

echo "==> Staging OpenMechanic workspace snapshot..."
rsync -a \
  --exclude='.git' \
  --exclude='node_modules' \
  --exclude='.data' \
  --exclude='.env' \
  --exclude='.env.*' \
  --exclude='.next' \
  --exclude='.turbo' \
  --exclude='dist' \
  --exclude='coverage' \
  --exclude='tmp' \
  --exclude='*.log' \
  --exclude='.DS_Store' \
  --exclude='docs/screenshots' \
  --exclude='tests/*/test-results' \
  --exclude='tests/*/playwright-report' \
  --exclude='tests/**/screenshots' \
  "$ROOT_DIR/" "$BUNDLE_REPO/"

cat > "$VOL_ROOT/Install OpenMechanic.command" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SOURCE_DIR="$SCRIPT_DIR/OpenMechanic"
TARGET_DIR="${OPENMECHANIC_HOME:-$HOME/OpenMechanic}"

export PATH="$HOME/.local/node22/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

echo "============================================================"
echo "  OpenMechanic macOS Installer (V1.5 / v0.5.0)"
echo "============================================================"
echo ""

for cmd in node pnpm psql createdb pg_isready; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing prerequisite: $cmd"
    echo "Install required tools with Homebrew:"
    echo "  brew install node@22 postgresql@17"
    echo "  corepack enable pnpm"
    read -r -p "Press Enter to exit..." _
    exit 1
  fi
done

if [ ! -d "$TARGET_DIR" ]; then
  echo "==> Installing OpenMechanic files to $TARGET_DIR ..."
  mkdir -p "$TARGET_DIR"
  rsync -a "$SOURCE_DIR/" "$TARGET_DIR/"
else
  echo "==> Updating OpenMechanic files in $TARGET_DIR (preserving .env and .data)..."
  rsync -a --exclude='.env' --exclude='.data' --exclude='node_modules' "$SOURCE_DIR/" "$TARGET_DIR/"
fi

cd "$TARGET_DIR"
bash "$TARGET_DIR/scripts/setup-mac.sh"
bash "$TARGET_DIR/scripts/install-mac-app.sh"

echo ""
echo "==> Launching /Applications/OpenMechanic.app ..."
open -a "/Applications/OpenMechanic.app" || open -a "$HOME/Applications/OpenMechanic.app" || true
read -r -p "Done! Press Enter to close this window..." _
EOF
chmod +x "$VOL_ROOT/Install OpenMechanic.command"

cat > "$VOL_ROOT/Uninstall OpenMechanic.command" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${OPENMECHANIC_HOME:-$HOME/OpenMechanic}"
if [ -f "$TARGET_DIR/scripts/uninstall-mac-app.sh" ]; then
  bash "$TARGET_DIR/scripts/uninstall-mac-app.sh"
else
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
  bash "$SCRIPT_DIR/OpenMechanic/scripts/uninstall-mac-app.sh"
fi
read -r -p "Done! Press Enter to close this window..." _
EOF
chmod +x "$VOL_ROOT/Uninstall OpenMechanic.command"

cat > "$VOL_ROOT/MACOS-QUICKSTART.txt" <<'EOF'
OpenMechanic for macOS — Quick Start
====================================

Prerequisites:
  - macOS 12+
  - Node.js >= 22 (brew install node@22)
  - pnpm >= 10 (corepack enable pnpm)
  - PostgreSQL 17 (brew install postgresql@17 && brew services start postgresql@17)

1-Click Install:
  1. Double-click "Install OpenMechanic.command" (or right-click -> Open if Gatekeeper prompts).
  2. OpenMechanic will install dependencies, migrate PostgreSQL, seed the Genuine Motors
     (Novato, CA) demo database if empty, build production bundles, register LaunchAgent
     com.openmechanic.server, and install /Applications/OpenMechanic.app.

Default Local URL & Demo Logins:
  - Web App: http://localhost:3100
  - Service Advisor: advisor@shopa.local / demo1234
  - Technician Bay:  tech@shopa.local / demo1234

Uninstall (preserves database and .data):
  Double-click "Uninstall OpenMechanic.command".
EOF

rm -f "$DMG_PATH"
echo "==> Creating $DMG_PATH ..."
hdiutil create \
  -volname "OpenMechanic Installer" \
  -srcfolder "$VOL_ROOT" \
  -ov \
  -format UDZO \
  "$DMG_PATH" >/dev/null

ls -lh "$DMG_PATH"
echo "==> Built $DMG_PATH"
