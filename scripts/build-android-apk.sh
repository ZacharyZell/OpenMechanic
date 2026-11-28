#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/apps/android"

SERVER_URL="http://127.0.0.1:3000"
OUT_DIR="$ROOT_DIR/dist/android"
APK_NAME="openmechanic-v1.11.apk"

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --server-url <url>   Default OpenMechanic server URL embedded in BuildConfig (default: $SERVER_URL)
  --out-dir <dir>      Output directory for the signed APK (default: $OUT_DIR)
  --apk-name <name>    Output APK filename (default: $APK_NAME)
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --server-url)
      SERVER_URL="${2:-}"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="${2:-}"
      shift 2
      ;;
    --apk-name)
      APK_NAME="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# Validate server URL syntax
if [[ -z "$SERVER_URL" ]] || [[ ! "$SERVER_URL" =~ ^https?://[^[:space:]?#]+$ ]]; then
  echo "Error: --server-url must be a valid http:// or https:// root URL (got: '$SERVER_URL')." >&2
  exit 1
fi
SERVER_URL="${SERVER_URL%/}"

# Discover JDK 21
if [[ -z "${JAVA_HOME:-}" ]]; then
  if command -v /usr/libexec/java_home >/dev/null 2>&1; then
    JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"
  fi
fi
if [[ -z "${JAVA_HOME:-}" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
  for candidate in "$HOME"/Library/Java/JavaVirtualMachines/jdk-21*/Contents/Home /Library/Java/JavaVirtualMachines/jdk-21*/Contents/Home /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home; do
    if [[ -x "$candidate/bin/java" ]]; then
      JAVA_HOME="$candidate"
      break
    fi
  done
fi
if [[ -z "${JAVA_HOME:-}" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
  echo "Error: JDK 21 not found. Set JAVA_HOME to a JDK 21 installation." >&2
  exit 1
fi
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

if ! command -v keytool >/dev/null 2>&1; then
  echo "Error: keytool not found in $JAVA_HOME/bin." >&2
  exit 1
fi

# Discover Android SDK & build-tools
ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Library/Android/sdk}}"
if [[ ! -d "$ANDROID_SDK_ROOT/platforms/android-35" ]]; then
  echo "Error: Android SDK platform android-35 not found under '$ANDROID_SDK_ROOT'." >&2
  exit 1
fi
export ANDROID_SDK_ROOT
export ANDROID_HOME="$ANDROID_SDK_ROOT"

BUILD_TOOLS_DIR=""
for candidate in "$ANDROID_SDK_ROOT/build-tools"/35.* "$ANDROID_SDK_ROOT/build-tools"/*; do
  if [[ -x "$candidate/apksigner" ]] && [[ -x "$candidate/aapt2" ]]; then
    BUILD_TOOLS_DIR="$candidate"
    break
  fi
done
if [[ -z "$BUILD_TOOLS_DIR" ]]; then
  echo "Error: Android build-tools (apksigner + aapt2) not found under '$ANDROID_SDK_ROOT/build-tools'." >&2
  exit 1
fi
APKSIGNER="$BUILD_TOOLS_DIR/apksigner"
AAPT2="$BUILD_TOOLS_DIR/aapt2"

# Persistent external keystore management (strictly outside git repository)
KEYSTORE_DIR="$HOME/.openmechanic"
mkdir -p "$KEYSTORE_DIR"
chmod 700 "$KEYSTORE_DIR"

KEYSTORE_PATH="${OPENMECHANIC_KEYSTORE_PATH:-$KEYSTORE_DIR/android-release.keystore}"
CREDS_FILE="$KEYSTORE_DIR/keystore.properties"

if [[ ! -f "$KEYSTORE_PATH" ]]; then
  KEY_ALIAS="${OPENMECHANIC_KEY_ALIAS:-openmechanic}"
  KEYSTORE_PASSWORD="${OPENMECHANIC_KEYSTORE_PASSWORD:-$(openssl rand -hex 16)}"
  KEY_PASSWORD="${OPENMECHANIC_KEY_PASSWORD:-$KEYSTORE_PASSWORD}"

  umask 077
  cat > "$CREDS_FILE" <<EOF
OPENMECHANIC_KEYSTORE_PATH=$KEYSTORE_PATH
OPENMECHANIC_KEY_ALIAS=$KEY_ALIAS
OPENMECHANIC_KEYSTORE_PASSWORD=$KEYSTORE_PASSWORD
OPENMECHANIC_KEY_PASSWORD=$KEY_PASSWORD
EOF
  chmod 600 "$CREDS_FILE"

  echo "==> Generating persistent release keystore at $KEYSTORE_PATH ..."
  keytool -genkeypair -v \
    -keystore "$KEYSTORE_PATH" \
    -storetype PKCS12 \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -alias "$KEY_ALIAS" \
    -storepass "$KEYSTORE_PASSWORD" \
    -keypass "$KEY_PASSWORD" \
    -dname "CN=OpenMechanic, OU=Engineering, O=OpenMechanic, L=San Francisco, ST=CA, C=US" >/dev/null
else
  if [[ -f "$CREDS_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$CREDS_FILE"
  fi
  KEY_ALIAS="${OPENMECHANIC_KEY_ALIAS:-openmechanic}"
  KEYSTORE_PASSWORD="${OPENMECHANIC_KEYSTORE_PASSWORD:-}"
  KEY_PASSWORD="${OPENMECHANIC_KEY_PASSWORD:-$KEYSTORE_PASSWORD}"
  if [[ -z "$KEYSTORE_PASSWORD" ]] || [[ -z "$KEY_PASSWORD" ]]; then
    echo "Error: Existing keystore '$KEYSTORE_PATH' found, but credentials missing in env and '$CREDS_FILE'." >&2
    exit 1
  fi
  echo "==> Reusing existing release keystore at $KEYSTORE_PATH"
fi

echo "==> Building & testing OpenMechanic Android APK (server=$SERVER_URL) ..."
cd "$ANDROID_DIR"
./gradlew --no-daemon \
  testDebugUnitTest \
  assembleRelease \
  -POPENMECHANIC_SERVER_URL="$SERVER_URL" \
  -POPENMECHANIC_KEYSTORE_PATH="$KEYSTORE_PATH" \
  -POPENMECHANIC_KEYSTORE_PASSWORD="$KEYSTORE_PASSWORD" \
  -POPENMECHANIC_KEY_ALIAS="$KEY_ALIAS" \
  -POPENMECHANIC_KEY_PASSWORD="$KEY_PASSWORD"

BUILT_APK="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "$BUILT_APK" ]]; then
  echo "Error: Release APK not produced at '$BUILT_APK'." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR_ABS="$(cd "$OUT_DIR" && pwd)"
APK_OUT="$OUT_DIR_ABS/$APK_NAME"
cp "$BUILT_APK" "$APK_OUT"

echo "==> Verifying APK signature via apksigner ..."
"$APKSIGNER" verify --verbose --print-certs "$APK_OUT"

echo "==> Inspecting APK manifest via aapt2 dump badging ..."
BADGING="$("$AAPT2" dump badging "$APK_OUT")"
echo "$BADGING" | head -n 20

for expected in \
  "package: name='com.openmechanic.app'" \
  "minSdkVersion:'26'" \
  "targetSdkVersion:'35'" \
  "application-label:'OpenMechanic'" \
  "android.permission.INTERNET" \
  "android.permission.CAMERA"
do
  if ! grep -Fq "$expected" <<<"$BADGING"; then
    echo "Error: APK badging check missing expected entry: $expected" >&2
    exit 1
  fi
done

echo "==> SHA-256:"
shasum -a 256 "$APK_OUT"
echo "==> Release APK ready: $APK_OUT"
