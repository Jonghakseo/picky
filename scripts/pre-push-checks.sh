#!/usr/bin/env bash
set -euo pipefail

# Helpers come from this checkout; tests come from the cwd checkout. Resolve
# the script path before changing directories, including relative invocations.
SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
usage() {
  cat >&2 <<EOF
Usage: $0 [mode]
  (no mode)          as the pre-push hook: guards, typecheck and lint always, and the tests the
                     outgoing commits affect (scripts/select-push-tests.py). Run by hand, or with
                     PICKY_PRE_PUSH_FULL=1, it runs every check, as GitHub does for main.
  --guards           repository guards and release helper tests (Linux or macOS, no Xcode)
  --agentd-checks    typecheck, lint and agentd tests (Linux or macOS, no Xcode)
  --web-checks       web screen checks in headless Chrome (Linux or macOS, no Xcode)
  --macos-checks     SwiftLint, release helper tests and the agentd tests that need macOS
  --swift-tests      the whole offscreen Swift suite
  --ui-effects | --hub-focus-perf | --hub-focus-perf-calibrate   isolated VM only
EOF
}
if [ "$#" -gt 1 ]; then usage; exit 64; fi
TEST_MODE="${1:-local}"
HUB_FOCUS_PERF_ONLY=false
HUB_FOCUS_PERF_MODE=gate
case "$TEST_MODE" in
  local|--guards|--agentd-checks|--web-checks|--macos-checks|--swift-tests) ;;
  # Internal: this script calls itself with these while it holds the DerivedData lock.
  --locked-swift-build-and-test|--locked-swift-test|--locked-swift-chosen|--locked-swift-compile)
    if [ -z "${PICKY_DERIVED_DATA_LOCK_HELD:-}" ]; then usage; exit 64; fi
    ;;
  --ui-effects) ;;
  --hub-focus-perf) HUB_FOCUS_PERF_ONLY=true ;;
  --hub-focus-perf-calibrate) HUB_FOCUS_PERF_ONLY=true; HUB_FOCUS_PERF_MODE=calibrate ;;
  *) usage; exit 64 ;;
esac

# CI=true (or a self-hosted runner on a developer laptop) is not isolation.
# Two environments are: a fresh GitHub-hosted VM, and an Apple Virtualization
# guest, which the hardware model identifies (scripts/vm-ui-gate/ clones one
# per run). An environment variable alone can never claim the second.
# Refuse before starting Xcode, reading stdin, or touching the desktop.
UI_EFFECTS=false
if [ "$TEST_MODE" = --ui-effects ] || [ "$HUB_FOCUS_PERF_ONLY" = true ]; then
  hardware_model="$(sysctl -n hw.model 2>/dev/null || true)"
  if { [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; } &&
     [[ "$hardware_model" != VirtualMac* ]]; then
    echo "❌ UI-effect tests need an isolated macOS VM. Run scripts/vm-ui-gate/run.sh (local VM) or the Isolated UI tests workflow (GitHub); this desktop never loses focus to tests." >&2
    exit 78
  fi
  UI_EFFECTS=true
fi

HOST_ARCH="$(uname -m)"
DESTINATION="${PICKY_XCODE_DESTINATION:-platform=macOS,arch=${HOST_ARCH}}"
# Reuse the agent cache instead of contending with a GUI Xcode build.
DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"

# shellcheck source=scripts/lib/pinned-toolchain.sh
. "$SCRIPT_ROOT/scripts/lib/pinned-toolchain.sh"
case "$TEST_MODE" in
  --guards|--agentd-checks|--web-checks) ;;
  *) picky_require_pinned_toolchain "pre-push" ;;
esac
PRE_PUSH_REFS="$(mktemp "${TMPDIR:-/tmp}/picky-pre-push-refs.XXXXXX")"
PICKY_TEST_LOG=""
# The tests chosen for this push (scripts/select-push-tests.py); empty while everything runs.
PUSH_PLAN=""
# Only the locked child of a push reads the list; a leaked variable must not narrow any other mode.
CHOSEN_SWIFT_SUITES=""
if [ "$TEST_MODE" = --locked-swift-chosen ]; then
  CHOSEN_SWIFT_SUITES="${PICKY_PRE_PUSH_SWIFT_SUITES:?the chosen suites file}"
