#!/usr/bin/env bash
# Renders the Hub guide media (Picky/Resources/HubGuides/guide-*.gif|png) from
# production SwiftUI components with mock data. Steps marked `.native` belong to
# tools/product-content (native-guide-*.png): they are checked, never rewritten. Captions and metadata come from
# docs/guides/*.md via catalog.py, which writes Picky/Resources/hub-guides.json
# first; the renderer then checks that JSON against the clips before touching
# any media. Links the existing Debug module; it does not run xcodebuild,
# launch Picky, or connect to a daemon.
#
#   tools/hub-guides/render-hub-guides.sh            # ko and en
#   tools/hub-guides/render-hub-guides.sh ko         # one language
#   GUIDE_ONLY=voice,pickle tools/hub-guides/render-hub-guides.sh
#   tools/hub-guides/render-hub-guides.sh --validate-catalog   # compile and check only
#   GUIDE_BLOG=picky-vs-cloud-agents GUIDE_BLOG_PWA_DIR=<dir>/pwa tools/hub-guides/render-hub-guides.sh
#                                                    # a picky.day post's stills only (README "Blog stills")
#
# Needs Xcode 27.1, ffmpeg, and a current Debug build in ~/Library/Caches/Picky/AgentDD
# (or PICKY_DERIVED_DATA_PATH). See tools/hub-guides/README.md.
set -euo pipefail
TOOL="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$TOOL" rev-parse --show-toplevel)"
VALIDATE_ONLY=0
if [ "${1:-}" = "--validate-catalog" ]; then VALIDATE_ONLY=1; shift; fi
LANGS=("$@")
[ ${#LANGS[@]} -gt 0 ] || LANGS=(ko en)
DD="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
PRODUCTS="$DD/Build/Products/Debug"
APP="$PRODUCTS/Picky.app"
BINARY="$APP/Contents/MacOS/Picky.debug.dylib"
WORK="$ROOT/build/hub-guides"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
[[ "$(xcodebuild -version)" == Xcode\ 27.1$'\n'* ]] || { echo "Xcode 27.1 required" >&2; exit 1; }
# The shared DerivedData may be rewritten by a running build. A private copy
# (PICKY_DERIVED_DATA_PATH) is safe to read while other builds run.
if [ -z "${PICKY_DERIVED_DATA_PATH:-}" ] && pgrep -x xcodebuild >/dev/null; then
  echo "xcodebuild is running; wait for it or set PICKY_DERIVED_DATA_PATH to a copy" >&2; exit 1
fi
# Blog stills (GUIDE_BLOG=<slug>) are PNGs, so they need no ffmpeg.
[ "$VALIDATE_ONLY" = 1 ] || [ -n "${GUIDE_BLOG:-}" ] || command -v ffmpeg >/dev/null || { echo "ffmpeg required (brew install ffmpeg)" >&2; exit 1; }
[ -f "$BINARY" ] || { echo "missing $BINARY; build the Picky scheme first" >&2; exit 1; }
# A fresh git worktree has new mtimes but may match the build exactly; set
# GUIDE_ALLOW_STALE=1 there after checking `git diff <build-commit> -- Picky`.
if [ "${GUIDE_ALLOW_STALE:-0}" != 1 ]; then
  STALE="$(find "$ROOT/Picky" -name '*.swift' -newer "$BINARY" -print -quit)"
  [ -z "$STALE" ] || { echo "Debug build is older than $STALE; rebuild first" >&2; exit 1; }
fi

if [ "$VALIDATE_ONLY" = 1 ] || [ -n "${GUIDE_BLOG:-}" ]; then
  python3 "$TOOL/catalog.py" --check
else
  # New guide media may not exist until the rendering pass below.
  python3 "$TOOL/catalog.py" --allow-missing-media
fi

HARNESS_ROOT="$(mktemp -d /private/tmp/PickyGuideHarness.XXXXXX)"
cleanup() {
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
    -u -R "$HARNESS_ROOT" >/dev/null 2>&1 || true
  rm -rf "$HARNESS_ROOT"
}
trap cleanup EXIT
HARNESS="$HARNESS_ROOT/Renderer.app"
mkdir -p "$HARNESS/Contents/MacOS" "$HARNESS/Contents/Resources"
cp -R "$APP/Contents/Resources/ko.lproj" "$APP/Contents/Resources/en.lproj" "$APP/Contents/Resources/Assets.car" "$HARNESS/Contents/Resources/"
# The quick-start guides: a card recognizes a quick start's first instruction by its bundled guide's heading.
cp "$APP"/Contents/Resources/quick-start-*.md "$HARNESS/Contents/Resources/"
cat > "$HARNESS/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.picky.guide-render</string>
<key>CFBundleExecutable</key><string>Renderer</string>
<key>CFBundleDevelopmentRegion</key><string>ko</string>
</dict></plist>
PLIST

xcrun swiftc -parse-as-library -enable-testing -swift-version 5 -O \
  -I "$PRODUCTS" -F "$PRODUCTS" "$BINARY" \
  -Xlinker -rpath -Xlinker "$APP/Contents/MacOS" \
  -Xlinker -rpath -Xlinker "$APP/Contents/Frameworks" \
  $(find "$TOOL/Sources" -name '*.swift' | sort) \
  "$ROOT/PickyTests/PickyRenderGalleryRasterizer.swift" \
  "$ROOT/PickyTests/FakePickyAgentClient.swift" \
  "$ROOT/PickyTests/PickyGithubPullRequestFixtures.swift" \
  "$ROOT/PickyTests/PickyProjectionEventFixtures.swift" \
  -o "$HARNESS/Contents/MacOS/Renderer"

if [ "$VALIDATE_ONLY" = 1 ]; then
  # Checks the generated catalog against the clips, then exits before any
  # fixture, render, or media change.
  XCTestConfigurationFilePath="$HARNESS_ROOT/offscreen-fixture" \
  PICKY_PRE_PUSH_UI_EFFECT_TESTS=0 PICKY_UI_TEST_SESSION=offscreen \
    "$HARNESS/Contents/MacOS/Renderer" --validate-catalog "$ROOT/Picky/Resources"
  exit 0
fi

for lang in "${LANGS[@]}"; do
  echo "== $lang"
  # The renderer's own region follows the guide's language, so views that format with the system locale
  # (a clock time on the meeting card) read as they do on a Mac set to that language, whatever this Mac uses.
  case "$lang" in en) region=en_US ;; *) region=ko_KR ;; esac
  # Test isolation keeps production singletons inert. No desktop opt-in.
  # GUIDE_BLOG_PWA_DIR is a capture root with one folder per language (tools/product-content/pwa/capture.mjs).
  if [ -n "${GUIDE_BLOG_PWA_DIR:-}" ]; then pwa_dir="$GUIDE_BLOG_PWA_DIR/$lang"; else pwa_dir="${GUIDE_PWA_DIR:-$WORK/pwa/$lang}"; fi
  GUIDE_LANG="$lang" GUIDE_PWA_DIR="$pwa_dir" \
  XCTestConfigurationFilePath="$HARNESS_ROOT/offscreen-fixture" \
  PICKY_PRE_PUSH_UI_EFFECT_TESTS=0 PICKY_UI_TEST_SESSION=offscreen \
    "$HARNESS/Contents/MacOS/Renderer" "$ROOT/Picky/Resources" "$WORK/$lang" -AppleLocale "$region"
done

if [ -n "${GUIDE_BLOG:-}" ]; then
  echo "Blog stills are in $WORK/<lang>/blog/$GUIDE_BLOG/. Guide media was not touched."
  exit 0
fi

# A full render must leave every media file the catalog names in place.
if [ -z "${GUIDE_ONLY:-}" ] && [[ " ${LANGS[*]} " == *" ko "* && " ${LANGS[*]} " == *" en "* ]]; then
  python3 "$TOOL/catalog.py" --check
else
  echo "Partial render; run 'python3 tools/hub-guides/catalog.py --check' once all media exists."
fi

python3 "$TOOL/preview.py"
