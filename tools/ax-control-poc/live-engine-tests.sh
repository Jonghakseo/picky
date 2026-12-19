#!/usr/bin/env bash
#
# Runs PickyDeviceControlLiveTests (the app's real executor and engine process code) against one Cua Driver
# binary, for checking an engine version before the pin in scripts/fetch-cua-driver.sh moves
# (docs/device-control-design.md 8.7).
#
# Usage: tools/ax-control-poc/live-engine-tests.sh <label> <cua-driver> [--front | --front-operate] [--no-build]
#
# Without --front it runs the engine process test and the background run on the fixture; the fixture is opened
# in the background and nothing takes the user's focus. With --front it also runs the two tests that need a
# test app in front (operating the front app, and the front-app restore): for about a minute the fixture and
# the holder take the keyboard focus, so run it only when the user is not typing. The app that was in front is
# put back after each test. --front-operate runs only the first of the two (about 20 seconds).
#
# Run it from a shell Picky started: the daemon needs Accessibility and inherits it from Picky. Build the test
# apps first with tools/ax-control-poc/build-fixture-app.sh. The daemon is started as PickyCuaDriverLaunchPlan
# starts it. Reports go to ${CUAPOC_WORK:-/tmp/cuapoc}/live-<label>-*.json.

set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
work="${CUAPOC_WORK:-/tmp/cuapoc}"
apps="${AXPOC_APPS:-/tmp/axpoc}"
derived="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
fixture_id="day.picky.devctl.fixture"
holder_id="day.picky.devctl.holder"

label="${1:-}"; engine="${2:-}"
if [ -z "$label" ] || [ -z "$engine" ]; then sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 64; fi
shift 2
front_tests=0; build=1
for option in "$@"; do
  case "$option" in
    --front) front_tests=1 ;;
    --front-operate) front_tests=2 ;;
    --no-build) build=0 ;;
    *) echo "unknown option: $option" >&2; exit 64 ;;
  esac
done
[ -x "$engine" ] || { echo "$engine is not an executable" >&2; exit 64; }
[ -d "$apps/Fixture.app" ] && [ -d "$apps/Holder.app" ] || { echo "$apps has no Fixture.app and Holder.app; run tools/ax-control-poc/build-fixture-app.sh" >&2; exit 66; }
mkdir -p "$work"
# The engine process test starts the binary from the test host, which macOS privacy treats as its own app: a
# binary under ~/Documents (build/cache is) makes macOS ask the user to give "Picky" access to the Documents
# folder. So the tests always run a copy in the work folder.
mkdir -p "$work/engine-$label" && cp -f "$engine" "$work/engine-$label/cua-driver" && chmod +x "$work/engine-$label/cua-driver" || exit 73
engine="$work/engine-$label/cua-driver"
[ -x "$work/observe" ] && [ "$work/observe" -nt "$here/observe.swift" ] || swiftc -O "$here/observe.swift" -o "$work/observe" || exit 70

host="$(python3 "$here/engine-check.py" host-bundle-id)"
socket_path="$work/s-live-$label.sock"; engine_home="$work/home-live-$label"; fifo="$work/live-$label.fifo"; reports="$work/live-$label"
test_apps="Fixture.app/Contents/MacOS/fixture|Holder.app/Contents/MacOS/holder"
holder_pid=""; engine_pid=""; overall=0

front() { "$work/observe" | python3 -c "import json,sys; print(json.load(sys.stdin)['front'])"; }
previous_front="$(front)"

stop_apps() {
  local signal pid
  for signal in -TERM -KILL; do
    for pid in $(pgrep -f "$test_apps"); do kill "$signal" "$pid" 2>/dev/null; done
    sleep 0.4
  done
}
stop_engine() {
  # Closing the daemon's stdin is how Picky ends it.
  [ -n "$holder_pid" ] && kill "$holder_pid" 2>/dev/null
  if [ -n "$engine_pid" ]; then
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$engine_pid" 2>/dev/null || break; sleep 0.2; done
    kill "$engine_pid" 2>/dev/null
  fi
  holder_pid=""; engine_pid=""; rm -f "$fifo" "$socket_path"
}
restore_front() { [ "$(front)" = "$previous_front" ] || open -b "$previous_front" 2>/dev/null; }
cleanup() {
  stop_engine; stop_apps; restore_front; sleep 0.5
  echo "[$label] cleanup: $(pgrep -f "$test_apps" | wc -l | tr -d ' ') test app process(es) left, front app is $(front) (was $previous_front)"
}
trap cleanup EXIT