fi
cleanup() {
  rm -f "$PRE_PUSH_REFS"
  if [ -n "$PUSH_PLAN" ]; then rm -rf "$PUSH_PLAN"; fi
}
trap cleanup EXIT
# Git supplies a finite refs stream. Narrow performance runs never read stdin,
# so invoking them manually cannot block on a terminal or open pipe.
if [ "$TEST_MODE" = local ] && [ ! -t 0 ]; then
  while IFS= read -r ref; do
    printf '%s\n' "$ref"
  done > "$PRE_PUSH_REFS"
fi

require_command() {
  local command_name="$1"
  local install_hint="$2"
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "❌ pre-push: '$command_name' is required. $install_hint" >&2
    exit 127
  fi
}

run_step() {
  local label="$1"
  shift
  echo
  echo "▶ $label"
  "$@"
}

HUB_FOCUS_PERF_REPORT="${PICKY_HUB_FOCUS_PERF_REPORT_PATH:-$ROOT/build/perf/hub-focus/pre-push.json}"
# Explicit zeros override leaked shell flags. A bare xcodebuild remains
# fail-closed in Swift too: opt-in AND an isolated session are both required.
UI_EFFECT_TEST_ENV=(
  "PICKY_PRE_PUSH_UI_EFFECT_TESTS=0"
  "PICKY_UI_TEST_SESSION="
  "TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS=0"
  "TEST_RUNNER_PICKY_UI_TEST_SESSION="
  "TEST_RUNNER_PICKY_HUB_FOCUS_PERF_PROFILE="
  # Spawns the real gateway on a random loopback port with a throwaway app
  # support directory. It never activates, focuses, or draws on the desktop, so
  # it belongs in the offscreen suite. Needs agentd/dist (see build step below).
  "TEST_RUNNER_PICKY_REMOTE_GATEWAY_INTEGRATION=1"
)
if [ "$UI_EFFECTS" = true ]; then
  UI_EFFECT_TEST_ENV=(
    "TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS=1"
    "TEST_RUNNER_PICKY_UI_TEST_SESSION=isolated"
    "TEST_RUNNER_PICKY_HUB_FOCUS_PERF_PROFILE=github-hosted"
    "TEST_RUNNER_PICKY_HUB_FOCUS_PERF_REPORT_PATH=$HUB_FOCUS_PERF_REPORT"
    "TEST_RUNNER_PICKY_HUB_FOCUS_PERF_MODE=$HUB_FOCUS_PERF_MODE"
    "TEST_RUNNER_PICKY_REMOTE_GATEWAY_INTEGRATION=0"
  )
fi

# Isolated UI mode compiles once with build-for-testing and then launches each
# contract with test-without-building, which still starts a fresh test host per
# invocation but skips the per-run build graph check.
XCODE_TEST_ACTION=test

# The offscreen suite still needs the display cycle. While the displays sleep,
# scroll positions and animations do not advance, and the conversation card's
# scroll tests fail (2026-12-04: four failures with the displays asleep, none
# once they were awake; the screen was locked both times). A push started while
# nobody is at the Mac meets exactly that, so the displays are woken and held
# awake for the run. With a display already awake nothing changes: no wake, and
# the idle timers that dim and lock the screen are left alone.
displays_asleep() {
  system_profiler -json SPDisplaysDataType 2>/dev/null \
    | grep -Eq '"spdisplays_asleep"[[:space:]]*:[[:space:]]*"spdisplays_yes"'
}

with_awake_displays() {
  if displays_asleep; then
    echo "ℹ️ displays are asleep; waking them for the Swift tests (docs/test-desktop-isolation.md)"
    caffeinate -d -u "$@"
  else
    "$@"
  fi
}

