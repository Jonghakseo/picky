#!/usr/bin/env bash
# Builds "Picky Drag POC.app" (its own bundle id, so Picky's own grants are never touched).
#   tools/permission-drag-poc/build.sh [output folder]
# PICKY_POC_IDENTITY picks a signing identity; the default "-" signs ad hoc, and then every
# rebuild needs the grants again.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
OUT="${1:-$ROOT/build/permission-drag-poc}"
APP="$OUT/Picky Drag POC.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}" xcrun swiftc \
  -O -swift-version 5 -target arm64-apple-macos14.2 "$HERE"/Sources/*.swift -o "$APP/Contents/MacOS/PickyDragPOC"
# Picky's own icon with an orange "POC" badge, so the list entry cannot be mistaken for Picky.
swift "$HERE/make-icon.swift" "$ROOT" "$OUT/icon.iconset"
iconutil -c icns "$OUT/icon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.jonghakseo.picky.dragpoc</string>
<key>CFBundleName</key><string>Picky Drag POC</string>
<key>CFBundleExecutable</key><string>PickyDragPOC</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.2</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSMicrophoneUsageDescription</key><string>Permission test only.</string>
<key>NSSpeechRecognitionUsageDescription</key><string>Permission test only.</string>
</dict></plist>
PLIST
codesign --force --options runtime --sign "${PICKY_POC_IDENTITY:--}" "$APP"
echo "$APP"
