#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

TARGET="${1:-}"
HOST_ARCH="$(uname -m)"
DESTINATION="${PICKY_XCODE_DESTINATION:-platform=macOS,arch=${HOST_ARCH}}"
# Hub renders share the agent DerivedData path by default so this command does
# not contend with a developer's GUI build or leave another multi-GB cache.
HUB_DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"

if [ "$TARGET" = "async-tasks" ]; then
  if pgrep -x xcodebuild >/dev/null; then
    echo "Another xcodebuild is running; wait before rendering async tasks." >&2
    exit 75
  fi
  export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
  if [[ "$(xcodebuild -version | head -n 1)" != "Xcode 27.1" ]]; then
    echo "The async-task gallery requires Xcode 27.1." >&2
    exit 1
  fi
  OUTPUT="$ROOT/build/render-gallery/async-tasks"
  REQUEST_FILE="$ROOT/build/render-gallery/.async-tasks-output-path"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    -derivedDataPath "$HUB_DERIVED_DATA_PATH" -parallel-testing-enabled NO test \
    -only-testing:PickyTests/PickyAsyncTaskShelfTests \
    -only-testing:PickyTests/PickyRunningTaskFooterTests \
    -only-testing:PickyTests/PickyAsyncTaskShelfRenderGalleryTests
  python3 - "$OUTPUT" "$REQUEST_FILE" <<'PY_VALIDATE'
import json, struct, sys
from pathlib import Path
root, request = map(Path, sys.argv[1:])
manifest = root / 'manifest.json'
if manifest.stat().st_mtime < request.stat().st_mtime:
    raise SystemExit('Stale async-task manifest')
scenes = json.loads(manifest.read_text())['scenes']
expected = {f'{state}-{appearance}-{scale}.png'
            for state in ('single', 'multiple', 'group', 'expanded', 'processing', 'failure', 'reconciling', 'unsupported', 'unknown')
            for appearance in ('light', 'dark') for scale in (100, 130)}
expected |= {f'mounted-{state}-{appearance}-{scale}.png'
             for state in ('running', 'short', 'processing', 'failure', 'unavailable')
             for appearance in ('light', 'dark') for scale in (100, 130)}
expected |= {f'archived-{appearance}-{scale}.png'
             for appearance in ('light', 'dark') for scale in (100, 130)}
expected |= {f'review-{state}-{appearance}-{scale}.png'
             for state in ('fresh-failure-child', 'delivery-no-reason', 'delivery-unknown-no-reason',
                           'delivery-unknown-with-reason', 'delivery-resolved-reason', 'archived-attention')
             for appearance in ('light', 'dark') for scale in (100, 130)}
expected |= {f'footer-{state}-{appearance}-{scale}.png'
             for state in ('batch', 'mixed', 'collapsed', 'queued', 'result-pending',
                           'delivery-unverified', 'failure-mixed', 'root-failed', 'summary-unverified')
             for appearance in ('light', 'dark') for scale in (100, 130)}
if len(scenes) != len(expected) or {scene['file'] for scene in scenes} != expected:
    raise SystemExit('Unexpected async-task scene matrix')
for scene in scenes:
    path = root / scene['file']
    data = path.read_bytes()
    if path.stat().st_mtime < request.stat().st_mtime or data[:8] != b'\x89PNG\r\n\x1a\n':
        raise SystemExit(f'Stale or invalid render: {path}')
    dimensions = struct.unpack('>II', data[16:24])
    if dimensions != (scene['pixelWidth'], scene['pixelHeight']) or min(dimensions) <= 0:
        raise SystemExit(f'Unexpected dimensions: {path}')
print(f'Validated {len(scenes)} fresh production async-task renders.')
PY_VALIDATE
  exit 0
fi

if [ "$TARGET" = "markdown-reading" ]; then
  OUTPUT="${PICKY_GALLERY_OUTPUT:-$ROOT/build/render-gallery/markdown-reading}"
  REQUEST_FILE="$ROOT/build/render-gallery/.markdown-reading-output-path"
  # The output may be a folder the caller already uses: remove only this gallery's files, and pass the
  # test an absolute path (it resolves the request against its own working directory).
  mkdir -p "$OUTPUT" "$(dirname "$REQUEST_FILE")"
  OUTPUT="$(cd "$OUTPUT" && pwd)"
  rm -f "$OUTPUT/manifest.json" "$OUTPUT"/{bubble,hub-conversation,compact,hub-inbox}-{light,dark}.png
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}" \
    xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    -derivedDataPath "$HUB_DERIVED_DATA_PATH" -parallel-testing-enabled NO \
    test -only-testing:PickyTests/PickyMarkdownReadingRenderGalleryTests

  python3 - "$OUTPUT" "$REQUEST_FILE" <<'PY_VALIDATE'
