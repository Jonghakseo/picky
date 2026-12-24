#!/usr/bin/env bash
# Records what the Mac's own overlay geometry answers, for web/ui/src/overlay/geometry/swift-answers.test.ts. Compiles single
# declarations of the Swift sources with swiftc: no Xcode project, no app, nothing on screen. Run it again after a change of the
# Swift geometry; the test then fails until the port agrees.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../../../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-overlay-swift.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"
VIEW=Picky/Overlay/PickyAgentAnnotationOverlayView.swift
TEXT=Picky/Overlay/PickyAnnotationTextOverlayView.swift
REPLACE=Picky/Overlay/ReplaceText/PickyReplaceTextStyle.swift
STYLE=Picky/Overlay/PickyAnnotationVisualStyle.swift
MOTION=Picky/Overlay/PickyPointerMotionPolicy.swift
python3 scripts/interaction-fixture/extract.py \
  "Picky/Interaction/PickyInteractionState.swift::struct PickyAgentAnnotation" \
  "Picky/Protocol/PickyVisualNarrationProtocol.swift::enum PickyAnnotationOverlayShape" \
  "$STYLE::struct PickyScreenshotSampleColor" "$STYLE::enum PickyAnnotationPaletteRole" "$STYLE::enum PickyAnnotationKeylineTone" "$STYLE::struct PickyAnnotationVisualStyle" \
  "$REPLACE::struct PickyReplaceTextStyle" "$REPLACE::enum PickyReplaceTextAppearance" "$REPLACE::struct PickyReplaceTextLayout" "$REPLACE::enum PickyReplaceTextFitPolicy" \
  "$TEXT::struct PickyAnnotationTextItem" "$TEXT::enum PickyAnnotationTextLayoutPolicy" \
  "$VIEW::enum PickyAnnotationLabelGeometry" "$VIEW::private enum PickyAgentAnnotationOverlayStyle" "$VIEW::enum PickyAnnotationSpotlightMaskGeometry" \
  "$VIEW::struct PickyRoughPath" "$VIEW::enum PickyRoughPathCommand" "$VIEW::enum PickyAnnotationRoughGeometry" "$VIEW::private struct PickySeededRandom" \
  "$MOTION::struct PickyPointerFlightPace" "$MOTION::enum PickyPointerMotionPolicy" \
  | sed 's/^import Foundation$/import AppKit; import SwiftUI/' > "$WORK/Extracted.swift"
cp "$HERE/Record.swift" "$WORK/main.swift"
xcrun swiftc -suppress-warnings -o "$WORK/record" "$WORK/main.swift" "$WORK/Extracted.swift" \
  Picky/Overlay/{PickyAnnotationPathGeometry,PickyOverlayGeometry,PickyCursorBubblePlacement}.swift
"$WORK/record" > web/ui/src/overlay/testing/swift-answers.json
echo "recorded web/ui/src/overlay/testing/swift-answers.json"