run_picky_tests() {
  local selected_test="${1:-}"
  local selector=("-skip-testing:PickyTests/PickyHubFocusPerformanceTests")
  local label="Picky offscreen test suite (desktop activation prohibited)"
  mkdir -p "$(dirname "$HUB_FOCUS_PERF_REPORT")"
  PICKY_TEST_LOG="${HUB_FOCUS_PERF_REPORT%.json}.suite.log"
  if [ -n "$selected_test" ]; then
    selector=("-only-testing:PickyTests/$selected_test")
    label="Isolated UI contract: $selected_test"
    local log_name="${selected_test//\//-}"
    PICKY_TEST_LOG="${HUB_FOCUS_PERF_REPORT%.json}.${log_name}.log"
  fi
  if [ -n "$CHOSEN_SWIFT_SUITES" ]; then
    selector=()
    local suite
    while IFS= read -r suite; do
      selector+=("-only-testing:PickyTests/$suite")
    done < "$CHOSEN_SWIFT_SUITES"
    label="Picky offscreen suites chosen for this push: ${#selector[@]} (desktop activation prohibited)"
    PICKY_TEST_LOG="${HUB_FOCUS_PERF_REPORT%.json}.chosen.log"
  fi
  if [ "$HUB_FOCUS_PERF_ONLY" = true ]; then
    selector=("-only-testing:PickyTests/PickyHubFocusPerformanceTests")
    label="Isolated Hub focus performance gate"
    PICKY_TEST_LOG="${HUB_FOCUS_PERF_REPORT%.json}.log"
    # A previous run must never satisfy the current invocation's artifact check.
    if [ -f "$HUB_FOCUS_PERF_REPORT" ]; then
      mv "$HUB_FOCUS_PERF_REPORT" "${HUB_FOCUS_PERF_REPORT%.json}.previous.json"
    fi
  fi
  echo
  echo "▶ $label"
  set +e
  with_awake_displays env "${UI_EFFECT_TEST_ENV[@]}" xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" -derivedDataPath "$DERIVED_DATA_PATH" -parallel-testing-enabled NO "$XCODE_TEST_ACTION" "${selector[@]}" 2>&1 | tee "$PICKY_TEST_LOG"
  local xcode_status=${PIPESTATUS[0]}
  set -e
  if [ "$xcode_status" -ne 0 ]; then return "$xcode_status"; fi
  # Xcode succeeds when a selector matches nothing. Suites that ran no test are not a pass.
  if [ -n "$CHOSEN_SWIFT_SUITES" ] && ! grep -Eq 'Test run with [1-9][0-9]* tests?|Executed [1-9][0-9]* tests?' "$PICKY_TEST_LOG"; then
    echo "❌ pre-push: the Swift suites chosen for this push ran no test (see $PICKY_TEST_LOG). Check their names in scripts/select-push-tests.py, or push with PICKY_PRE_PUSH_FULL=1." >&2
    return 1
  fi
  if [ -n "$selected_test" ]; then
    python3 "$SCRIPT_ROOT/scripts/validate-ui-effect-test-log.py" --selector "$selected_test" --log "$PICKY_TEST_LOG"
  fi
  if [ "$HUB_FOCUS_PERF_ONLY" = true ]; then
    python3 "$SCRIPT_ROOT/scripts/tests/test_hub_focus_perf_runner.py" \
      --report "$HUB_FOCUS_PERF_REPORT" \
      --xcode-log "$PICKY_TEST_LOG" \
      --profile github-hosted
  fi
}

# One Xcode run per DerivedData path on this Mac. Every worktree shares the path,
# so parallel pushes line up here; the build and its tests stay one unit, or the
# next worktree's build would replace the products in between. The section runs in
# a child of this script because the lock has to outlive a killed push until
# xcodebuild has really stopped (scripts/derived-data-lock.py).
run_locked_swift_section() {
  # The child resolves DEVELOPER_DIR itself, the way this run did.
  python3 "$SCRIPT_ROOT/scripts/derived-data-lock.py" --derived-data "$DERIVED_DATA_PATH" -- \
    env -u DEVELOPER_DIR bash "$SCRIPT_ROOT/scripts/pre-push-checks.sh" "$1"
}

# PickyRemoteGatewayIntegrationTests launches agentd/dist/gateway/main.js through
# the production launcher and fails when the build output is missing.
build_remote_gateway_for_integration_test() {
  run_step "agentd: build (remote gateway integration test needs dist/gateway/main.js)" pnpm --dir agentd run build
}

