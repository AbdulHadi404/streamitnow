#!/bin/sh
# Builds the phone engine (mobile/engine) for Android (engine.aar) and/or iOS (Engine.xcframework).
# Usage: mobile/scripts/build-engine.sh [android|ios|all]
set -eu
cd "$(dirname "$0")/../engine"
target=${1:-all}
tags=nowebtorrent,disable_libutp,nosqlite
export PATH="$PATH:$(go env GOPATH)/bin"
command -v gomobile >/dev/null || go install golang.org/x/mobile/cmd/gomobile@latest golang.org/x/mobile/cmd/gobind@latest

# The pages are embedded in the engine.
rm -rf web
cp -R ../../public web

if [ "$target" = android ] || [ "$target" = all ]; then
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1)}"
  mkdir -p ../android/app/libs
  gomobile bind -target=android/arm64,android/amd64 -androidapi 24 -tags "$tags" -ldflags "-s -w" -trimpath \
    -javapkg app.streamitnow -o ../android/app/libs/engine.aar .
  rm -f ../android/app/libs/engine-sources.jar
fi
if [ "$target" = ios ] || [ "$target" = all ]; then
  rm -rf ../ios/Engine.xcframework
  gomobile bind -target=ios,iossimulator -iosversion 15.0 -tags "$tags" -ldflags "-s -w" -trimpath \
    -o ../ios/Engine.xcframework .
fi