import json
import struct
import sys
from pathlib import Path

output, request = map(Path, sys.argv[1:])
scenes = json.loads((output / "manifest.json").read_text())["scenes"]
expected = {f"{surface}-{appearance}.png"
            for surface in ("bubble", "hub-conversation", "compact", "hub-inbox") for appearance in ("light", "dark")}
if {scene["file"] for scene in scenes} != expected:
    raise SystemExit("Unexpected markdown-reading render matrix")
for scene in scenes:
    path = output / scene["file"]
    data = path.read_bytes()
    if path.stat().st_mtime < request.stat().st_mtime:
        raise SystemExit(f"Stale render: {path}")
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise SystemExit(f"Invalid PNG: {path}")
    if struct.unpack(">II", data[16:24]) != (scene["pixelWidth"], scene["pixelHeight"]):
        raise SystemExit(f"Unexpected dimensions: {path}")
print(f"Validated {len(scenes)} fresh markdown-reading renders.")
PY_VALIDATE
  printf 'Render gallery: %s\n' "$OUTPUT"
  exit 0
fi

if [ "$TARGET" = "tool-history" ]; then
  OUTPUT="$ROOT/build/render-gallery/tool-history"
  REQUEST_FILE="$ROOT/build/render-gallery/.tool-history-output-path"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}" \
    xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    -derivedDataPath "$HUB_DERIVED_DATA_PATH" -parallel-testing-enabled NO \
    test -only-testing:PickyTests/PickyToolHistoryRenderGalleryTests

  python3 - "$OUTPUT" "$REQUEST_FILE" <<'PY_VALIDATE'
import json
import struct
import sys
from pathlib import Path

output, request = map(Path, sys.argv[1:])
scenes = json.loads((output / "manifest.json").read_text())["scenes"]
expected = {f"compact-tool-history-{kind}{appearance}.png"
            for kind in ("", "window-") for appearance in ("dark", "light")}
if {scene["file"] for scene in scenes} != expected:
    raise SystemExit("Unexpected tool-history render matrix")
for scene in scenes:
    path = output / scene["file"]
    data = path.read_bytes()
    if path.stat().st_mtime < request.stat().st_mtime:
        raise SystemExit(f"Stale render: {path}")
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise SystemExit(f"Invalid PNG: {path}")
    if struct.unpack(">II", data[16:24]) != (scene["pixelWidth"], scene["pixelHeight"]):
        raise SystemExit(f"Unexpected dimensions: {path}")
print(f"Validated {len(scenes)} fresh production tool-history renders.")
PY_VALIDATE
  printf 'Render gallery: %s\n' "$OUTPUT"
  exit 0
fi