# The phone web app's real-screen checks (headless Chrome over the demo build): tap targets, keyboard and dialogs,
# and the room flows. They caught the tap overlap of #75 and the path regression of #78 only when run by hand.
# Include gateway and Mac remote changes as well as inputs outside web/ (domain, protocol and catalog).
# A manual run, or one whose outgoing range is unknown, runs them. About 2.5 minutes, the three side by side.
WEB_CHECK_PATHS=(
  agentd/web/
  agentd/src/remote/
  agentd/src/domain/
  'agentd/src/protocol*.ts'
  agentd/src/features/
  agentd/src/gateway/
  agentd/src/host/remote-access/
  agentd/src/platform/cloudflared.ts
  Picky/Remote/
  'Picky/Hub/Settings/*Remote*'
  contracts/remote/
  contracts/host-remote-access/
  Picky/Resources/Localizable.xcstrings
  agentd/package.json
  pnpm-lock.yaml
  scripts/pre-push-checks.sh
)

# Skip only when every outgoing range is known to be unrelated. Git diff errors run the checks too.
outgoing_touches_web() {
  [ -s "$PRE_PUSH_REFS" ] || return 0
  local local_ref local_sha remote_ref remote_sha base
  while read -r local_ref local_sha remote_ref remote_sha; do
    [[ "$local_sha" =~ ^0+$ ]] && continue
    if [[ "$remote_sha" =~ ^0+$ ]]; then
      # A new branch: what it adds over main. Without a main to compare with, run the checks.
      base="$(git merge-base "$local_sha" origin/main 2>/dev/null)" || return 0
    else
      base="$remote_sha"
    fi
    git diff --quiet "$base" "$local_sha" -- "${WEB_CHECK_PATHS[@]}" || return 0
  done < "$PRE_PUSH_REFS"
  return 1
}

run_web_checks() (
  if ! outgoing_touches_web; then
    echo "Skipping web screen checks: no outgoing web or remote changes."
    return 0
  fi
  local chrome="${PICKY_CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
  if [ ! -f "$chrome" ] || [ ! -x "$chrome" ]; then
    echo "❌ pre-push: the web screen checks need Google Chrome and found none at '$chrome'. Install it from https://www.google.com/chrome/, or point PICKY_CHROME_PATH at a Chrome or Chromium binary." >&2
    return 1
  fi
  local log_dir status=0 check start=$SECONDS
  local checks=(check:web-taps check:web-keyboard check:web-flows)
  local pids=()
  log_dir="$(mktemp -d "${TMPDIR:-/tmp}/picky-web-checks.XXXXXX")"
  trap 'rm -rf "$log_dir"' EXIT
  # The production gateway build has no demo fixtures. Build once; each Chrome gets its own profile and ports.
  pnpm --dir agentd run build:web --demo --out "$log_dir/site"
  for check in "${checks[@]}"; do
    pnpm --dir agentd run "$check" --demo-dir "$log_dir/site" > "$log_dir/$check.log" 2>&1 &
    pids+=($!)
  done
  local index
  for index in "${!checks[@]}"; do
    if wait "${pids[$index]}"; then
      echo "  ${checks[$index]}: passed ($(grep -c '^ok ' "$log_dir/${checks[$index]}.log" || true) expectations)"
    else
      status=1
      echo "  ${checks[$index]}: FAILED"
      tail -n 40 "$log_dir/${checks[$index]}.log" >&2
      grep '^FAIL' "$log_dir/${checks[$index]}.log" >&2 || true
      echo "❌ pre-push: rerun 'pnpm --dir agentd run ${checks[$index]}' and fix the reported screen or expectation." >&2
    fi
  done
  echo "Web screen checks: $((SECONDS - start))s"
  return "$status"
)

# Lower-only ratchet for SwiftLint error-severity violations. The `.swiftlint.yml`
# error thresholds are themselves pinned just above the current worst offenders,
# so any violation here means a genuine regression. Never raise this baseline;
# see docs/refactoring-principles.md section 3.1 before changing a threshold.
SWIFTLINT_ERROR_VIOLATION_BASELINE=0

