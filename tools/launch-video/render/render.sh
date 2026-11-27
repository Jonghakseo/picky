#!/usr/bin/env bash
# Renders film D ("PR 챙기는 법") from production Picky views with a fictional pull request: one 3840×2160 PNG per named state
# (a 1920×1080-point desktop at 2x) in tools/launch-video/public/shots/<lang>/features/d-render/. The method is the github-pr
# Hub guide's (tools/hub-guides); this tool copies from it and never edits it. Links the existing Debug module; it does not run
# xcodebuild, launch Picky, or connect to a daemon.
#
#   tools/launch-video/render/render.sh                    # every state, Korean
#   FILM_ONLY=card,review tools/launch-video/render/render.sh
#   PICKY_DERIVED_DATA_PATH=/private/tmp/PickyFilmDD.xxxx FILM_ALLOW_STALE=1 tools/launch-video/render/render.sh
#
# FILM_OPT=-Onone builds the renderer without optimization, so a failed precondition prints its message.
#
# Needs Xcode 27.1 and a current Debug build in ~/Library/Caches/Picky/AgentDD (or PICKY_DERIVED_DATA_PATH, a frozen copy:
# see tools/hub-guides/README.md, "Re-render"). Intermediate layers go to build/launch-video/render/<lang>/layers.
set -euo pipefail
TOOL="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$TOOL" rev-parse --show-toplevel)"
LANG_CODE="${FILM_LANG:-ko}"
case "$LANG_CODE" in ko) region=ko_KR ;; en) region=en_US ;; *) echo "FILM_LANG is ko or en" >&2; exit 2 ;; esac
DD="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
PRODUCTS="$DD/Build/Products/Debug"
APP="$PRODUCTS/Picky.app"
BINARY="$APP/Contents/MacOS/Picky.debug.dylib"
OUT="$ROOT/tools/launch-video/public/shots/$LANG_CODE/features/d-render"
WORK="$ROOT/build/launch-video/render/$LANG_CODE"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
[[ "$(xcodebuild -version)" == Xcode\ 27.1$'\n'* ]] || { echo "Xcode 27.1 required" >&2; exit 1; }
# The shared DerivedData may be rewritten by a running build; a private copy is safe to read meanwhile.
if [ -z "${PICKY_DERIVED_DATA_PATH:-}" ] && pgrep -x xcodebuild >/dev/null; then
  echo "xcodebuild is running; wait for it or set PICKY_DERIVED_DATA_PATH to a copy" >&2; exit 1
fi
[ -f "$BINARY" ] || { echo "missing $BINARY; build the Picky scheme first" >&2; exit 1; }
# A copy has new mtimes; set FILM_ALLOW_STALE=1 after checking `git diff <build-commit> -- Picky PickyTests` is empty.
if [ "${FILM_ALLOW_STALE:-0}" != 1 ]; then
  STALE="$(find "$ROOT/Picky" -name '*.swift' -newer "$BINARY" -print -quit)"
  [ -z "$STALE" ] || { echo "Debug build is older than $STALE; rebuild first" >&2; exit 1; }
fi

HARNESS_ROOT="$(mktemp -d /private/tmp/PickyFilmHarness.XXXXXX)"
cleanup() {
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
    -u -R "$HARNESS_ROOT" >/dev/null 2>&1 || true
  rm -rf "$HARNESS_ROOT"
}
trap cleanup EXIT
HARNESS="$HARNESS_ROOT/FilmRenderer.app"
mkdir -p "$HARNESS/Contents/MacOS" "$HARNESS/Contents/Resources" "$OUT" "$WORK/layers"
cp -R "$APP/Contents/Resources/ko.lproj" "$APP/Contents/Resources/en.lproj" "$APP/Contents/Resources/Assets.car" "$HARNESS/Contents/Resources/"
cat > "$HARNESS/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.picky.film-render</string>
<key>CFBundleExecutable</key><string>FilmRenderer</string>
<key>CFBundleDevelopmentRegion</key><string>ko</string>
</dict></plist>
PLIST

xcrun swiftc -parse-as-library -enable-testing -swift-version 5 ${FILM_OPT:--O} \
  -I "$PRODUCTS" -F "$PRODUCTS" "$BINARY" \
  -Xlinker -rpath -Xlinker "$APP/Contents/MacOS" \
  -Xlinker -rpath -Xlinker "$APP/Contents/Frameworks" \
  $(find "$TOOL/Sources" -name '*.swift' | sort) \
  "$ROOT/PickyTests/PickyRenderGalleryRasterizer.swift" \
  "$ROOT/PickyTests/FakePickyAgentClient.swift" \
  "$ROOT/PickyTests/PickyGithubPullRequestFixtures.swift" \
  -o "$HARNESS/Contents/MacOS/FilmRenderer"

# Test isolation keeps production singletons inert. No desktop opt-in.
FILM_LANG="$LANG_CODE" \
XCTestConfigurationFilePath="$HARNESS_ROOT/offscreen-fixture" \
PICKY_PRE_PUSH_UI_EFFECT_TESTS=0 PICKY_UI_TEST_SESSION=offscreen \
  "$HARNESS/Contents/MacOS/FilmRenderer" "$OUT" "$WORK/layers" -AppleLocale "$region"
