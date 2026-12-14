#!/usr/bin/env bash
# Lindo everyday fast verification (~20 s - 2 min depending on scope). Use this for routine edits and `dl` preview builds.
# The slow full gate (`scripts/pre-release-check.sh`) is only for formal Beta / Release tags.
#
# Usage:
#   scripts/fast-verify.sh                                  # Desktop TS + Rust, Android unit tests, bytecode gate
#   scripts/fast-verify.sh --desktop-ts-only                # tsc --noEmit + vitest only (~20 s)
#   scripts/fast-verify.sh --desktop-only                   # Desktop TS + Desktop Rust
#   scripts/fast-verify.sh --compose-only                   # testDebugUnitTest (+ --ui-tests) + bytecode gate
#   scripts/fast-verify.sh --compose-only --ui-tests PinnedTopicsAndFeedbackUiTest,LotteryReplyCostUiTest
#   scripts/fast-verify.sh --apk path/to/app.apk            # also D8 register-truncation scan of that APK
#   scripts/fast-verify.sh --with-vite-build                # also run `vite build` in the Desktop TS gate
#   scripts/fast-verify.sh --fresh                          # force Gradle test tasks to really execute (--rerun)
#
# Gradle build caching is on, so a Compose test task whose inputs did not change is restored
# FROM-CACHE / UP-TO-DATE in ~1 s. Each [junit] line says which happened; when the sources changed the
# tests really run (testDebugUnitTest ~100 s for ~470 tests). Use --fresh to force execution anyway.
#
# --ui-tests only ever runs the named Compose Desktop UI test classes (simple names or patterns);
# it NEVER runs the unfiltered 90-suite :composeApp:desktopTest.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RUN_DESKTOP_TS=true
RUN_DESKTOP_RUST=true
RUN_COMPOSE=true
WITH_VITE_BUILD=false
FRESH=false
UI_TESTS=""
APK_PATH=""

set_scope() {
  RUN_DESKTOP_TS=false
  RUN_DESKTOP_RUST=false
  RUN_COMPOSE=false
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --desktop-ts-only)
      set_scope
      RUN_DESKTOP_TS=true
      shift
      ;;
    --desktop-only)
      set_scope
      RUN_DESKTOP_TS=true
      RUN_DESKTOP_RUST=true
      shift
      ;;
    --compose-only)
      set_scope
      RUN_COMPOSE=true
      shift
      ;;
    --ui-tests)
      if [[ $# -lt 2 || "$2" == --* ]]; then
        echo "--ui-tests requires a comma-separated list of test class names/patterns" >&2
        exit 2
      fi
      UI_TESTS="$2"
      shift 2
      ;;
    --apk)
      if [[ $# -lt 2 || "$2" == --* ]]; then
        echo "--apk requires a path" >&2
        exit 2
      fi
      APK_PATH="$2"
      shift 2
      ;;
    --with-vite-build)
      WITH_VITE_BUILD=true
      shift
      ;;
    --fresh)
      FRESH=true
      shift
      ;;
    -h|--help)
      sed -n '2,22p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1 (see --help)" >&2
      exit 2
      ;;
  esac
done

if [[ -n "$UI_TESTS" && "$RUN_COMPOSE" != "true" ]]; then
  echo "NOTE: --ui-tests is ignored because the Compose gates are not selected." >&2
  UI_TESTS=""
fi

# ---- toolchain auto-discovery (works in non-interactive shells) -------------------------------
if [[ -d "$HOME/.cargo/bin" ]]; then
  export PATH="$HOME/.cargo/bin:$PATH"
