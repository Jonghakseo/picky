#!/usr/bin/env bash
# Checks everything a change to Picky's themes has to keep true, with nobody watching a screen
# and without touching the running Picky.app (docs/ui-customization-plan.md, section 6):
#
#   1. no theme color is kept in a static (architecture guard)
#   2. the CLI and the main agent's standing rule (agentd)
#   3. the look without a theme, the theme rules, the live repaint, and the apply path (Swift)
#
#   scripts/verify-ui-theme.sh
#
# Ends with "UI theme verification passed." and exit 0 only when every suite below ran and passed;
# a suite that selected no tests counts as a failure.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

SWIFT_SUITES=(
  PickyThemeTests
  PickyThemeImageLibraryTests
  PickyThemeLiveRenderTests
  PickySettingsControlHandlerTests
  PickySettingsCLIExposureTests
)
AGENTD_TESTS=(
  src/cli/ui-theme-cli.test.ts
  src/domain/picky-runtime-contract.test.ts
)
DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
DESTINATION="${PICKY_XCODE_DESTINATION:-platform=macOS,arch=$(uname -m)}"

# Two builds in one DerivedData path corrupt it; say so instead of waiting on a lock.
if pgrep -fl xcodebuild | grep -F -- "$DERIVED_DATA_PATH" >/dev/null; then
  echo "❌ verify-ui-theme: another xcodebuild is using $DERIVED_DATA_PATH. Run this again when it ends." >&2
  exit 75
fi

# shellcheck source=scripts/lib/pinned-toolchain.sh
. "$ROOT/scripts/lib/pinned-toolchain.sh"
picky_require_pinned_toolchain "verify-ui-theme"

echo "▶ 1/3 No theme color kept in a static"
node scripts/check-architecture-rules.js

echo "▶ 2/3 CLI and the main agent's standing rule"
pnpm --dir agentd exec vitest run "${AGENTD_TESTS[@]}"

echo "▶ 3/3 Theme rules, live repaint, and apply path"
OUT="$ROOT/build/verify-ui-theme"
mkdir -p "$OUT"
LOG="$OUT/$(date +%Y%m%d-%H%M%S).log"
only_testing=()
for suite in "${SWIFT_SUITES[@]}"; do only_testing+=("-only-testing:PickyTests/$suite"); done

set +e
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
  -derivedDataPath "$DERIVED_DATA_PATH" test "${only_testing[@]}" > "$LOG" 2>&1
xcode_status=$?
set -e

grep -E "✘|error:|TEST FAILED|IDELaunchErrorDomain" "$LOG" | cut -c1-400 | head -40 || true
grep -E "^✔ (Suite|Test run)" "$LOG" || true
if [ "$xcode_status" -ne 0 ]; then
  echo "❌ verify-ui-theme: the Swift tests failed (log: $LOG)." >&2
  exit "$xcode_status"
fi
for suite in "${SWIFT_SUITES[@]}"; do
  if ! grep -q "✔ Suite $suite passed" "$LOG"; then
    echo "❌ verify-ui-theme: $suite did not run (log: $LOG)." >&2
    exit 1
  fi
done

echo "UI theme verification passed."
