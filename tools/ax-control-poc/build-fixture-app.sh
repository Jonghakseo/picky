#!/usr/bin/env bash
#
# Builds the PoC fixture (fixture-app.swift) as a .app bundle whose bundle identifier is
# `day.picky.devctl.fixture`, the one PickyDeviceControlLiveTests drives. Nothing is launched.
#
# Usage: tools/ax-control-poc/build-fixture-app.sh [output-dir]   (default /tmp/axpoc)
#
# The bundle name stays different from the fixture's own "Fixture" menu: the system titles the app menu
# after it, and two top-level menus with one title make `invoke_menu` refuse the path as ambiguous.
#
# Run the fixture straight from the bundle (not through LaunchServices) so it keeps the argument
# it needs and never activates itself:
#   <output-dir>/Fixture.app/Contents/MacOS/fixture <output-dir>/Fixture.app/Contents/Resources/fixture.html

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="${1:-/tmp/axpoc}"
app="$out/Fixture.app"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -O "$here/fixture-app.swift" -o "$app/Contents/MacOS/fixture"
cp "$here/fixture.html" "$app/Contents/Resources/fixture.html"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>day.picky.devctl.fixture</string>
  <key>CFBundleName</key><string>AXPOCApp</string>
  <key>CFBundleExecutable</key><string>fixture</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$app" >/dev/null 2>&1 || true

echo "$app"
