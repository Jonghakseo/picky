#!/usr/bin/env bash
# Runs inside the disposable guest only. Executes each staged UI contract in a
# fresh test host, the same way `pre-push-checks.sh --ui-effects` does on the
# GitHub-hosted runner, and writes logs to the read-write `out` share.
set -uo pipefail

SHARES="/Volumes/My Shared Files"
STAGE="$SHARES/stage"
OUT="$SHARES/out"

# Isolation is decided by the hardware, not by an environment variable a
# developer shell could set. Apple Virtualization guests report VirtualMac*.
model="$(sysctl -n hw.model 2>/dev/null || true)"
case "$model" in
  VirtualMac*) ;;
  *)
    echo "❌ vm-ui-gate: hw.model is '${model:-unknown}', not a virtual Mac. Refusing to take focus on a real desktop." >&2
    exit 78
    ;;
esac

# shellcheck source=scripts/lib/pinned-toolchain.sh
. "$STAGE/pinned-toolchain.sh"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
picky_require_exact_pinned_xcode "vm-ui-gate guest" || exit 1

WORK="$(mktemp -d /private/tmp/picky-ui-gate.XXXXXX)"
# Products run from the guest disk; code signing and dyld stay off the share.
tar -C "$WORK" -xf "$STAGE/products.tar" || exit 1
XCTESTRUN="$(find "$WORK" -maxdepth 1 -name '*.xctestrun' | head -1)"
# Fail loudly if a framework lost its symlinks on the way in.
for link in "$WORK/Debug/Picky.app/Contents/Frameworks/Sparkle.framework/Sparkle" \
            "$WORK/Debug/Picky.app/Contents/Frameworks/Sparkle.framework/Versions/Current"; do
  [ -L "$link" ] || { echo "❌ vm-ui-gate: staged products lost $link" >&2; exit 1; }
done
mkdir -p "$OUT"
echo "▶ Guest $(sw_vers -productVersion), $model, $(xcodebuild -version | tr '\n' ' ')"

failures=0
results=()
while IFS= read -r selector; do
  [ -n "$selector" ] || continue
  log_name="${selector//\//-}"
  log="$OUT/$log_name.log"
  perf_report="$OUT/hub-focus.json"
  echo
  echo "▶ Isolated UI contract: $selector"
  started=$SECONDS
  env \
    TEST_RUNNER_PICKY_PRE_PUSH_UI_EFFECT_TESTS=1 \
    TEST_RUNNER_PICKY_UI_TEST_SESSION=isolated \
    TEST_RUNNER_PICKY_HUB_FOCUS_PERF_PROFILE=github-hosted \
    TEST_RUNNER_PICKY_HUB_FOCUS_PERF_REPORT_PATH="$perf_report" \
    TEST_RUNNER_PICKY_HUB_FOCUS_PERF_MODE=gate \
    TEST_RUNNER_PICKY_REMOTE_GATEWAY_INTEGRATION=0 \
    xcodebuild test-without-building -xctestrun "$XCTESTRUN" \
      -destination "platform=macOS,arch=$(uname -m)" -parallel-testing-enabled NO \
      "-only-testing:PickyTests/$selector" >"$log" 2>&1
  status=$?
  if [ "$status" -eq 0 ]; then
    python3 "$STAGE/validate-ui-effect-test-log.py" --selector "$selector" --log "$log" || status=1
  fi
  if [ "$status" -eq 0 ] && [[ "$selector" == PickyHubFocusPerformanceTests/* ]]; then
    python3 "$STAGE/test_hub_focus_perf_runner.py" --report "$perf_report" --xcode-log "$log" \
      --profile github-hosted || status=1
  fi
  took=$((SECONDS - started))
  if [ "$status" -eq 0 ]; then
    results+=("PASS ${took}s $selector")
  else
    failures=$((failures + 1))
    results+=("FAIL ${took}s $selector")
    grep -E "✘|error:|failed|Failing" "$log" | head -15
  fi
done < "$STAGE/selectors.txt"

echo
printf '%s\n' "${results[@]}" | tee "$OUT/summary.txt"
rm -rf "$WORK"
[ "$failures" -eq 0 ]
