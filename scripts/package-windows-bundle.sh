#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-/tmp/openmechanic-dist}"
ZIP_PATH="$OUT_DIR/OpenMechanic-Windows-installer.zip"

mkdir -p "$OUT_DIR"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

echo "==> Staging OpenMechanic Windows installer bundle..."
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
  "$ROOT_DIR/" "$STAGE_DIR/"

# Top-level PowerShell forwarders so both .\install-windows-app.ps1 and scripts\install-windows-app.ps1 work
cat > "$STAGE_DIR/install-windows-app.ps1" <<'EOF'
[CmdletBinding()]
param(
    [string]$PgHost = '127.0.0.1',
    [int]$PgPort = 5432,
    [string]$PgUser = $(if ($env:PGUSER) { $env:PGUSER } else { 'postgres' }),
    [switch]$SkipBuild,
    [switch]$NoLaunch
)
& (Join-Path $PSScriptRoot 'scripts\install-windows-app.ps1') @PSBoundParameters
exit $LASTEXITCODE
EOF

cat > "$STAGE_DIR/uninstall-windows-app.ps1" <<'EOF'
[CmdletBinding()]
param(
    [switch]$PurgeData,
    [string]$PgHost = '127.0.0.1',
    [int]$PgPort = 5432,
    [string]$PgUser = $(if ($env:PGUSER) { $env:PGUSER } else { 'postgres' })
)
& (Join-Path $PSScriptRoot 'scripts\uninstall-windows-app.ps1') @PSBoundParameters
exit $LASTEXITCODE
EOF

cat > "$STAGE_DIR/Install-OpenMechanic.cmd" <<'EOF'
@echo off
setlocal
echo ============================================================
echo   OpenMechanic Windows 10/11 Installer (V1.5 / v0.5.0)
echo ============================================================
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-windows-app.ps1" %*
if errorlevel 1 (
  echo.
  echo Installation failed with exit code %errorlevel%.
  pause
  exit /b %errorlevel%
)
echo.
pause
EOF

cat > "$STAGE_DIR/WINDOWS-QUICKSTART.txt" <<'EOF'
OpenMechanic for Windows 10/11 — Quick Start
============================================

Prerequisites:
  - Windows 10 or Windows 11 (PowerShell 5.1 or PowerShell 7+)
  - Node.js >= 22:     winget install OpenJS.NodeJS.LTS
  - pnpm >= 10:        corepack enable pnpm
  - PostgreSQL 17:     winget install PostgreSQL.PostgreSQL.17

1-Click Install:
  1. Extract this ZIP archive to a permanent folder (e.g. C:\OpenMechanic).
  2. Double-click Install-OpenMechanic.cmd
     (or run in PowerShell: powershell -ExecutionPolicy Bypass -File .\install-windows-app.ps1).
  3. If PostgreSQL prompts for a different user/password:
       $env:PGUSER = "postgres"
       $env:PGPASSWORD = "<your-password>"
       .\install-windows-app.ps1

What gets installed:
  - Windows Scheduled Task "OpenMechanicServer" running API (:4100) + Web PWA (:3100)
  - %LOCALAPPDATA%\OpenMechanic\start-openmechanic.cmd
  - Desktop and Start Menu shortcuts ("OpenMechanic.lnk") launching Edge/Chrome app mode

Default Local URL & Demo Logins:
  - Web App: http://localhost:3100
  - Service Advisor: advisor@shopa.local / demo1234
  - Technician Bay:  tech@shopa.local / demo1234

Uninstall (preserves PostgreSQL data by default):
  powershell -ExecutionPolicy Bypass -File .\uninstall-windows-app.ps1
  # Pass -PurgeData to also drop the 'openmechanic' database and delete .data\media.
EOF

rm -f "$ZIP_PATH"
echo "==> Packaging $ZIP_PATH ..."
if command -v zip >/dev/null 2>&1; then
  (cd "$STAGE_DIR" && zip -rq "$ZIP_PATH" .)
else
  python3 - "$STAGE_DIR" "$ZIP_PATH" <<'PY'
import os, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, _, files in os.walk(src):
        for f in files:
            full = os.path.join(root, f)
            zf.write(full, os.path.relpath(full, src))
PY
fi

ls -lh "$ZIP_PATH"
echo "==> Packaged $ZIP_PATH"
