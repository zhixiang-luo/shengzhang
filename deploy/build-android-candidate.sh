#!/usr/bin/env bash
# Produce an isolated, local ARM64 test APK. Never sign with production credentials.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ref="$(git rev-parse --verify "${1:-HEAD}^{tree}")"
: "${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK}"
build_tools="$ANDROID_HOME/build-tools/${ANDROID_BUILD_TOOLS:-36.0.0}"
test -x "$build_tools/apksigner" && test -x "$build_tools/aapt" || exit 2

work="$(mktemp -d "${TMPDIR:-/tmp}/shengzhang-android.XXXXXXXX")"
echo "tree=$ref work=$work"
git archive "$ref" | tar -xf - -C "$work"
output="$PWD/测试包"
cd "$work"
version="$(node -p "require('./package.json').version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
node -e "const v=require('./package.json').version; if (v!==require('./apps/mobile/package.json').version || v!==require('./apps/mobile/app.json').expo.version) throw Error('Version mismatch')"
test ! -d apps/mobile/android && test ! -f .env && test ! -f apps/mobile/.env || exit 3

export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 NODE_ENV=production
export SHENGZHANG_LOCAL_ANDROID_PACKAGE="com.shengzhang.ledger.rc${version//./}"
export EXPO_PUBLIC_API_BASE_URL=https://bigai.xin
unset ALLOW_CLEARTEXT_API
echo "Node $(node --version), pnpm $(pnpm --version), test package $SHENGZHANG_LOCAL_ANDROID_PACKAGE"
pnpm install --prod=false --frozen-lockfile --prefer-offline
pnpm --filter @shengzhang/mobile exec expo prebuild --platform android --no-install
cd apps/mobile/android
grep -Fq "applicationId '$SHENGZHANG_LOCAL_ANDROID_PACKAGE'" app/build.gradle
./gradlew --no-daemon --max-workers=3 -PreactNativeArchitectures=arm64-v8a \
  :app:assembleRelease :shengzhang-screen-capture:testReleaseUnitTest

apk=app/build/outputs/apk/release/app-release.apk
"$build_tools/apksigner" verify --print-certs "$apk" > "$work/cert.txt"
"$build_tools/aapt" dump badging "$apk" > "$work/badging.txt"
grep -F "package: name='$SHENGZHANG_LOCAL_ANDROID_PACKAGE'" "$work/badging.txt" | grep -F "versionName='$version'"
grep -F "native-code: 'arm64-v8a'" "$work/badging.txt"
dir="$output/$version内测/${ref:0:12}"
mkdir -p "$dir"
file="shengzhang-$version-arm64-test.apk"
test ! -e "$dir/$file" || { echo "Refusing to replace existing APK" >&2; exit 4; }
cp "$apk" "$dir/$file"
cd "$dir"
shasum -a 256 "$file" | tee "$file.sha256"
{
  echo "tree=$ref"
  grep -E '^(package:|sdkVersion:|native-code:)' "$work/badging.txt"
  grep -F 'certificate SHA-256 digest:' "$work/cert.txt"
  cat "$file.sha256"
} > manifest.txt
echo "APK=$dir/$file"
