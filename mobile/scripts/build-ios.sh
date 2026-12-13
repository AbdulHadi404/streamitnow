#!/bin/sh
# Builds dist/StreamItNow-ios-unsigned.ipa. It is not signed: sign it with your Apple ID
# (AltStore, Sideloadly) or open mobile/ios/StreamItNow.xcworkspace in Xcode and run it on your phone.
# Needs Xcode, Go, XcodeGen and CocoaPods (brew install go xcodegen cocoapods).
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
export LANG="${LANG:-en_US.UTF-8}" # CocoaPods needs a UTF-8 locale

"$here/build-engine.sh" ios

cd "$here/../ios"
xcodegen generate --quiet
pod install --silent

build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
xcodebuild -quiet -workspace StreamItNow.xcworkspace -scheme StreamItNow -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$build/dd" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" build
mkdir -p "$build/ipa/Payload"
cp -R "$build/dd/Build/Products/Release-iphoneos/StreamItNow.app" "$build/ipa/Payload/"
mkdir -p ../../dist
rm -f ../../dist/StreamItNow-ios-unsigned.ipa
(cd "$build/ipa" && zip -qry "$here/../../dist/StreamItNow-ios-unsigned.ipa" Payload)
echo "dist/StreamItNow-ios-unsigned.ipa"