run_swiftlint_warning_first() {
  echo
  echo "▶ SwiftLint warning-first rules"
  local app_output
  local app_status
  local test_output
  local test_status
  local output
  local status
  local errors
  set +e
  app_output="$(swiftlint lint --config .swiftlint.yml --quiet 2>&1)"
  app_status=$?
  test_output="$(swiftlint lint --config .swiftlint-tests.yml --quiet 2>&1)"
  test_status=$?
  set -e
  output="$(printf '%s\n%s\n' "$app_output" "$test_output")"
  if [ "$app_status" -ne 0 ] || [ "$test_status" -ne 0 ]; then
    status=1
  else
    status=0
  fi
  if [ -n "$output" ]; then
    printf '%s\n' "$output"
  fi
  # A here-string, not a pipe: with `set -o pipefail` an early-exiting `grep -q`
  # makes the producer fail with SIGPIPE, which silently skipped this check.
  errors="$(grep -Ec ':[0-9]+(:[0-9]+)?: error:' <<<"$output" || true)"
  if [ "$errors" -gt "$SWIFTLINT_ERROR_VIOLATION_BASELINE" ]; then
    echo "❌ pre-push: SwiftLint error-severity violations rose to ${errors}, above ratchet ${SWIFTLINT_ERROR_VIOLATION_BASELINE}. Fix the new violation; do not raise the ratchet." >&2
    return 1
  fi
  if [ "$errors" -gt 0 ]; then
    echo "SwiftLint reports ${errors} pre-existing error-severity violation(s) at ratchet ${SWIFTLINT_ERROR_VIOLATION_BASELINE}; shrink them when touching these files."
  fi
  if [ "$status" -ne 0 ]; then
    echo "SwiftLint returned $status with warnings only; continuing per warning-first policy."
  fi
}

require_command git "Install Git."
require_command python3 "Install Python 3."

