#!/usr/bin/env bash
# Renders the landing and Hub guide images from production SwiftUI
# components with inert fixture data. Writes only under build/product-content
# (or $PICKY_PRODUCT_CONTENT_OUT), plus a throwaway sample repository that it
# removes again (/Users/Shared/shop, or $PICKY_PRODUCT_CONTENT_DEV_REPO). It never
# edits Picky/, assets/, docs/ or picky-day/, does not run xcodebuild, launch
# Picky, or connect to a daemon.
#
#   tools/product-content/render.sh              # ko and en: layers, frames, screenshots, guide stills
#   tools/product-content/render.sh --hub-only   # only the Hub guide pages, reusing earlier frames
#   tools/product-content/render.sh --skip-dev   # everything except the coding scenes (09-11)
#
# Prerequisites and the full sequence are in tools/product-content/README.md.
set -euo pipefail
TOOL="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$TOOL" rev-parse --show-toplevel)"
OUT="$(cd "$ROOT" && mkdir -p "${PICKY_PRODUCT_CONTENT_OUT:-build/product-content}" && cd "${PICKY_PRODUCT_CONTENT_OUT:-build/product-content}" && pwd)"
export PICKY_PRODUCT_CONTENT_OUT="$OUT"
DD="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
PRODUCTS="$DD/Build/Products/Debug"
APP="$PRODUCTS/Picky.app"
BINARY="$APP/Contents/MacOS/Picky.debug.dylib"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
[[ "$(xcodebuild -version)" == Xcode\ 27.1$'\n'* ]] || { echo "Xcode 27.1 required" >&2; exit 1; }

# Fixed inputs that earlier steps produce. Fail before any rendering if one is missing.
for lang in ko en; do
  for file in "sheets/$lang/menu.png" "sheets/$lang/setup.png" "sheets/$lang/manifest.json" "pwa/$lang/pwa-rooms-dark.png" "pwa/$lang/pwa-room-quote-dark.png"; do
    [ -f "$OUT/$file" ] || { echo "missing $OUT/$file; run node tools/product-content/sheets/capture.mjs and pwa/capture.mjs first" >&2; exit 1; }
  done
done
[ -f "$ROOT/Picky/Resources/hub-guides.json" ] || { echo "missing Picky/Resources/hub-guides.json; run python3 tools/hub-guides/catalog.py" >&2; exit 1; }

# The shared DerivedData may be rewritten by a running build. A private copy
# (PICKY_DERIVED_DATA_PATH) is safe to read while other builds run.
python3 - "$DD" "$ROOT" "$BINARY" <<'PY'
from pathlib import Path
import re, subprocess, sys
selected, root, binary = map(Path, sys.argv[1:])
selected = selected.resolve()
for pid in subprocess.run(['pgrep', '-x', 'xcodebuild'], text=True, capture_output=True).stdout.split():
    command = subprocess.run(['ps', '-p', pid, '-o', 'command='], text=True, capture_output=True).stdout
    match = re.search(r'-derivedDataPath\s+(\S+)', command)
    if not match or Path(match.group(1)).resolve() == selected:
        raise SystemExit('Selected build products may be in use; wait for the build.')
if not binary.is_file():
    raise SystemExit(f'Missing {binary}; run the standard incremental Debug build in the shared DerivedData.')
# Guard compiled Swift, project configuration and native localization/assets. Guide PNG mtimes are
# irrelevant: the bundle's guide media and catalog are injected below from the working tree.
files = list((root / 'Picky').rglob('*.swift')) + [root / 'Picky.xcodeproj/project.pbxproj', root / 'Picky/Resources/Localizable.xcstrings']
assets = root / 'Picky/Assets.xcassets'
if assets.exists():
    files += list(assets.rglob('*'))
stale = [str(p.relative_to(root)) for p in files if p.is_file() and p.stat().st_mtime > binary.stat().st_mtime]
if stale:
    raise SystemExit('Debug module may be stale: ' + ', '.join(stale[:8]))
PY

python3 "$TOOL/prepare-native.py"

# Throwaway repository for the review and terminal scenes. Its path shows in the
# terminal panel's header. dev-repo.sh refuses a folder it did not create.
export PICKY_PRODUCT_CONTENT_DEV_REPO="${PICKY_PRODUCT_CONTENT_DEV_REPO:-/Users/Shared/shop}"
"$TOOL/dev-repo.sh" "$PICKY_PRODUCT_CONTENT_DEV_REPO"

