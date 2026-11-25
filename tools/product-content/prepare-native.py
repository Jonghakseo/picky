#!/usr/bin/env python3
"""Generate the Swift adapters the native renderer links, under build/product-content/src.

Nothing in Picky/ or tools/ is modified. Two kinds of adapters are produced:

* Verbatim copies of private production declarations that a separate module cannot
  reference (the cursor mascot and voice bubble in BlueCursorView.swift, the report
  window frames in IntermediateResults.swift). Their signatures are looked up by text;
  if the source moves, this script fails instead of drawing a lookalike.
* StageCompositor.generated.swift: the hub-guides stage compositor with a fixed list of
  exact-match substitutions (single shared wallpaper, spreadsheet browser content,
  unclipped poster windows). Each substitution must match exactly once.
"""
from pathlib import Path
import datetime
import hashlib
import json
import os
import subprocess

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(os.environ.get("PICKY_PRODUCT_CONTENT_OUT", ROOT / "build/product-content")).resolve()
SRC = OUT / "src"
SRC.mkdir(parents=True, exist_ok=True)


def declaration(text, signature):
    """Return the balanced-brace declaration that starts at `signature`."""
    if text.count(signature) != 1:
        raise SystemExit(f"Expected exactly one '{signature}'. The production source changed; update prepare-native.py.")
    start = text.index(signature)
    opening = text.index("{", start)
    depth = 0
    # These selected UI declarations have balanced braces even inside string literals.
    for i in range(opening, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    raise SystemExit(f"Unbalanced declaration for {signature}")


cursor_file = ROOT / "Picky/Overlay/BlueCursorView.swift"
cursor_text = cursor_file.read_text()
signatures = [
    "private struct PickyCursorStyle:",
    "private struct PickyCursorMascotView:",
    "private enum PickyCursorMascotExpression",
    "private struct VoicePromptCursorBubbleView:",
]
parts = [declaration(cursor_text, s) for s in signatures]
wrappers = '''
// Wrappers call the exact private production declarations above. No UI restyling.
struct NativeCursorMascot: View {
    let state: StageCursorState
    var body: some View {
        let style = PickyCursorStyle()
        let voice: CompanionVoiceState = switch state { case .idle: .idle; case .listening: .listening; case .processing: .processing; case .responding: .responding }
        let tint: Color = switch state { case .idle: style.cursorColor; case .listening: style.listeningColor; case .processing: style.processingColor; case .responding: style.respondingColor }
        PickyCursorMascotView(style: style, tint: tint, voiceState: voice,
            idleAnimationsEnabled: false, isStartled: false, reduceMotion: true)
    }
}
struct NativeVoicePrompt: View {
    let text: String
    var body: some View {
        VoicePromptCursorBubbleView(text: text, textWidth: PickyBubbleLayout.textWidth(
            for: text, font: .systemFont(ofSize: 11, weight: .medium), maxWidth: 282))
    }
}
'''
(SRC / "NativeCursorSource.generated.swift").write_text(
    "// Verbatim private production declarations extracted at render preparation.\nimport AppKit\nimport SwiftUI\n@testable import Picky\n\n"
    + "\n\n".join(parts)
    + wrappers
)

report_file = ROOT / "tools/hub-guides/Sources/Guides/Levels/IntermediateResults.swift"
(SRC / "NativeWindowSource.generated.swift").write_text(
    "// Existing guide window frames; Picky report contents remain production.\nimport AppKit\nimport SwiftUI\n@testable import Picky\n"
    + declaration(report_file.read_text(), "struct IntermediateWindow<")
    + "\n\n"
    + declaration(report_file.read_text(), "struct IntermediateTitlelessWindow<")
)

# Adapt only the staged desktop, never a Picky component. Posters share one
# wallpaper; guide frames still show the desktop backdrop and menu bar.
compositor = ROOT / "tools/hub-guides/Sources/Stage/StageCompositor.swift"
stage = compositor.read_text()
replacements = {
    'tr("acme.com/pricing", "acme.co.kr/pricing")': '"docs.google.com/spreadsheets"',
    "    var showBrowser = true": "    var showBrowser = true\n    var showBackdrop = true",
    '            LayerImage(name: "wallpaper")': '            if state.showBackdrop { LayerImage(name: "wallpaper") }',
    '            LayerImage(name: state.menubar)': '            if state.showBackdrop { LayerImage(name: state.menubar) }',
    "        let ox = min(0, max(minX, size.width / 2 - camera.focus.x * s))": "        let ox = state.showBackdrop ? min(0, max(minX, size.width / 2 - camera.focus.x * s)) : size.width / 2 - camera.focus.x * s",
    "        let oy = min(0, max(minY, size.height / 2 - camera.focus.y * s))": "        let oy = state.showBackdrop ? min(0, max(minY, size.height / 2 - camera.focus.y * s)) : size.height / 2 - camera.focus.y * s",
    "    var showBrowser = true\n    var showBackdrop = true": '    var showBrowser = true\n    var showBackdrop = true\n    var browserLayer = "browser"',
    '        LayerImage(name: "browser")': "        LayerImage(name: state.browserLayer)",
    "struct StageBrowser: View {\n    var body: some View {": 'struct StageBrowser: View {\n    var contentLayer = "landing"\n    var body: some View {',
    '            LayerImage(name: "landing")': "            LayerImage(name: contentLayer)",
    "        .frame(width: StageLandingPage.size.width)": "        .frame(width: ContentSaaSPage.size.width)",
    "CGPoint(x: DesktopState.browserOrigin.x - 40, y: DesktopState.browserOrigin.y - 40)": "CGPoint(x: DesktopState.browserOrigin.x - 80, y: DesktopState.browserOrigin.y - 80)",
    "        .padding(40)": "        .padding(80)",
    "        .frame(width: DesktopState.size.width, height: DesktopState.size.height, alignment: .topLeading)\n        .clipped()": "        .frame(width: DesktopState.size.width, height: DesktopState.size.height, alignment: .topLeading)\n        .clippedToDesktop(state.showBackdrop)",
    "            .frame(width: size.width, height: size.height, alignment: .topLeading)\n            .clipped()": "            .frame(width: size.width, height: size.height, alignment: .topLeading)\n            .clippedToDesktop(state.showBackdrop)",
}
for old, new in replacements.items():
    # The two showBrowser rewrites chain on purpose; count against the evolving text.
    if stage.count(old) != 1:
        raise SystemExit(f"StageCompositor.swift changed; '{old[:70]}' must match exactly once (found {stage.count(old)}). Update prepare-native.py.")
    stage = stage.replace(old, new)
stage += """

extension View {
    // Guide viewports end at the display edge. Poster windows float directly
    // on the shared canvas, so their shadows must not be cut to a second box.
    @ViewBuilder func clippedToDesktop(_ enabled: Bool) -> some View {
        if enabled { self.clipped() } else { self }
    }
}
"""
(SRC / "StageCompositor.generated.swift").write_text(stage)

(OUT / "source-provenance.json").write_text(
    json.dumps(
        {
            "checkout": subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip(),
            "preparedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "cursorSource": str(cursor_file.relative_to(ROOT)),
            "cursorSourceSHA256": hashlib.sha256(cursor_file.read_bytes()).hexdigest(),
            "extractedDeclarations": ["PickyCursorStyle", "PickyCursorMascotView", "PickyCursorMascotExpression", "VoicePromptCursorBubbleView", "IntermediateWindow", "IntermediateTitlelessWindow"],
            "privateViews": "Compiled verbatim from current production source; not manually redrawn.",
            "stagedOnly": ["single wallpaper", "quote and note documents", "macOS browser frame and pointer", "phone hardware bezel"],
            "externalScreen": "High-fidelity Google Sheets-style mockup (tools/product-content/sheets). Not a capture of the Google service.",
            "runtime": "Offscreen production components with inert fixture data, not a recording of an AI turn.",
        },
        ensure_ascii=False,
        indent=2,
    )
    + "\n"
)
print(f"Prepared native-source adapters in {SRC}")
