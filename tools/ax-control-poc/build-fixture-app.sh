#!/usr/bin/env bash
#
# Builds the PoC fixture (fixture-app.swift) as a .app bundle whose bundle identifier is
# `day.picky.devctl.fixture`, the one PickyDeviceControlLiveTests drives, the holder (holder-app.swift,
# `day.picky.devctl.holder`), and the edit probe (edit-probe-app.swift, `day.picky.devctl.editprobe`) that
# engine-check.py drives, and the panel probe (panel-probe-app.swift, `day.picky.devctl.panelprobe`). Nothing is launched.
#
# Usage: tools/ax-control-poc/build-fixture-app.sh [output-dir]   (default /tmp/axpoc)
#
# The bundle name stays different from the fixture's own "Fixture" menu: the system titles the app menu
# after it, and two top-level menus with one title make `invoke_menu` refuse the path as ambiguous.
#
# Open the fixture in the background, with the argument it needs and its state lines in a file:
#   open -g -n -o <log> <output-dir>/Fixture.app --args <output-dir>/Fixture.app/Contents/Resources/fixture.html
# Started straight from the bundle (<output-dir>/Fixture.app/Contents/MacOS/fixture <html>) it activates as it
# comes up when the shell belongs to the front app, and takes the user's keyboard focus.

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

# The holder: a second regular app (day.picky.devctl.holder) that stands in for the user's front app in the
# front-app restore check. Run <output-dir>/Holder.app/Contents/MacOS/holder, then activate it from outside.
holder="$out/Holder.app"
rm -rf "$holder"
mkdir -p "$holder/Contents/MacOS"
swiftc -O "$here/holder-app.swift" -o "$holder/Contents/MacOS/holder"
cat > "$holder/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>day.picky.devctl.holder</string>
  <key>CFBundleName</key><string>AXPOCHolder</string>
  <key>CFBundleExecutable</key><string>holder</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$holder" >/dev/null 2>&1 || true

# The edit probe: prints every editing callback it gets, so a set_value or a key can be judged by what the app saw.
probe="$out/EditProbe.app"
rm -rf "$probe"
mkdir -p "$probe/Contents/MacOS"
swiftc -O "$here/edit-probe-app.swift" -o "$probe/Contents/MacOS/editprobe"
cat > "$probe/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>day.picky.devctl.editprobe</string>
  <key>CFBundleName</key><string>AXPOCEditProbe</string>
  <key>CFBundleExecutable</key><string>editprobe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$probe" >/dev/null 2>&1 || true

# The panel probe (day.picky.devctl.panelprobe): a popup menu window, an alert, and an Open panel. Signed sandboxed, so
# its Open panel comes from the system's panel service, as a sandboxed app's (Telegram's) does.
panel="$out/PanelProbe.app"
rm -rf "$panel"
mkdir -p "$panel/Contents/MacOS"
swiftc -O -target "$(uname -m)-apple-macos14.0" "$here/panel-probe-app.swift" -o "$panel/Contents/MacOS/panelprobe"
cat > "$panel/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>day.picky.devctl.panelprobe</string>
  <key>CFBundleName</key><string>PanelProbe</string>
  <key>CFBundleExecutable</key><string>panelprobe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
entitlements="$(mktemp)"
cat > "$entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.app-sandbox</key><true/>
  <key>com.apple.security.files.user-selected.read-only</key><true/>
</dict></plist>
PLIST
codesign --force --sign - --entitlements "$entitlements" "$panel" >/dev/null 2>&1 || true
rm -f "$entitlements"

echo "$app"
echo "$holder"
echo "$probe"
echo "$panel"
