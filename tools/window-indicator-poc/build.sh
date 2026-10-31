#!/bin/bash
# Builds the PoC tools into the work folder (default build/window-indicator-poc, override with WI_POC_WORK).
# `build.sh harness` also builds Harness.app against the Debug Picky build in PICKY_DERIVED_DATA_PATH
# (default ~/Library/Caches/Picky/AgentDD), which must include PickyDeviceControlWindowIndicatorController.
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
P="${WI_POC_WORK:-$(cd "$SRC/../.." && pwd)/build/window-indicator-poc}"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
mkdir -p "$P"
cd "$SRC"
xcrun swiftc -swift-version 5 -O -parse-as-library Shared.swift Target.swift -o "$P/target"
xcrun swiftc -swift-version 5 -O -parse-as-library Shared.swift Overlay.swift -o "$P/overlay"
xcrun swiftc -swift-version 5 -O -parse-as-library Shared.swift ZOrder.swift -o "$P/zorder"
xcrun swiftc -swift-version 5 -O -parse-as-library Capture.swift -o "$P/capture"
xcrun swiftc -swift-version 5 -O -parse-as-library Drag.swift -o "$P/drag"
xcrun swiftc session.swift -o "$P/session"
echo "built tools in $P"

[ "${1:-}" = harness ] || exit 0
DD="${PICKY_DERIVED_DATA_PATH:-$HOME/Library/Caches/Picky/AgentDD}"
PRODUCTS="$DD/Build/Products/Debug"
APP="$PRODUCTS/Picky.app"
BINARY="$APP/Contents/MacOS/Picky.debug.dylib"
[ -f "$BINARY" ] || { echo "No Debug Picky build in $DD. Build Picky first." >&2; exit 1; }
H="$P/Harness.app"
rm -rf "$H"
mkdir -p "$H/Contents/MacOS" "$H/Contents/Resources"
cp -R "$APP/Contents/Resources/ko.lproj" "$APP/Contents/Resources/en.lproj" "$APP/Contents/Resources/Assets.car" \
  "$H/Contents/Resources/"
cat > "$H/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.picky.window-indicator-harness</string>
<key>CFBundleExecutable</key><string>Harness</string>
<key>CFBundleDevelopmentRegion</key><string>en</string>
</dict></plist>
PLIST
xcrun swiftc -parse-as-library -enable-testing -swift-version 5 -I "$PRODUCTS" -F "$PRODUCTS" "$BINARY" \
  -Xlinker -rpath -Xlinker "$APP/Contents/MacOS" -Xlinker -rpath -Xlinker "$APP/Contents/Frameworks" \
  "$SRC/Harness.swift" -o "$H/Contents/MacOS/Harness"
echo "built $H"
