#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ICON_SRC="$ROOT_DIR/apps/web/public/icons/icon-512.png"

if [ ! -f "$ICON_SRC" ]; then
  echo "Error: Missing source icon at $ICON_SRC" >&2
  exit 1
fi

if [ -w "/Applications" ]; then
  APP_DIR="/Applications/OpenMechanic.app"
else
  mkdir -p "$HOME/Applications"
  APP_DIR="$HOME/Applications/OpenMechanic.app"
fi

echo "==> Building $APP_DIR ..."
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

TMP_ICONSET_PARENT="$(mktemp -d)"
ICONSET_DIR="$TMP_ICONSET_PARENT/AppIcon.iconset"
mkdir -p "$ICONSET_DIR"
trap 'rm -rf "$TMP_ICONSET_PARENT"' EXIT

/usr/bin/sips -z 16 16     "$ICON_SRC" --out "$ICONSET_DIR/icon_16x16.png" >/dev/null
/usr/bin/sips -z 32 32     "$ICON_SRC" --out "$ICONSET_DIR/icon_16x16@2x.png" >/dev/null
/usr/bin/sips -z 32 32     "$ICON_SRC" --out "$ICONSET_DIR/icon_32x32.png" >/dev/null
/usr/bin/sips -z 64 64     "$ICON_SRC" --out "$ICONSET_DIR/icon_32x32@2x.png" >/dev/null
/usr/bin/sips -z 128 128   "$ICON_SRC" --out "$ICONSET_DIR/icon_128x128.png" >/dev/null
/usr/bin/sips -z 256 256   "$ICON_SRC" --out "$ICONSET_DIR/icon_128x128@2x.png" >/dev/null
/usr/bin/sips -z 256 256   "$ICON_SRC" --out "$ICONSET_DIR/icon_256x256.png" >/dev/null
/usr/bin/sips -z 512 512   "$ICON_SRC" --out "$ICONSET_DIR/icon_256x256@2x.png" >/dev/null
/usr/bin/sips -z 512 512   "$ICON_SRC" --out "$ICONSET_DIR/icon_512x512.png" >/dev/null
cp "$ICON_SRC" "$ICONSET_DIR/icon_512x512@2x.png"

/usr/bin/iconutil -c icns "$ICONSET_DIR" -o "$APP_DIR/Contents/Resources/AppIcon.icns"

cat > "$APP_DIR/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>OpenMechanic</string>
  <key>CFBundleExecutable</key>
  <string>OpenMechanic</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>org.openmechanic.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>OpenMechanic</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

cat > "$APP_DIR/Contents/MacOS/OpenMechanic" <<EOF
#!/usr/bin/env bash
set -euo pipefail

export PATH="\$HOME/.local/node22/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\${PATH:-}"
ROOT_DIR="$ROOT_DIR"
LOG_DIR="\$HOME/Library/Logs/OpenMechanic"
mkdir -p "\$LOG_DIR"

HEALTH_URL="http://127.0.0.1:3100/api/v1/health"

if ! curl -sf --max-time 2 "\$HEALTH_URL" >/dev/null 2>&1; then
  if command -v launchctl >/dev/null 2>&1 && [ -f "\$HOME/Library/LaunchAgents/com.openmechanic.server.plist" ]; then
    launchctl kickstart -k "gui/\$(id -u)/com.openmechanic.server" >/dev/null 2>&1 || \\
      launchctl load -w "\$HOME/Library/LaunchAgents/com.openmechanic.server.plist" >/dev/null 2>&1 || true
  fi

  if ! curl -sf --max-time 2 "\$HEALTH_URL" >/dev/null 2>&1; then
    if ! pgrep -f "\$ROOT_DIR/scripts/start-mac.sh" >/dev/null 2>&1; then
      nohup /bin/bash "\$ROOT_DIR/scripts/start-mac.sh" >> "\$LOG_DIR/launcher.log" 2>&1 &
    fi
  fi

  for _ in \$(seq 1 30); do
    if curl -sf --max-time 2 "\$HEALTH_URL" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
fi

CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ -x "\$CHROME_BIN" ]; then
  PROFILE_DIR="\$HOME/Library/Application Support/OpenMechanic/chrome-profile"
  mkdir -p "\$PROFILE_DIR"
  nohup "\$CHROME_BIN" --app=http://localhost:3100 --user-data-dir="\$PROFILE_DIR" >/dev/null 2>&1 &
else
  open -a Safari "http://localhost:3100"
fi
EOF
chmod +x "$APP_DIR/Contents/MacOS/OpenMechanic"

echo "==> Installing LaunchAgent com.openmechanic.server ..."
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$HOME/Library/Logs/OpenMechanic"
PLIST_PATH="$LAUNCH_AGENTS_DIR/com.openmechanic.server.plist"
mkdir -p "$LAUNCH_AGENTS_DIR" "$LOG_DIR"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.openmechanic.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$ROOT_DIR/scripts/start-mac.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$HOME</string>
    <key>PATH</key>
    <string>$HOME/.local/node22/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/stderr.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/com.openmechanic.server" >/dev/null 2>&1 || \
  launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || \
  launchctl load -w "$PLIST_PATH"

echo "==> Ad-hoc code signing $APP_DIR ..."
codesign --force --deep --sign - "$APP_DIR"

echo "==> Installed $APP_DIR and loaded LaunchAgent com.openmechanic.server"
