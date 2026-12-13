#!/usr/bin/env bash
# Requires an isolated, already running emulator and both debug APKs built with
# -PlindoAppIdSuffix=.restartlab -I scripts/fixtures/p1/espresso.gradle.
set -euo pipefail
serial=${ANDROID_SERIAL:?Set ANDROID_SERIAL to an isolated test emulator}
app=do_.linux.lindo.restartlab
[[ "$serial" =~ ^emulator-[0-9]+$ ]] && [[ "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]] ||
  { echo 'Only Android emulators are supported' >&2; exit 1; }
adb -s "$serial" shell pm list instrumentation | grep -F "$app.test/androidx.test.runner.AndroidJUnitRunner (target=$app)"
adb -s "$serial" shell pm clear "$app" | grep -F 'Success'
for phase in login restart remembered legacy missing restart logout signedOut; do
  echo "Testing $phase in a new process"
  adb -s "$serial" shell am force-stop "$app"
  output=$(adb -s "$serial" shell am instrument --no-window-animation -w \
      -e class 'do_.linux.lindo.CloudflareShieldSimulationInstrumentedTest#webLoginSurvivesProcessDeath' \
      -e restartStep "$phase" "$app.test/androidx.test.runner.AndroidJUnitRunner")
  printf '%s\n' "$output"
  grep -Fq 'OK (1 test)' <<<"$output"
done