fi
if [[ -d "$HOME/.nvm/versions/node" ]]; then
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
if [[ -z "${JAVA_HOME:-}" && -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
fi
GRADLE_JVM_ARGS=()
if [[ -n "${JAVA_HOME:-}" ]]; then
  GRADLE_JVM_ARGS=(-Porg.gradle.java.installations.fromEnv=JAVA_HOME)
fi

# ---- gate runner ------------------------------------------------------------------------------
RESULTS=()
FAILED=0
TOTAL_START=$(date +%s)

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
    RESULTS+=("PASS  | $(( $(date +%s) - start_ts ))s | $label")
  else
    RESULTS+=("FAIL  | $(( $(date +%s) - start_ts ))s | $label")
    FAILED=1
  fi
}

# Never let two Gradle invocations overlap (sibling agents, parallel tool calls): they corrupt each other.
GRADLE_LOCK_DIR="${TMPDIR:-/tmp}/lindo-gradle.lock"
acquire_gradle_lock() {
  local waited=0
  while ! mkdir "$GRADLE_LOCK_DIR" 2>/dev/null; do
    local holder
    holder="$(cat "$GRADLE_LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$holder" ]] && ! kill -0 "$holder" 2>/dev/null; then
      rm -rf "$GRADLE_LOCK_DIR"   # stale lock from a crashed run
      continue
    fi
    if (( waited == 0 )); then
      echo "Another fast-verify Gradle run (pid ${holder:-?}) is active; waiting for it (never run Gradle concurrently)..."
    fi
    sleep 3
    waited=$(( waited + 3 ))
    if (( waited >= 900 )); then
      echo "ERROR: timed out waiting for the Gradle lock at $GRADLE_LOCK_DIR" >&2
      return 1
    fi
  done
  echo $$ > "$GRADLE_LOCK_DIR/pid"
}
release_gradle_lock() {
  if [[ -f "$GRADLE_LOCK_DIR/pid" && "$(cat "$GRADLE_LOCK_DIR/pid" 2>/dev/null)" == "$$" ]]; then
    rm -rf "$GRADLE_LOCK_DIR"
  fi
}
trap release_gradle_lock EXIT

# NOTE: run_gate calls these functions inside `if`, which disables `set -e`. Every step therefore needs an
# explicit `|| return`, and the function's own exit status must be the real verdict (never a trailing `rm`).
check_desktop_ts() {
  cd "$ROOT_DIR/desktop-tauri" || return 1
  ./node_modules/.bin/tsc --noEmit || return 1
  if [[ "$WITH_VITE_BUILD" == "true" ]]; then
    ./node_modules/.bin/vite build || return 1
  fi
  ./node_modules/.bin/vitest run --maxWorkers 2 --testTimeout 15000 || return 1
}

check_desktop_rust() {
  cd "$ROOT_DIR/desktop-tauri/src-tauri" || return 1
  cargo test --locked --lib || return 1
}

# Print exact totals from the JUnit XML a Gradle test task just wrote (fresh counts, never cached ones).
summarize_junit() {
  python3 - "$1" "$2" "${3:-executed}" <<'PYJUNIT'
import glob, sys, xml.etree.ElementTree as ET
label, pattern, how = sys.argv[1], sys.argv[2], sys.argv[3]
files = sorted(glob.glob(pattern))
t = f = e = k = 0
for path in files:
    root = ET.parse(path).getroot()
    t += int(root.get("tests", 0)); f += int(root.get("failures", 0))
    e += int(root.get("errors", 0)); k += int(root.get("skipped", 0))
print("[junit] %s: %d suites, %d tests, %d passed, %d failures, %d errors, %d skipped  [%s]" % (
    label, len(files), t, t - f - e - k, f, e, k, how))
sys.exit(1 if (f or e or not files) else 0)
PYJUNIT
}

# How did Gradle treat a task? -> executed | FROM-CACHE | UP-TO-DATE  (read from the captured Gradle output)
task_status() {
  local line
  line="$(grep -E "^> Task $2( |$)" "$1" | tail -n1 || true)"
  case "$line" in
    *FROM-CACHE*) echo "FROM-CACHE: same inputs as an earlier run, not re-executed" ;;
    *UP-TO-DATE*) echo "UP-TO-DATE: not re-executed" ;;
    *) echo "executed" ;;
  esac
}

check_android_unit() {
  cd "$ROOT_DIR" || return 1
  local log rc=0 rerun=()
  log="$(mktemp "${TMPDIR:-/tmp}/lindo-unit.XXXXXX")"
  if [[ "$FRESH" == "true" ]]; then rerun=(--rerun); fi
  ./gradlew ${GRADLE_JVM_ARGS[@]+"${GRADLE_JVM_ARGS[@]}"} :composeApp:testDebugUnitTest ${rerun[@]+"${rerun[@]}"} --console=plain 2>&1 | tee "$log" || rc=$?
  summarize_junit "testDebugUnitTest" "$ROOT_DIR/composeApp/build/test-results/testDebugUnitTest/*.xml" \
    "$(task_status "$log" ":composeApp:testDebugUnitTest")" || rc=$?
  rm -f "$log"
  return $rc
}

