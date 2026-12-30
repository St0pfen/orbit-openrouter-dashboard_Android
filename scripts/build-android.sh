#!/usr/bin/env bash
# Build, align, sign and verify the arm64-v8a release APK with the Android
# debug keystore (sideload/testing only, NOT for the Play Store).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/29.0.13846066}"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"

VERSION="$(sed -n 's/.*"version" *: *"\(.*\)".*/\1/p' "$ROOT/src-tauri/tauri.conf.json" | head -n 1)"
BUILD_TOOLS="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -n 1)"
KEYSTORE="${DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}"
OUT_DIR="$ROOT/dist"
OUT_APK="$OUT_DIR/orbit-${VERSION}-arm64-debugsigned.apk"

if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -v -keystore "$KEYSTORE" -storepass android \
    -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 \
    -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
fi

cd "$ROOT"
cargo tauri android build --apk --target aarch64

UNSIGNED="$(find "$ROOT/src-tauri/gen/android/app/build/outputs/apk" \
  -name '*-unsigned.apk' -print | sort | tail -n 1)"
if [ -z "$UNSIGNED" ]; then
  echo "error: no unsigned APK found under src-tauri/gen/android/app/build/outputs/apk" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
ALIGNED="$OUT_DIR/orbit-${VERSION}-arm64-aligned.apk"
rm -f "$ALIGNED" "$OUT_APK"

"$BUILD_TOOLS/zipalign" -p 4 "$UNSIGNED" "$ALIGNED"

"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android \
  --out "$OUT_APK" "$ALIGNED"
rm -f "$ALIGNED"

"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK"

echo "Signed APK: $OUT_APK"