if [ "$TARGET" = "hub" ]; then
  OUTPUT="$ROOT/build/render-gallery/hub"
  REQUEST_FILE="$ROOT/build/render-gallery/.hub-output-path"
  EXPECTED=(
    hub-dashboard-wide-dark.png
    hub-dashboard-wide-light.png
    hub-dashboard-narrow-dark.png
    hub-statistics-wide-dark.png
    hub-statistics-wide-light.png
    hub-statistics-narrow-dark.png
    hub-guides-wide-dark.png
    hub-guides-wide-light.png
    hub-guides-narrow-dark.png
    hub-calendar-wide-dark.png
    hub-calendar-wide-light.png
    hub-calendar-narrow-dark.png
    hub-plugins-wide-dark.png
    hub-plugins-wide-light.png
    hub-plugins-narrow-dark.png
    hub-integrations-wide-dark.png
    hub-integrations-wide-light.png
    hub-integrations-narrow-dark.png
    hub-vault-wide-dark.png
    hub-vault-wide-light.png
    hub-vault-narrow-dark.png
    hub-memory-wide-dark.png
    hub-memory-wide-light.png
    hub-memory-narrow-dark.png
    hub-conversation-wide-dark.png
    hub-conversation-wide-light.png
    hub-conversation-narrow-dark.png
    hub-inbox-wide-dark.png
    hub-inbox-wide-light.png
    hub-inbox-narrow-dark.png
    hub-settings-wide-dark.png
    hub-settings-wide-light.png
    hub-settings-narrow-dark.png
    hub-pluginDetail-wide-dark.png
    hub-pluginDetail-wide-light.png
    hub-pluginDetail-narrow-dark.png
    hub-statisticsReset-wide-dark.png
    hub-statisticsReset-wide-light.png
    hub-statisticsReset-narrow-dark.png
    hub-guideViewer-wide-dark.png
    hub-guideViewer-wide-light.png
    hub-guideViewer-narrow-dark.png
    hub-remote-wide-dark.png
    hub-remote-wide-light.png
    hub-remote-narrow-dark.png
    hub-statisticsBadges-wide-dark.png
    hub-statisticsBadges-wide-light.png
    hub-statisticsBadges-narrow-dark.png
    hub-statisticsHallOfFame-wide-dark.png
    hub-statisticsHallOfFame-wide-light.png
    hub-statisticsHallOfFame-narrow-dark.png
  )

  rm -rf "$OUTPUT"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  echo "Rendering Hub gallery offscreen to $OUTPUT"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    -derivedDataPath "$HUB_DERIVED_DATA_PATH" -parallel-testing-enabled NO \
    test -only-testing:PickyTests/PickyHubRenderGalleryTests

  python3 - "$OUTPUT" "${EXPECTED[@]}" <<'PY'
import json
import struct
import sys
from pathlib import Path

output = Path(sys.argv[1])
expected = sys.argv[2:]
manifest_path = output / "manifest.json"
index_path = output / "index.html"
if not manifest_path.is_file() or manifest_path.stat().st_size == 0:
    raise SystemExit("render gallery is missing a non-empty manifest.json")
if not index_path.is_file() or index_path.stat().st_size == 0:
    raise SystemExit("render gallery is missing a non-empty index.html")

manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
entries = {scene["file"]: scene for scene in manifest.get("scenes", [])}
if set(entries) != set(expected):
    raise SystemExit(f"manifest scenes differ from expected matrix: {sorted(entries)}")

signature = b"\x89PNG\r\n\x1a\n"
for name in expected:
    path = output / name
    if not path.is_file() or path.stat().st_size == 0:
        raise SystemExit(f"missing or empty render: {path}")
    data = path.read_bytes()
    if data[:8] != signature or data[12:16] != b"IHDR":
        raise SystemExit(f"invalid PNG: {path}")
    width, height = struct.unpack(">II", data[16:24])
    scene = entries[name]
    expected_size = (1520, 1120) if scene["widthClass"] == "narrow" else (2040, 1440)
    if (width, height) != expected_size:
        raise SystemExit(f"unexpected PNG dimensions for {name}: {(width, height)}")
    if width != scene["pixelWidth"] or height != scene["pixelHeight"]:
        raise SystemExit(f"manifest dimension mismatch for {name}: PNG={width}x{height}")

print(f"Validated {len(expected)} Hub PNG renders and manifest dimensions.")
PY

  printf 'Render gallery artifacts:\n  %s\n  %s\n  %s\n' \
    "$OUTPUT" "$OUTPUT/index.html" "$OUTPUT/manifest.json"
  exit 0
fi

if [ "$TARGET" = "conversation-activity" ]; then
  OUTPUT="$ROOT/build/render-gallery/conversation-activity"
  REQUEST_FILE="$ROOT/build/render-gallery/.conversation-activity-output-path"
  EXPECTED=(
    activity-summary-collapsed-dark-ko.png
    activity-summary-expanded-dark-ko.png
    activity-summary-collapsed-light-ko.png
    activity-summary-expanded-light-ko.png
  )

  rm -rf "$OUTPUT"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  echo "Rendering conversation-activity gallery offscreen to $OUTPUT"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    test -only-testing:PickyTests/PickyActivitySummaryRenderGalleryTests

  python3 - "$OUTPUT" "${EXPECTED[@]}" <<'PY'