if [ "$UI_EFFECTS" = true ]; then
  require_command xcodebuild "Install Xcode."
  if [ "$HUB_FOCUS_PERF_ONLY" = true ]; then
    run_picky_tests
  else
    # Read all selectors before running any test; discovery failure cannot be
    # masked by process substitution. Each contract gets a fresh test host.
    ui_selectors="$(python3 "$SCRIPT_ROOT/scripts/check-test-environment-isolation.py" --ui-effect-selectors --source-root "$ROOT")"
    run_step "Build Picky tests once for isolated UI contracts" \
      xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" -derivedDataPath "$DERIVED_DATA_PATH" build-for-testing
    XCODE_TEST_ACTION=test-without-building
    while IFS= read -r selected_test; do
      if [[ "$selected_test" == PickyHubFocusPerformanceTests/* ]]; then
        HUB_FOCUS_PERF_ONLY=true run_picky_tests "$selected_test"
      else
        run_picky_tests "$selected_test"
      fi
    done <<< "$ui_selectors"
  fi
  echo "✅ isolated UI checks passed."
  exit 0
fi

if [[ "$TEST_MODE" == --locked-swift-* ]]; then
  if [ "$TEST_MODE" = --locked-swift-build-and-test ]; then
    run_step "Picky app build" xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" -derivedDataPath "$DERIVED_DATA_PATH" build
  fi
  if [ "$TEST_MODE" = --locked-swift-compile ]; then
    # A Swift change for which no suite could be chosen: at least the suites must still compile against it.
    run_step "Picky app and its suites: compile only" \
      xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" -derivedDataPath "$DERIVED_DATA_PATH" build-for-testing
    exit 0
  fi
  # `-parallel-testing-enabled NO` forces a single xctest runner process. When xcodebuild
  # shards PickyTests across two runners (the default), both host processes initialize the
  # shared Speech/Audio/agentd-launcher frameworks at the same time and one of them
  # occasionally trips a malloc double-free inside those system frameworks, killing the
  # runner and reporting every still-scheduled test in that shard as a failure (observed
  # ~20% of consecutive runs). Serializing the runners avoids the cross-process collision
  # and trades ~5-9s for deterministic results.
  # Real UI contracts run in isolated-ui-tests.yml, never on the user's desktop.
  # scripts/release-local.sh publishes only after that workflow's UI job succeeds.
  run_picky_tests
  exit 0
fi

if [ "$TEST_MODE" = --swift-tests ]; then
  require_command xcodebuild "Install Xcode."
  require_command pnpm "Install pnpm 10.34.5 or run Corepack setup."
  run_step "test environment isolation guard" python3 "$SCRIPT_ROOT/scripts/check-test-environment-isolation.py"
  build_remote_gateway_for_integration_test
  run_locked_swift_section --locked-swift-test
  echo "✅ offscreen Swift checks passed; real UI checks belong to isolated CI."
  exit 0
fi

# shellcheck source=scripts/lib/node-pin.sh
. "$SCRIPT_ROOT/scripts/lib/node-pin.sh"
node_pin="$(picky_pinned_node_version "$SCRIPT_ROOT/agentd/package.json")"
require_command node "Install Node.js ${node_pin:-from agentd/package.json engines.node}."

run_release_helper_tests() {
  run_step "release helper tests" python3 -m unittest discover -s scripts/tests -p 'test_*.py'
}

run_guards() {
  # Fail fast on architectural regressions, including the file-size ratchet, before
  # invoking any slower dependency checks, builds, or test suites.
  run_step "architecture guard" node scripts/check-architecture-rules.js
  run_step "third-party watchlist" node scripts/check-third-party-watchlist.js
  run_step "agent docs (no plan files, live links, AGENTS.md budget)" python3 scripts/check-agent-docs.py
  run_step "test environment isolation guard" python3 scripts/check-test-environment-isolation.py
  run_step "UI design token guard" python3 scripts/lint-ui-design-tokens.py
  run_step "UI design token baseline provenance" python3 scripts/lint-ui-design-tokens.py --verify-baseline
  # The phone web app's tokens.css is generated from the Swift design system; it fails with the command that regenerates it.
  run_step "web design tokens match the Swift design system" python3 agentd/web/tools/extract-tokens.py --check
  run_step "localization catalog completeness" scripts/check-localizations.sh
  run_release_helper_tests
}

run_agentd_static_checks() {
  run_step "agentd: typecheck" pnpm --dir agentd run typecheck
  run_step "agentd: typecheck (remote web app)" pnpm --dir agentd run typecheck:web
  run_step "agentd: lint (zero warnings)" pnpm --dir agentd run lint
  run_step "Lint suppression guard" pnpm run check:eslint-suppressions
  run_step "agentd: anti-slop lint rule tests" pnpm --dir agentd run test:lint-rules
}

run_agentd_tests() {
  # Most files run in Vitest's parallel pool. The e2e and integration suites (and
  # async-control) start real Hosts and child daemons and wait on wall-clock
  # deadlines; on every core at once they starved each other and a different case
  # failed on each push (0.20.10-beta.1: four pushes, seven cases). test:ci runs
  # them in a second phase capped at 4 workers (123s; 393s fully serial). The
  # WebSocket-heavy server and session-supervisor suites run last, serially.
  run_step "agentd: tests (parallel + isolated server)" pnpm --dir agentd run test:ci
}

PNPM_HINT="Install pnpm 10.34.5 or run Corepack setup."

if [ "$TEST_MODE" = --guards ]; then
  run_guards
  echo
  echo "✅ guards passed."
  exit 0
fi

if [ "$TEST_MODE" = --agentd-checks ]; then
  require_command pnpm "$PNPM_HINT"
  run_agentd_static_checks
  run_agentd_tests
  echo
  echo "✅ agentd checks passed; the macOS-only tests are in --macos-checks."
  exit 0
fi

if [ "$TEST_MODE" = --web-checks ]; then
  require_command pnpm "$PNPM_HINT"
  run_step "agentd: web screen checks (headless Chrome)" run_web_checks
  echo
  echo "✅ web screen checks passed."
  exit 0
fi

if [ "$TEST_MODE" = --macos-checks ]; then
  require_command pnpm "$PNPM_HINT"
  require_command swiftlint "Install it with: brew install swiftlint"
  run_swiftlint_warning_first
  run_release_helper_tests
  # These files hold cases that skip themselves anywhere but macOS.
  run_step "agentd: macOS-only tests" pnpm --dir agentd exec vitest run \
    src/platform/keychain.test.ts \
    src/host/repository/repository-size-cap.test.ts \
    src/host/repository/repository-service.test.ts \
    src/host/repository/__tests__/repository-scenarios.test.ts
  # A real Host and its child daemons: alone, as test:ci keeps the e2e files apart from the parallel pool.
  run_step "agentd: macOS-only Host test" pnpm --dir agentd exec vitest run src/host/host-without-app-e2e.test.ts
  echo
  echo "✅ macOS checks passed; the Swift suite is a separate mode."
  exit 0
fi

run_guards

require_command pnpm "$PNPM_HINT"
require_command swiftlint "Install it with: brew install swiftlint"
require_command xcodebuild "Install Xcode command line tools / Xcode."

if [ -s "$PRE_PUSH_REFS" ]; then
  while IFS= read -r local_sha; do
    run_step "agentd: outgoing commit lint ${local_sha:0:12}" "$ROOT/scripts/check-agentd-lint-snapshot.sh" --commit "$local_sha"
  done < <(awk '$2 !~ /^0+$/ { print $2 }' "$PRE_PUSH_REFS" | sort -u)
fi

run_agentd_static_checks
run_step "agentd: web screen checks (headless Chrome)" run_web_checks

# A push runs only the tests its commits affect; GitHub runs all of them for main and for releases
# (full-checks.yml, release-full-checks.py). By hand, with PICKY_PRE_PUSH_FULL=1, or when the outgoing
# range cannot be worked out, everything runs here as before.
if [ "${PICKY_PRE_PUSH_FULL:-}" != 1 ] && [ -s "$PRE_PUSH_REFS" ]; then
  PUSH_PLAN="$(mktemp -d "${TMPDIR:-/tmp}/picky-pre-push-plan.XXXXXX")"
  plan_status=0
  python3 "$SCRIPT_ROOT/scripts/select-push-tests.py" --root "$ROOT" --refs "$PRE_PUSH_REFS" --out "$PUSH_PLAN" || plan_status=$?
  if [ "$plan_status" -eq 3 ]; then
    rm -rf "$PUSH_PLAN"
    PUSH_PLAN=""
  elif [ "$plan_status" -ne 0 ]; then
    echo "❌ pre-push: could not choose the tests for this push (scripts/select-push-tests.py exited $plan_status). Fix it, or push with PICKY_PRE_PUSH_FULL=1 to run every check." >&2
    exit "$plan_status"
  fi
fi

if [ -z "$PUSH_PLAN" ]; then
  run_agentd_tests
  build_remote_gateway_for_integration_test
  run_swiftlint_warning_first
  run_locked_swift_section --locked-swift-build-and-test
  echo
  echo "✅ pre-push: every local check passed. Real UI/latency validation is required separately in isolated CI."
  exit 0
fi

run_chosen_agentd_tests() {
  local phase file files
  for phase in parallel isolated serial; do
    files=()
    while IFS= read -r file; do
      files+=("$file")
    done < "$PUSH_PLAN/agentd-$phase.txt"
    if [ "${#files[@]}" -eq 0 ]; then continue; fi
    # The phases of test:ci (run_agentd_tests explains them), over the chosen files only.
    case "$phase" in
      parallel) run_step "agentd: ${#files[@]} chosen test files" pnpm --dir agentd exec vitest run "${files[@]}" ;;
      isolated) run_step "agentd: ${#files[@]} chosen test files that start real processes (4 workers)" pnpm --dir agentd exec vitest run --maxWorkers=4 "${files[@]}" ;;
      serial) run_step "agentd: ${#files[@]} chosen server suites, one at a time" pnpm --dir agentd exec vitest run --no-file-parallelism "${files[@]}" ;;
    esac
  done
}

echo
echo "▶ $(cat "$PUSH_PLAN/summary.txt")"
run_chosen_agentd_tests
run_swiftlint_warning_first
case "$(cat "$PUSH_PLAN/swift-action")" in
  test)
    if [ -e "$PUSH_PLAN/needs-gateway-build" ]; then build_remote_gateway_for_integration_test; fi
    PICKY_PRE_PUSH_SWIFT_SUITES="$PUSH_PLAN/swift-suites.txt" run_locked_swift_section --locked-swift-chosen
    ;;
  build) run_locked_swift_section --locked-swift-compile ;;
esac

echo
echo "✅ pre-push: the checks chosen for this push passed. Everything else is GitHub's (full-checks.yml)."
cat "$PUSH_PLAN/summary.txt"