if pgrep -f "$test_apps" >/dev/null; then
  echo "a fixture or holder is already running; stop it first (two fixtures make every window ambiguous)" >&2
  trap - EXIT; exit 69
fi

start_engine() {
  rm -f "$socket_path" "$fifo"; mkdir -p "$engine_home"; printf '{"telemetry_enabled":false}' > "$engine_home/config.json"
  mkfifo "$fifo"; sleep 100000 > "$fifo" & holder_pid=$!
  env CUA_DRIVER_EMBEDDED=1 DO_NOT_TRACK=1 CUA_DRIVER_RS_TELEMETRY_ENABLED=false CUA_DRIVER_RS_UPDATE_CHECK=false \
      CUA_DRIVER_TELEMETRY_HOME="$engine_home" CUA_DRIVER_PARENT_LIVENESS_STDIN=1 \
    "$engine" serve --embedded --socket "$socket_path" --no-overlay --no-permissions-gate --host-bundle-id "$host" --parent-liveness-stdio \
    < "$fifo" > "$work/daemon-live-$label.log" 2>&1 &
  engine_pid=$!
  for _ in $(seq 1 80); do [ -S "$socket_path" ] && return 0; sleep 0.1; done
  echo "[$label] the engine did not open its socket; see $work/daemon-live-$label.log" >&2
  return 1
}
# Opens the fixture through LaunchServices. $1 is its state log; any further argument is passed to `open` (-g keeps it in the background).
open_fixture() {
  local log="$1"; shift
  : > "$log"
  open -n "$@" -o "$log" --stderr "$log.err" "$apps/Fixture.app" --args "$apps/Fixture.app/Contents/Resources/fixture.html"
  for _ in $(seq 1 60); do grep -q "web=AXPOC" "$log" 2>/dev/null && return 0; sleep 0.2; done
  echo "[$label] the fixture did not come up" >&2; return 1
}
bring_forward() { for _ in $(seq 1 20); do [ "$(front)" = "$1" ] && return 0; open -b "$1" 2>/dev/null; sleep 0.3; done; return 1; }
# $1 names the run in file names, $2 is the fixture log; the rest are the tests, then `--`, then environment assignments.
run_tests() {
  local name="$1" log="$2"; shift 2
  local selectors=() extra=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do selectors+=("-only-testing:PickyTests/PickyDeviceControlLiveTests/$1()"); shift; done
  [ "$#" -gt 0 ] && shift
  extra=("$@")
  local xcode_log="$work/xcode-live-$label-$name.log"
  ( cd "$repo" && env ${extra[@]+"${extra[@]}"} TEST_RUNNER_PICKY_LIVE_CUA_SOCKET="$socket_path" TEST_RUNNER_PICKY_LIVE_RESULTS="$reports" TEST_RUNNER_PICKY_LIVE_FIXTURE_LOG="$log" \
      xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$derived" \
      test-without-building "${selectors[@]}" > "$xcode_log" 2>&1 )
  local status=$?
  echo "[$label] $name: xcodebuild exit=$status"
  grep -E "^(✔|✘|◇) Test [a-zA-Z]+\(\)|➜ Test|Expectation failed|TEST EXECUTE" "$xcode_log" | cut -c1-300
  [ "$status" -eq 0 ] || overall=1
}

echo "[$label] $("$engine" --version 2>/dev/null) as the engine of $host; the front app is $previous_front"
if [ "$build" -eq 1 ]; then
  ( cd "$repo" && xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$derived" build-for-testing > "$work/xcode-live-build.log" 2>&1 ) \
    || { echo "build-for-testing failed; see $work/xcode-live-build.log" >&2; exit 65; }
fi
rm -f "$reports"-*.json

# The engine process as the app starts it, and the executor operating the fixture in the background.
background_log="$work/fixture-live-$label.log"
if open_fixture "$background_log" -g && start_engine; then
  run_tests background "$background_log" theEngineProcessStartsOnDemandAndStopsClean operatesTheFixtureAppInTheBackgroundThroughARealDaemon clicksTheFixtureByPositionAndSavesAPictureThroughARealDaemon -- TEST_RUNNER_PICKY_LIVE_CUA_DRIVER="$engine"
  echo "[$label] fixture after the background run: $(tail -1 "$background_log")"
else
  overall=1
fi
stop_engine; stop_apps

if [ "$front_tests" -ge 1 ]; then
  echo "[$label] the next test(s) take the keyboard focus"
  # The fixture is the front app while the executor operates it.
  front_log="$work/fixture-live-$label-front.log"
  if open_fixture "$front_log" && bring_forward "$fixture_id" && start_engine; then
    run_tests front-operate "$front_log" operatesTheFixtureWhileItIsTheFrontApp -- TEST_RUNNER_PICKY_LIVE_FIXTURE_IN_FRONT=1
    echo "[$label] fixture after it was operated in front: $(tail -1 "$front_log")"
  else
    echo "[$label] could not put the fixture in front" >&2; overall=1
  fi
  stop_engine; stop_apps; restore_front
fi

if [ "$front_tests" -eq 1 ]; then
  # The holder is in front, the fixture comes forward after Picky's press, and the executor has to put the holder back.
  restore_log="$work/fixture-live-$label-restore.log"
  if open_fixture "$restore_log" -g && open -n "$apps/Holder.app" && sleep 0.8 && bring_forward "$holder_id" && start_engine; then
    run_tests front-restore "$restore_log" putsTheHolderBackAfterTheFixtureComesForward -- TEST_RUNNER_PICKY_LIVE_HOLDER="$holder_id"
  else
    echo "[$label] could not put the holder in front" >&2; overall=1
  fi
  stop_engine; stop_apps; restore_front
fi

# How the executor graded each step. The Finder snapshot in the background report is the user's own window, so only its status is shown.
python3 - "$reports" "$label" <<'PY'
import json, os, sys
reports, label = sys.argv[1], sys.argv[2]
def load(suffix):
    path = f"{reports}-{suffix}.json"
    return json.load(open(path, encoding="utf-8")) if os.path.exists(path) else None
def grades(run):
    return [f"{s.get('op')}:{s.get('effect')}" + (f"({s['next']})" if s.get("next") not in (None, "none") else "") for s in (run or {}).get("steps", [])]
process = load("process")
if process:
    print(f"[{label}] engine process: internet sockets {process.get('lsofInternet')!r}, privacy switches in its environment {process.get('childEnvironmentHasPrivacySwitches')}, "
          f"running after stop {process.get('runningAfterStop')}, socket left {process.get('socketExistsAfterStop')}")
executor = load("executor")
if executor:
    print(f"[{label}] background: read {executor.get('readOnly', {}).get('status')} {grades(executor.get('readOnly'))}")
    print(f"[{label}] background: input {executor.get('input', {}).get('status')} {grades(executor.get('input'))}; front app {executor.get('frontBefore')} -> {executor.get('frontAfter')}")
    print(f"[{label}] background: Finder snapshot {executor.get('finderSnapshot', {}).get('status')} (content not shown)")
operate = load("front-operate")
if operate:
    print(f"[{label}] front app operated: {operate['run'].get('status')} {grades(operate['run'])}; restores through the engine {operate.get('engineRestores')} and macOS {operate.get('restoreRequests')}; fixture: {operate.get('fixtureFinalState')}")
restore = load("front-restore")
if restore:
    asked = restore.get("activateFromBehind", {})
    print(f"[{label}] front-app restore, the test host activating {asked.get('asked')} from behind: front {asked.get('frontBefore')} -> {asked.get('frontAfter')}")
    for part in ("pulled", "alreadyFront"):
        entry = restore.get(part, {})
        print(f"[{label}] front-app restore, {part}: front {entry.get('frontBefore')} -> {entry.get('frontAfter')}, restores through the engine {entry.get('engineRestores')} and macOS {entry.get('macOSRestores')}, {grades(entry.get('run'))}")
PY
exit "$overall"
