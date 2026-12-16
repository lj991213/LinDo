#!/usr/bin/env bash
# Offline, macOS 14+. Each phase starts in a new process with the same disposable WebKit profile.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
profile=$(uuidgen)
contents="$scratch/Fixture.app/Contents"
fixture="$contents/MacOS/fixture"
mkdir -p "$contents/MacOS"
cat >"$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>fixture</string>
  <key>CFBundleIdentifier</key><string>do.linux.lindo.upgrade-fixture</string>
  <key>CFBundleShortVersionString</key><string>1.1.65</string>
  <key>CFBundleVersion</key><string>1165.20261216.1230</string>
</dict></plist>
PLIST
cleanup() {
  if [[ -x "$fixture" ]]; then "$fixture" "$profile" dispose; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
xcrun clang -fobjc-arc -Wno-deprecated-declarations -Wno-nullability-completeness \
  scripts/fixtures/macos/upgrade-cookies.m \
  -framework Cocoa -framework WebKit -framework Security -framework Network -framework CFNetwork \
  -framework SystemConfiguration -o "$fixture"
for phase in seed upgrade restart account; do
  "$fixture" "$profile" "$phase"
done
