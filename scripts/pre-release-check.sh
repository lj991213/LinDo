#!/usr/bin/env bash
# Lindo one-command local pre-release acceptance gate.
# Usage:
#   scripts/pre-release-check.sh                      # Full local acceptance suite
#   scripts/pre-release-check.sh --quick                    # Faster targeted Compose UI suite
#   scripts/pre-release-check.sh --with-desktop-screenshots # Also capture Retina desktop UI screenshots via Chrome
#   scripts/pre-release-check.sh --with-linux-webkit        # Also run Ubuntu 26.04 WebKitGTK Docker tests
#   scripts/pre-release-check.sh --with-android-smoke       # Also run adb UIAutomator smoke on connected device
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
QUICK_MODE=false
WITH_DESKTOP_SCREENSHOTS=false
WITH_LINUX_WEBKIT=false
WITH_ANDROID_SMOKE=false
ANDROID_DEVICE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --quick)
      QUICK_MODE=true
      shift
      ;;
    --with-desktop-screenshots)
      WITH_DESKTOP_SCREENSHOTS=true
      shift
      ;;
    --with-linux-webkit)
      WITH_LINUX_WEBKIT=true
      shift
      ;;
    --with-android-smoke)
      WITH_ANDROID_SMOKE=true
      if [[ $# -ge 2 && "$2" != --* ]]; then
        ANDROID_DEVICE="$2"
        shift
      fi
      shift
      ;;
    -h|--help)
      sed -n '2,8p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

# Auto-discover common macOS / Linux toolchains without requiring interactive shell rc.
if [[ -d "$HOME/.cargo/bin" ]]; then
  export PATH="$HOME/.cargo/bin:$PATH"
fi
if ! command -v node >/dev/null 2>&1 && [[ -d "$HOME/.nvm/versions/node" ]]; then
  LATEST_NODE_BIN="$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n1 || true)"
  if [[ -n "$LATEST_NODE_BIN" ]]; then
    export PATH="$LATEST_NODE_BIN:$PATH"
  fi
fi
if ! command -v cmake >/dev/null 2>&1; then
  for sdk_dir in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if [[ -n "$sdk_dir" && -d "$sdk_dir/cmake" ]]; then
      LATEST_CMAKE_BIN="$(ls -1d "$sdk_dir/cmake"/*/bin 2>/dev/null | sort -V | tail -n1 || true)"
      if [[ -n "$LATEST_CMAKE_BIN" ]]; then
        export PATH="$LATEST_CMAKE_BIN:$PATH"
        break
      fi
    fi
  done
fi

# Gradle needs a JDK even in non-interactive shells: default to Android Studio's bundled JBR on macOS.
if [[ -z "${JAVA_HOME:-}" && -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
fi

RESULTS=()
FAILED=0

run_gate() {
  local label="$1"
  shift
  local start_ts
  start_ts=$(date +%s)
  echo ""
  echo "================================================================"
  echo "[GATE] $label"
  echo "================================================================"
  if "$@"; then
    local elapsed=$(( $(date +%s) - start_ts ))
    RESULTS+=("PASS  | ${elapsed}s | $label")
  else
    local elapsed=$(( $(date +%s) - start_ts ))
    RESULTS+=("FAIL  | ${elapsed}s | $label")
    FAILED=1
  fi
}

check_manifest_versions() {
  cd "$ROOT_DIR"
  local pkg_ver tauri_ver cargo_ver diag_ver gradle_ver gradle_code kt_ver kt_code
  pkg_ver=$(python3 -c "import json; print(json.load(open('desktop-tauri/package.json'))['version'])")
  tauri_ver=$(python3 -c "import json; print(json.load(open('desktop-tauri/src-tauri/tauri.conf.json'))['version'])")
  cargo_ver=$(grep -E '^version = "' desktop-tauri/src-tauri/Cargo.toml | head -n1 | sed -E 's/.*"([^"]+)".*/\1/')
  diag_ver=$(grep -E 'DESKTOP_APP_VERSION = "' desktop-tauri/src/lib/diagnostics.ts | head -n1 | sed -E 's/.*"([^"]+)".*/\1/')
  gradle_ver=$(grep -E 'versionName = "' composeApp/build.gradle.kts | head -n1 | sed -E 's/.*"([^"]+)".*/\1/')
  gradle_code=$(grep -E 'versionCode = ' composeApp/build.gradle.kts | head -n1 | sed -E 's/.*= *([0-9]+).*/\1/')
  kt_ver=$(grep -E 'DEFAULT_APP_VERSION_NAME: String = "' composeApp/src/commonMain/kotlin/do_/linux/lindo/core/diagnostics/LinDoDiagnosticLogger.kt | head -n1 | sed -E 's/.*"([^"]+)".*/\1/')
  kt_code=$(grep -E 'DEFAULT_APP_BUILD: Int = ' composeApp/src/commonMain/kotlin/do_/linux/lindo/core/diagnostics/LinDoDiagnosticLogger.kt | head -n1 | sed -E 's/.*= *([0-9]+).*/\1/')
  echo "Manifest versions: pkg=$pkg_ver tauri=$tauri_ver cargo=$cargo_ver diag=$diag_ver gradle=$gradle_ver(code=$gradle_code) kt=$kt_ver(code=$kt_code)"
  for v in "$tauri_ver" "$cargo_ver" "$diag_ver" "$gradle_ver" "$kt_ver"; do
    if [[ "$v" != "$pkg_ver" ]]; then
      echo "ERROR: Version mismatch across manifests ($v != $pkg_ver)" >&2
      return 1
    fi
  done
  if [[ "$gradle_code" != "$kt_code" ]]; then
    echo "ERROR: Android versionCode ($gradle_code) != DEFAULT_APP_BUILD ($kt_code)" >&2
    return 1
  fi
}

# run_gate calls these inside `if`, which disables `set -e`: chain every step with `|| return 1`.
check_desktop_frontend() {
  cd "$ROOT_DIR/desktop-tauri" || return 1
  ./node_modules/.bin/tsc --noEmit || return 1
  ./node_modules/.bin/vite build || return 1
  ./node_modules/.bin/vitest run --maxWorkers 2 --testTimeout 15000 || return 1
}

check_linux_webkit_scripts() {
  cd "$ROOT_DIR" || return 1
  node --test \
    scripts/test-android-webview-bridge.mjs \
    scripts/test-desktop-webview-bridge.mjs \
    scripts/test-passive-session-expiry.mjs \
    scripts/test-web-verification-probe.mjs \
    scripts/test-web-login-session-probe.mjs || return 1
  bash -n scripts/test-linux-webkit.sh || return 1
  python3 -m py_compile scripts/fixtures/linux-webkit/run.py || return 1
  node --check scripts/fixtures/linux-webkit/journey.js || return 1
  node --check scripts/capture-desktop-ui-screenshots.mjs || return 1
}

check_desktop_rust() {
  cd "$ROOT_DIR/desktop-tauri/src-tauri"
  cargo test --locked --lib
}

check_native_ech_rust() {
  cd "$ROOT_DIR/native-ech"
  cargo test --locked
}

check_android_unit() {
  cd "$ROOT_DIR"
  ./gradlew :composeApp:testDebugUnitTest --console=plain
}

check_compose_ui_e2e() {
  cd "$ROOT_DIR"
  if [[ "$QUICK_MODE" == "true" ]]; then
    ./gradlew :composeApp:desktopTest \
      --tests "do_.linux.lindo.TopicLastViewedFloorStoreTest" \
      --tests "do_.linux.lindo.EchRecoveryAndWebViewPolicyTest" \
      --tests "do_.linux.lindo.ui.TopicResumeFloorUiRegressionTest" \
      --tests "do_.linux.lindo.ui.VerificationModalLoginLayoutTest" \
      --tests "do_.linux.lindo.ui.NotificationJumpAndSessionExpiryTest" \
      --tests "do_.linux.lindo.ui.CommunityCustomizationTest" \
      --tests "do_.linux.lindo.ui.ComposerFormValidationTest" \
      --tests "do_.linux.lindo.ui.AccountSettingsRegressionTest" \
      --console=plain
  else
    ./gradlew :composeApp:desktopTest --console=plain
  fi
}

run_gate "Cross-platform manifest version consistency" check_manifest_versions
run_gate "Desktop TypeScript + Vite build + full Vitest suite" check_desktop_frontend
run_gate "Linux WebKitGTK harness syntax checks" check_linux_webkit_scripts
run_gate "Desktop Rust unit tests (cargo test --locked --lib)" check_desktop_rust
run_gate "native-ech Rust gateway tests (cargo test --locked)" check_native_ech_rust
run_gate "Android Debug JVM unit tests (:composeApp:testDebugUnitTest)" check_android_unit
run_gate "Android JVM 64KB & DEX D8 register truncation static check" python3 "$ROOT_DIR/scripts/verify_android_bytecode.py"
run_gate "Compose UI E2E regressions (:composeApp:desktopTest)" check_compose_ui_e2e

if [[ "$WITH_DESKTOP_SCREENSHOTS" == "true" ]]; then
  run_gate "Desktop UI Retina screenshots (Chrome CDP)" node "$ROOT_DIR/scripts/capture-desktop-ui-screenshots.mjs"
fi

if [[ "$WITH_LINUX_WEBKIT" == "true" ]]; then
  run_gate "Real Ubuntu 26.04 WebKitGTK Docker regression" "$ROOT_DIR/scripts/test-linux-webkit.sh"
fi

if [[ "$WITH_ANDROID_SMOKE" == "true" ]]; then
  if [[ -n "$ANDROID_DEVICE" ]]; then
    run_gate "Android real-device UIAutomator smoke ($ANDROID_DEVICE)" python3 "$ROOT_DIR/scripts/android-ui-smoke.py" --device "$ANDROID_DEVICE"
  else
    run_gate "Android real-device UIAutomator smoke" python3 "$ROOT_DIR/scripts/android-ui-smoke.py"
  fi
fi

echo ""
echo "================================================================"
echo "Lindo Pre-Release Acceptance Summary"
echo "================================================================"
for row in "${RESULTS[@]}"; do
  echo "  $row"
done
echo "================================================================"

if [[ "$FAILED" -ne 0 ]]; then
  echo "RESULT: FAILED — fix the failed gates before tagging a release." >&2
  exit 1
fi
echo "RESULT: ALL GATES PASSED — safe to cut release."