import json
import struct
import sys
from pathlib import Path

output = Path(sys.argv[1])
expected = sys.argv[2:]
manifest_path = output / "manifest.json"
if not manifest_path.is_file() or manifest_path.stat().st_size == 0:
    raise SystemExit("render gallery is missing a non-empty manifest.json")
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
entries = {scene["file"]: scene for scene in manifest.get("scenes", [])}
if set(entries) != set(expected):
    raise SystemExit(f"manifest scenes differ from expected matrix: {sorted(entries)}")

signature = b"\x89PNG\r\n\x1a\n"
for name in expected:
    path = output / name
    if not path.is_file() or path.stat().st_size == 0:
        raise SystemExit(f"missing or empty render: {path}")
    data = path.read_bytes()
    if data[:8] != signature or data[12:16] != b"IHDR":
        raise SystemExit(f"invalid PNG: {path}")
    width, height = struct.unpack(">II", data[16:24])
    scene = entries[name]
    if width != scene["pixelWidth"] or height != scene["pixelHeight"]:
        raise SystemExit(f"manifest dimension mismatch for {name}: PNG={width}x{height}")

print(f"Validated {len(expected)} conversation-activity PNG renders.")
PY

  printf 'Render gallery artifacts:\n  %s\n  %s\n' "$OUTPUT" "$OUTPUT/manifest.json"
  exit 0
fi

if [ "$TARGET" = "failures" ]; then
  OUTPUT="$ROOT/build/render-gallery/failures"
  REQUEST_FILE="$ROOT/build/render-gallery/.failures-output-path"
  rm -rf "$OUTPUT"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  echo "Rendering failures gallery offscreen to $OUTPUT"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    test -only-testing:PickyTests/PickyFailureRenderGalleryTests

  COUNT="$(find "$OUTPUT" -name '*.png' -size +0 | wc -l | tr -d ' ')"
  [ "$COUNT" = 20 ] || { echo "expected 20 failure renders, found $COUNT" >&2; exit 1; }
  printf 'Render gallery artifacts:\n  %s\n' "$OUTPUT"
  exit 0
fi

if [ "$TARGET" = "conversation-context" ]; then
  OUTPUT="$ROOT/build/render-gallery/conversation-context"
  REQUEST_FILE="$ROOT/build/render-gallery/.conversation-context-output-path"
  EXPECTED=(
    context-control-ready-dark-ko.png
    context-popover-ready-dark-ko.png
    context-popover-ready-light-ko.png
    context-popover-unavailable-dark-ko.png
    context-popover-compacting-dark-ko.png
    context-band-ramp-dark-ko.png
    context-band-ramp-light-ko.png
    card-command-hints-dark-ko.png
    card-command-hints-light-ko.png
  )

  rm -rf "$OUTPUT"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  echo "Rendering conversation-context gallery offscreen to $OUTPUT"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    test -only-testing:PickyTests/PickyConversationHeaderRenderGalleryTests

  python3 - "$OUTPUT" "${EXPECTED[@]}" <<'PY'
import json
import struct
import sys
from pathlib import Path

output = Path(sys.argv[1])
expected = sys.argv[2:]
manifest_path = output / "manifest.json"
if not manifest_path.is_file() or manifest_path.stat().st_size == 0:
    raise SystemExit("render gallery is missing a non-empty manifest.json")
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
entries = {scene["file"]: scene for scene in manifest.get("scenes", [])}
if set(entries) != set(expected):
    raise SystemExit(f"manifest scenes differ from expected matrix: {sorted(entries)}")

signature = b"\x89PNG\r\n\x1a\n"
for name in expected:
    path = output / name
    if not path.is_file() or path.stat().st_size == 0:
        raise SystemExit(f"missing or empty render: {path}")
    data = path.read_bytes()
    if data[:8] != signature or data[12:16] != b"IHDR":
        raise SystemExit(f"invalid PNG: {path}")
    width, height = struct.unpack(">II", data[16:24])
    scene = entries[name]
    if width != scene["pixelWidth"] or height != scene["pixelHeight"]:
        raise SystemExit(f"manifest dimension mismatch for {name}: PNG={width}x{height}")