HARNESS_ROOT="$(mktemp -d /private/tmp/PickyContentHarness.XXXXXX)"
cleanup() {
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u -R "$HARNESS_ROOT" >/dev/null 2>&1 || true
  rm -rf "$HARNESS_ROOT"
  if [ -f "$PICKY_PRODUCT_CONTENT_DEV_REPO/.git/picky-product-content-demo" ]; then rm -rf "$PICKY_PRODUCT_CONTENT_DEV_REPO"; fi
}
trap cleanup EXIT
HARNESS="$HARNESS_ROOT/Renderer.app"
RES="$HARNESS/Contents/Resources"
mkdir -p "$HARNESS/Contents/MacOS" "$RES"
cp -R "$APP/Contents/Resources/ko.lproj" "$APP/Contents/Resources/en.lproj" "$APP/Contents/Resources/Assets.car" "$RES/"
# Working-tree catalog and legacy guide media, so the production catalog resolves every
# step. Guide stills this tool renders are written over/next to them at render time.
clone() { cp -c "$@" 2>/dev/null || cp "$@"; }
clone "$ROOT/Picky/Resources/hub-guides.json" "$ROOT"/Picky/Resources/quick-start-*.md "$RES/"
for media in "$ROOT"/Picky/Resources/HubGuides/*.png "$ROOT"/Picky/Resources/HubGuides/*.gif; do
  [ -f "$media" ] && clone "$media" "$RES/"
done
cat > "$HARNESS/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.picky.product-content</string><key>CFBundleExecutable</key><string>Renderer</string><key>CFBundleDevelopmentRegion</key><string>ko</string></dict></plist>
PLIST
BINARY_HASH="$(shasum -a 256 "$BINARY" | awk '{print $1}')"
xcrun swiftc -parse-as-library -enable-testing -swift-version 5 -O \
  -I "$PRODUCTS" -F "$PRODUCTS" "$BINARY" \
  -Xlinker -rpath -Xlinker "$APP/Contents/MacOS" \
  -Xlinker -rpath -Xlinker "$APP/Contents/Frameworks" \
  "$ROOT/tools/hub-guides/Sources/Stage/StageFixtures.swift" \
  "$ROOT/tools/hub-guides/Sources/Stage/StageLayers.swift" \
  "$ROOT/tools/hub-guides/Sources/Stage/StageHub.swift" \
  "$ROOT/tools/hub-guides/Sources/Stage/StagePhoneFrame.swift" \
  "$ROOT/tools/hub-guides/Sources/Guides/GuideCore.swift" \
  "$ROOT/tools/hub-guides/Sources/Guides/GuideCopy.swift" \
  "$ROOT/tools/hub-guides/Sources/Guides/Levels/IntermediateSupport.swift" \
  "$TOOL"/swift/*.swift \
  "$OUT"/src/*.swift \
  "$ROOT/PickyTests/PickyRenderGalleryRasterizer.swift" \
  "$ROOT/PickyTests/FakePickyAgentClient.swift" \
  -o "$HARNESS/Contents/MacOS/Renderer"
for lang in ko en; do
  echo "=== native $lang ==="
  # Test isolation keeps production singletons inert. No desktop opt-in.
  GUIDE_LANG="$lang" XCTestConfigurationFilePath="$HARNESS_ROOT/offscreen-fixture" \
  PICKY_PRE_PUSH_UI_EFFECT_TESTS=0 PICKY_UI_TEST_SESSION=offscreen \
    "$HARNESS/Contents/MacOS/Renderer" "$OUT" "$ROOT" "$@"
done
[ "$BINARY_HASH" = "$(shasum -a 256 "$BINARY" | awk '{print $1}')" ] || { echo 'Production binary changed during rendering' >&2; exit 1; }
python3 - "$OUT" "$BINARY" "$TOOL" <<'PY'
from pathlib import Path
import json, hashlib, subprocess, sys, datetime
out, binary, tool = map(Path, sys.argv[1:])
data = json.loads((out / 'source-provenance.json').read_text())
data.update(
    renderedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),
    productionBinary=str(binary),
    productionBinarySHA256=hashlib.sha256(binary.read_bytes()).hexdigest(),
    xcode=subprocess.check_output(['xcodebuild', '-version'], text=True).strip(),
    noAppLaunch=True,
    noDaemonConnection=True,
)
data['renderSources'] = {str(p.relative_to(tool.parent.parent)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((tool / 'swift').glob('*.swift'))}
(out / 'render-provenance.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
print(f'Rendered into {out}. Nothing was exported or applied; run tools/product-content/export.py.')
PY
