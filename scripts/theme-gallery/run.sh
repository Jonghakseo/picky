#!/usr/bin/env bash
# Renders every production gallery into one folder, with Picky's own look or with a theme, so two
# renders can be compared pixel by pixel (scripts/theme-gallery/compare.py). This is how a change to
# the theme tokens shows that the look without a theme did not move, and that a theme written before
# the change still draws the same (docs/ui-customization-plan.md, section 12.8).
#
#   scripts/theme-gallery/run.sh <output-folder> [--theme <theme.json>]
#
# The galleries are the suites listed below; each writes its PNGs under <output-folder>/<name>/.
# Nothing is shown on screen and the running Picky.app is not touched. A theme is applied as stored,
# without the readability checks (PickyTests/PickyRenderGalleryRasterizer.swift), so a probe theme
# from scripts/theme-gallery/distinct-theme.py works. Keep the theme file outside ~/Documents: the
# test host cannot always read there.
#
# Exits with xcodebuild's status. Under a probe theme a suite may fail a check about what it drew and
# still write its images; read the log before trusting a folder from a failed run.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

OUTPUT="${1:-}"
THEME=""
if [ -z "$OUTPUT" ]; then
  echo "Usage: $0 <output-folder> [--theme <theme.json>]" >&2
  exit 64
fi
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --theme) THEME="${2:-}"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 64 ;;
  esac
done
if [ -n "$THEME" ] && [ ! -r "$THEME" ]; then
  echo "Cannot read the theme file: $THEME" >&2
  exit 66
fi
mkdir -p "$OUTPUT"
OUTPUT="$(cd "$OUTPUT" && pwd)"
[ -z "$THEME" ] || THEME="$(cd "$(dirname "$THEME")" && pwd)/$(basename "$THEME")"

DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
DESTINATION="${PICKY_XCODE_DESTINATION:-platform=macOS,arch=$(uname -m)}"

# Two builds in one DerivedData path corrupt it; say so instead of waiting on a lock.
if pgrep -fl xcodebuild | grep -F -- "$DERIVED_DATA_PATH" >/dev/null; then
  echo "❌ theme-gallery: another xcodebuild is using $DERIVED_DATA_PATH. Run this again when it ends." >&2
  exit 75
fi

# shellcheck source=scripts/lib/pinned-toolchain.sh
. "$ROOT/scripts/lib/pinned-toolchain.sh"
picky_require_pinned_toolchain "theme-gallery"

# Galleries that read their output folder from a request file under build/render-gallery/.
REQUESTS=(
  dock-chrome conversation-context conversation-composer conversation-activity messenger-ux hub
  tool-history async-tasks github-pr github-activity inbox-origin send-timing plugin-updates
  connectors calendar
)
SUITES=(
  "PickyHUDDockChromeTests/rendersActualDockCasesWhenRequested()"
  PickyConversationHeaderRenderGalleryTests
  PickyActivitySummaryRenderGalleryTests
  PickyMessengerUXRenderGalleryTests
  PickyHubRenderGalleryTests
  PickyToolHistoryRenderGalleryTests
  PickyAsyncTaskShelfRenderGalleryTests
  PickyGithubPullRequestRenderGalleryTests
  PickyGithubActivityRenderGalleryTests
  PickyInboxOriginRenderGalleryTests
  PickySendTimingRenderGalleryTests
  PickyHubPluginUpdatesRenderGalleryTests
  PickyHubConnectorsRenderGalleryTests
  PickyHubCalendarRenderTests
  PickyMeetingHUDRenderGalleryTests
  PickyMeetingHubRenderGalleryTests
  PickyVaultRenderGalleryTests
)

REQUEST_DIR="$ROOT/build/render-gallery"
mkdir -p "$REQUEST_DIR"
written=()
cleanup() { [ "${#written[@]}" -eq 0 ] || rm -f "${written[@]}"; }
# Also on an interrupt: a request file left behind would make the next run stop, and other runs write into a stale folder.
trap cleanup EXIT
trap 'exit 130' INT TERM
for name in "${REQUESTS[@]}"; do
  request="$REQUEST_DIR/.$name-output-path"
  # A request file that is already there belongs to another run; do not take it over.
  if [ -e "$request" ]; then
    echo "❌ theme-gallery: $request exists. Another gallery run may be in progress." >&2
    exit 75
  fi
  mkdir -p "$OUTPUT/$name"
  printf '%s\n' "$OUTPUT/$name" > "$request"
  written+=("$request")
done

only_testing=()
for suite in "${SUITES[@]}"; do only_testing+=("-only-testing:PickyTests/$suite"); done

LOG="$OUTPUT/xcodebuild.log"
set +e
TEST_RUNNER_PICKY_GALLERY_THEME_FILE="$THEME" \
TEST_RUNNER_PICKY_MEETING_HUD_GALLERY_OUTPUT="$OUTPUT/meeting-hud" \
TEST_RUNNER_PICKY_MEETING_HUB_GALLERY_OUTPUT="$OUTPUT/meeting-hub" \
TEST_RUNNER_PICKY_VAULT_GALLERY_OUTPUT="$OUTPUT/vault" \
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
  -derivedDataPath "$DERIVED_DATA_PATH" -parallel-testing-enabled NO test "${only_testing[@]}" > "$LOG" 2>&1
xcode_status=$?
set -e

grep -E "✘|error:|TEST FAILED|IDELaunchErrorDomain" "$LOG" | cut -c1-300 | head -40 || true
grep -E "^✔ Test run|TEST SUCCEEDED" "$LOG" || true
# A gallery that wrote nothing was not selected or did not see its request: say so instead of comparing less.
empty=()
for name in "${REQUESTS[@]}" meeting-hud meeting-hub vault; do
  [ -n "$(find "$OUTPUT/$name" -name '*.png' -print -quit 2>/dev/null)" ] || empty+=("$name")
done
if [ "${#empty[@]}" -gt 0 ]; then
  echo "❌ theme-gallery: no PNG from: ${empty[*]} (log: $LOG)" >&2
  [ "$xcode_status" -ne 0 ] || xcode_status=1
fi
count="$(find "$OUTPUT" -name '*.png' | wc -l | tr -d ' ')"
echo "theme-gallery: $count PNGs under $OUTPUT${THEME:+ (theme: $THEME)}, xcodebuild exit $xcode_status (log: $LOG)"
exit "$xcode_status"