print(f"Validated {len(expected)} conversation-context PNG renders.")
PY

  printf 'Render gallery artifacts:\n  %s\n  %s\n' "$OUTPUT" "$OUTPUT/manifest.json"
  exit 0
fi

if [ "$TARGET" = "conversation-composer" ]; then
  OUTPUT="$ROOT/build/render-gallery/conversation-composer"
  REQUEST_FILE="$ROOT/build/render-gallery/.conversation-composer-output-path"
  EXPECTED=(
    composer-empty-running-dark-ko.png
    composer-one-line-dark-ko.png
    composer-option-follow-up-dark-ko.png
    composer-long-model-dark-ko.png
    composer-four-lines-dark-ko.png
    composer-four-lines-light-ko.png
    composer-model-scope-exact-dark-ko.png
    composer-model-scope-exact-light-ko.png
    composer-model-scope-project-override-dark-ko.png
    composer-model-scope-advanced-dark-ko.png
    composer-model-scope-current-outside-dark-ko.png
    composer-model-picker-loading-dark-ko.png
    composer-thinking-picker-dark-ko.png
    composer-thinking-picker-light-ko.png
    composer-fast-mode-off-dark-ko.png
    composer-fast-mode-off-light-ko.png
    composer-fast-mode-on-dark-ko.png
    composer-fast-mode-on-light-ko.png
    composer-fast-mode-notice-dark-ko.png
    composer-fast-mode-notice-light-ko.png
  )

  rm -rf "$OUTPUT"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  echo "Rendering conversation-composer gallery offscreen to $OUTPUT"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    -derivedDataPath "$HUB_DERIVED_DATA_PATH" \
    test -only-testing:PickyTests/PickyConversationHeaderRenderGalleryTests

  python3 - "$OUTPUT" "${EXPECTED[@]}" <<'PY'
import json
import struct
import sys
from pathlib import Path

output = Path(sys.argv[1])
expected = sys.argv[2:]
manifest_path = output / "manifest.json"
if not manifest_path.is_file() or manifest_path.stat().st_size == 0:
    raise SystemExit("render gallery is missing a non-empty manifest.json")
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
entries = {scene["file"]: scene for scene in manifest.get("scenes", [])}
if set(entries) != set(expected):
    raise SystemExit(f"manifest scenes differ from expected matrix: {sorted(entries)}")

signature = b"\x89PNG\r\n\x1a\n"
for name in expected:
    path = output / name
    if not path.is_file() or path.stat().st_size == 0:
        raise SystemExit(f"missing or empty render: {path}")
    data = path.read_bytes()
    if data[:8] != signature or data[12:16] != b"IHDR":
        raise SystemExit(f"invalid PNG: {path}")
    width, height = struct.unpack(">II", data[16:24])
    scene = entries[name]
    if width != scene["pixelWidth"] or height != scene["pixelHeight"]:
        raise SystemExit(f"manifest dimension mismatch for {name}: PNG={width}x{height}")

print(f"Validated {len(expected)} conversation-composer PNG renders.")
PY

  printf 'Render gallery artifacts:\n  %s\n  %s\n' "$OUTPUT" "$OUTPUT/manifest.json"
  exit 0
fi

if [ "$TARGET" = "messenger-ux" ]; then
  OUTPUT="$ROOT/build/render-gallery/messenger-ux"
  REQUEST_FILE="$ROOT/build/render-gallery/.messenger-ux-output-path"
  EXPECTED=(
    pickle-chat-working-dark-ko.png
    pickle-chat-working-light-ko.png
    pickle-chat-hover-dark-ko.png
    pickle-chat-hover-light-ko.png
    pickle-presence-states-dark-ko.png
    pickle-presence-states-light-ko.png
    translate-original.png
    translate-overlay-dark-ko.png
    translate-overlay-light-ko.png
    translate-replace-dark-ko.png
    translate-replace-light-ko.png
    main-chips-dark-ko.png
  )

  rm -rf "$OUTPUT"
  mkdir -p "$OUTPUT"
  printf '%s\n' "$OUTPUT" > "$REQUEST_FILE"
  trap 'rm -f "$REQUEST_FILE"' EXIT

  echo "Rendering messenger-ux gallery offscreen to $OUTPUT"
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
    -derivedDataPath "$HUB_DERIVED_DATA_PATH" \
    test -only-testing:PickyTests/PickyMessengerUXRenderGalleryTests

  python3 - "$OUTPUT" "${EXPECTED[@]}" <<'PY'
