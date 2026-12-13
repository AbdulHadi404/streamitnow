#!/bin/sh
# Builds dist/StreamItNow-android.apk, ready to install on an Android phone.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../android"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
[ -n "${JAVA_HOME:-}" ] || export JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || echo /opt/homebrew/opt/openjdk@21)"
echo "sdk.dir=$ANDROID_HOME" > local.properties

"$here/build-engine.sh" android

# Signing key for this computer's builds. Keep it: an update must be signed with the same key to
# install over the previous version (otherwise uninstall first, which also removes pinned tabs).
[ -f local.keystore ] || keytool -genkeypair -keystore local.keystore -storepass streamitnow -keypass streamitnow \
  -alias streamitnow -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=StreamItNow" >/dev/null

./gradlew --quiet assembleRelease
mkdir -p ../../dist
cp app/build/outputs/apk/release/app-release.apk ../../dist/StreamItNow-android.apk
echo "dist/StreamItNow-android.apk"