check_compose_ui_tests() {
  cd "$ROOT_DIR" || return 1
  local args=()
  local parts=()
  local pattern
  IFS=',' read -ra parts <<< "$UI_TESTS"
  for pattern in "${parts[@]}"; do
    pattern="${pattern//[[:space:]]/}"
    [[ -z "$pattern" ]] && continue
    if [[ "$pattern" != *.* && "$pattern" != *"*"* ]]; then
      pattern="*.$pattern"   # bare class name -> match in any package
    fi
    args+=(--tests "$pattern")
  done
  if [[ ${#args[@]} -eq 0 ]]; then
    echo "ERROR: --ui-tests produced no test patterns" >&2
    return 1
  fi
  local log rc=0 rerun=()
  log="$(mktemp "${TMPDIR:-/tmp}/lindo-ui.XXXXXX")"
  if [[ "$FRESH" == "true" ]]; then rerun=(--rerun); fi
  # clean results first so only the targeted classes are counted (and stale XML can never mask a failure)
  ./gradlew ${GRADLE_JVM_ARGS[@]+"${GRADLE_JVM_ARGS[@]}"} :composeApp:cleanDesktopTest --console=plain >/dev/null 2>&1 || true
  ./gradlew ${GRADLE_JVM_ARGS[@]+"${GRADLE_JVM_ARGS[@]}"} :composeApp:desktopTest ${rerun[@]+"${rerun[@]}"} "${args[@]}" --console=plain 2>&1 | tee "$log" || rc=$?
  summarize_junit "desktopTest (targeted: $UI_TESTS)" "$ROOT_DIR/composeApp/build/test-results/desktopTest/*.xml" \
    "$(task_status "$log" ":composeApp:desktopTest")" || rc=$?
  rm -f "$log"
  return $rc
}

check_jvm_bytecode() {
  cd "$ROOT_DIR" || return 1
  python3 scripts/verify_android_bytecode.py --skip-dex || return 1
}

check_dex_bytecode() {
  cd "$ROOT_DIR" || return 1
  local target_apk="$APK_PATH"
  if [[ -z "$target_apk" && -f "$ROOT_DIR/composeApp/build/outputs/apk/release/composeApp-release.apk" ]]; then
    target_apk="$ROOT_DIR/composeApp/build/outputs/apk/release/composeApp-release.apk"
  fi
  python3 scripts/verify_android_bytecode.py --skip-jvm --require-apk --apk "$target_apk" || return 1
}

if [[ "$RUN_DESKTOP_TS" == "true" ]]; then
  run_gate "Desktop TypeScript (tsc --noEmit) + Vitest" check_desktop_ts
fi
if [[ "$RUN_DESKTOP_RUST" == "true" ]]; then
  run_gate "Desktop Rust unit tests (cargo test --locked --lib)" check_desktop_rust
fi
if [[ "$RUN_COMPOSE" == "true" ]]; then
  if acquire_gradle_lock; then
    run_gate "Android JVM unit tests (:composeApp:testDebugUnitTest)" check_android_unit
    if [[ -n "$UI_TESTS" ]]; then
      run_gate "Targeted Compose UI tests (:composeApp:desktopTest --tests $UI_TESTS)" check_compose_ui_tests
    fi
    release_gradle_lock
  else
    RESULTS+=("FAIL  | 0s | Gradle lock (another Gradle run did not finish)")
    FAILED=1
  fi
  run_gate "Android JVM 64KB bytecode check" check_jvm_bytecode
  if [[ -n "$APK_PATH" || -f "$ROOT_DIR/composeApp/build/outputs/apk/release/composeApp-release.apk" ]]; then
    run_gate "Android APK DEX D8 register truncation scan" check_dex_bytecode
  else
    RESULTS+=("SKIP  | 0s | Android APK DEX D8 register scan (no APK — pass --apk for release candidate)")
  fi
fi

echo ""
echo "================================================================"
echo "Lindo Fast Verification Summary  (total $(( $(date +%s) - TOTAL_START ))s)"
echo "================================================================"
if [[ ${#RESULTS[@]} -gt 0 ]]; then
  for row in "${RESULTS[@]}"; do
    echo "  $row"
  done
fi
echo "================================================================"
if [[ "$FAILED" -ne 0 ]]; then
  echo "RESULT: FAILED - fix the failed gates above." >&2
  exit 1
fi
echo "RESULT: ALL FAST GATES PASSED (not a release gate: run scripts/pre-release-check.sh before tagging a Beta/Release)."
