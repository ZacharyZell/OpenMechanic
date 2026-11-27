#!/usr/bin/env bash
set -euo pipefail

PLIST_PATH="$HOME/Library/LaunchAgents/com.openmechanic.server.plist"

if [ -f "$PLIST_PATH" ]; then
  echo "==> Unloading LaunchAgent com.openmechanic.server ..."
  launchctl bootout "gui/$(id -u)/com.openmechanic.server" >/dev/null 2>&1 || \
    launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
  rm -f "$PLIST_PATH"
fi

for APP_PATH in "/Applications/OpenMechanic.app" "$HOME/Applications/OpenMechanic.app"; do
  if [ -d "$APP_PATH" ]; then
    echo "==> Removing $APP_PATH ..."
    rm -rf "$APP_PATH"
  fi
done

echo "==> OpenMechanic macOS app and LaunchAgent removed."
echo "    (Logs in ~/Library/Logs/OpenMechanic and Chrome profile in ~/Library/Application Support/OpenMechanic were preserved.)"