import json
import struct
import sys
from pathlib import Path

output = Path(sys.argv[1])
expected = sys.argv[2:]
manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
entries = {scene["file"]: scene for scene in manifest.get("scenes", [])}
if set(entries) != set(expected):
    raise SystemExit(f"manifest scenes differ from expected matrix: {sorted(entries)}")
for name in expected:
    data = (output / name).read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise SystemExit(f"invalid PNG: {name}")
    width, height = struct.unpack(">II", data[16:24])
    if (width, height) != (entries[name]["pixelWidth"], entries[name]["pixelHeight"]):
        raise SystemExit(f"manifest dimension mismatch for {name}")
print(f"Validated {len(expected)} messenger-ux PNG renders.")
PY

  printf 'Render gallery artifacts:\n  %s\n  %s\n' "$OUTPUT" "$OUTPUT/manifest.json"
  exit 0
fi

if [ "$TARGET" != "dock-group" ]; then
  echo "Usage: $0 {hub|dock-group|messenger-ux|conversation-context|conversation-activity|conversation-composer|tool-history|async-tasks|markdown-reading}" >&2
  exit 64
fi

CHROME_OUTPUT="$ROOT/build/render-gallery/dock-chrome"
CHROME_REQUEST="$ROOT/build/render-gallery/.dock-chrome-output-path"
# Start from an empty directory so a renamed scene cannot linger as a stale PNG.
rm -rf "$CHROME_OUTPUT"
mkdir -p "$CHROME_OUTPUT"
printf '%s\n' "$CHROME_OUTPUT" > "$CHROME_REQUEST"
trap 'rm -f "$CHROME_REQUEST"' EXIT
if pgrep -x xcodebuild >/dev/null; then
  echo "Another xcodebuild is running; wait before rendering the dock." >&2
  exit 75
fi
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
if [[ "$(xcodebuild -version | head -n 1)" != "Xcode 27.1" ]]; then
  echo "The dock gallery requires Xcode 27.1." >&2
  exit 1
fi
echo "Rendering the production list dock offscreen to $CHROME_OUTPUT"
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "$DESTINATION" \
  -derivedDataPath "$HUB_DERIVED_DATA_PATH" test \
  -only-testing:PickyTests/PickyHUDDockChromeTests \
  -only-testing:PickyTests/PickyHUDDockListChromeTests \
  -only-testing:PickyTests/PickyHUDDockMinimizationTests \
  -only-testing:PickyTests/PickyHUDDockMinimizedPresentationTests \
  -only-testing:PickyTests/PickyHUDDockRailPolicyTests \
  -only-testing:PickyTests/PickyHUDDockGroupDropCandidateBuilderTests \
  -only-testing:PickyTests/PickyTests

python3 - "$CHROME_OUTPUT" <<'PY'
import json, struct, sys
from pathlib import Path
output = Path(sys.argv[1])
files = json.loads((output / 'manifest.json').read_text())
expected = {f'{size}-{appearance}-{orientation}-{state}.png'
            for size in ['s', 'm', 'l'] for appearance in ['light', 'dark']
            for orientation in ['vertical', 'horizontal']
            for state in ['collapsed-group', 'expanded-group', 'empty-group', 'empty-dock', 'overflow', 'attention', 'adjacent-groups', 'running-groups',
                          'mail-resting', 'mail-expanded', 'mail-hover', 'alarm-mail']}
expected |= {'minimized-light.png', 'minimized-dark.png'}
expected |= {f'backdrop-{appearance}-{backdrop}.png'
             for appearance in ['light', 'dark'] for backdrop in ['white', 'black']}
if set(files) != expected:
    raise SystemExit(f'Dock chrome gallery does not contain the expected {len(expected)} scenes')
for name in files:
    data = (output / name).read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n' or min(struct.unpack('>II', data[16:24])) <= 0:
        raise SystemExit(f'Invalid dock chrome image: {name}')
print(f'Validated {len(expected)} production dock chrome PNGs.')
PY

printf 'Render gallery artifacts:\n  %s\n  %s\n' \
  "$CHROME_OUTPUT" "$CHROME_OUTPUT/manifest.json"
