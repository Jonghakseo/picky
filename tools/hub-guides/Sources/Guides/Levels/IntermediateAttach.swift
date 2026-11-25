// attach-mention: file drops, `@` file mentions, and `/` slash commands in the Pickle composer.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    // MARK: Copy and mock data

    static var attachFileName: String { "checkout-error.png" }

    /// The composer drops attachment paths that do not exist, so the chip needs a real (tiny) file.
    static func makeAttachmentFiles() throws -> [String] {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("IntermediateGuides-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let image = NSImage(size: NSSize(width: 160, height: 100))
        image.lockFocus(); NSColor(calibratedRed: 0.95, green: 0.35, blue: 0.35, alpha: 1).setFill(); NSRect(x: 0, y: 0, width: 160, height: 100).fill(); image.unlockFocus()
        let png = NSBitmapImageRep(data: image.tiffRepresentation!)!.representation(using: .png, properties: [:])!
        let imageURL = dir.appendingPathComponent("checkout-error.png")
        try png.write(to: imageURL)
        return [imageURL.path]
    }

    static var mentionBase: String { tr("에러 원인은 ", "The error comes from ") }
    /// Draft text and the suggestions that show for it (Pi's file provider: label is the entry name, description its relative path).
    static var mentionStates: [(draft: String, prefix: String?, items: [PickyAutocompleteItem])] { [
        (mentionBase, nil, []),
        (mentionBase + "@", "@", [
            .init(value: "@src/", label: "src/", description: "src/"),
            .init(value: "@tests/", label: "tests/", description: "tests/"),
            .init(value: "@package.json", label: "package.json", description: "package.json"),
            .init(value: "@README.md", label: "README.md", description: "README.md"),
        ]),
        (mentionBase + "@c", "@c", [
            .init(value: "@src/checkout.ts", label: "checkout.ts", description: "src/checkout.ts"),
            .init(value: "@src/cart.ts", label: "cart.ts", description: "src/cart.ts"),
            .init(value: "@tests/checkout.spec.ts", label: "checkout.spec.ts", description: "tests/checkout.spec.ts"),
            .init(value: "@src/components/", label: "components/", description: "src/components/"),
        ]),
        (mentionBase + "@che", "@che", [
            .init(value: "@src/checkout.ts", label: "checkout.ts", description: "src/checkout.ts"),
            .init(value: "@tests/checkout.spec.ts", label: "checkout.spec.ts", description: "tests/checkout.spec.ts"),
            .init(value: "@src/checkout/", label: "checkout/", description: "src/checkout/"),
        ]),
        (mentionBase + "@src/checkout.ts ", nil, []),
    ] }

    /// Picky's built-ins with Pi's own English descriptions, in both languages (`PICKY_BUILTIN_SLASH_COMMANDS` and `tree`, which
    /// a Pickle with a session file has, in `agentd/src/runtime/pi-autocomplete-provider.ts`).
    static var slashCommands: [PickySlashCommand] { [
        PickySlashCommand(name: "new", description: "Start a fresh Pi session in this Picky card", source: .builtin),
        PickySlashCommand(name: "name", description: "Set the Pi session display name (usage: /name <session name>)", source: .builtin),
        PickySlashCommand(name: "compact", description: "Manually compact the session context (optional: /compact <focus instructions>)", source: .builtin),
        PickySlashCommand(name: "reload", description: "Reload Pi skills, extensions, prompts, and context files", source: .builtin),
        PickySlashCommand(name: "tree", description: "Rewind to an earlier message", source: .builtin),
    ] }
    /// What Pi's `CombinedAutocompleteProvider` answers: every command, in order, for `/`; its fuzzy match for `/c`.
    static var slashStates: [(draft: String, prefix: String?, items: [PickyAutocompleteItem])] {
        let all = slashCommands.map { PickyAutocompleteItem(value: $0.name, label: $0.name, description: $0.description) }
        return [
            ("", nil, []),
            ("/", "/", all),
            ("/c", "/c", all.filter { $0.value == "compact" }),
            ("/compact ", nil, []),
        ]
    }

    // MARK: Geometry

    static let composerTopInCard: CGFloat = 528
    static let composerInset: CGFloat = 12
    static let composerWidth: CGFloat = 422
    static let panelPad: CGFloat = 24
    static func panelOrigin(rows: Int) -> CGPoint {
        let height = PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: rows)
        return CGPoint(x: DesktopState.cardOrigin.x + composerInset - panelPad,
                       y: DesktopState.cardOrigin.y + composerTopInCard - 4 - height - panelPad)
    }

    static let finderOrigin = CGPoint(x: 264, y: 430)
    static let finderFile = CGPoint(x: 264 + 78, y: 430 + 128)
    static let dropPoint = CGPoint(x: 1120, y: 360)

    // MARK: Layers

    static func renderAttachLayers() throws {
        let done = Array(StageFixtures.loginDoneMessages.prefix(3))
        let idle = IntermediateStage.session(status: .completed, messages: done, summary: tr("테스트 18개 통과", "18 tests passing"))

        let files = try makeAttachmentFiles()
        defer { try? FileManager.default.removeItem(at: URL(fileURLWithPath: files[0]).deletingLastPathComponent()) }
        try IntermediateStage.renderCard("ia-card-attach", commands: IntermediateStage.commands(attachments: ["login": files]), store: idle)
        for (n, state) in mentionStates.enumerated() {
            try IntermediateStage.renderCard("ia-card-at-\(n)", commands: IntermediateStage.commands(drafts: ["login": state.draft]), store: idle)
            if let prefix = state.prefix { try renderPanel("ia-panel-at-\(n)", prefix: prefix, items: state.items) }
        }
        for (n, state) in slashStates.enumerated() {
            try IntermediateStage.renderCard("ia-card-slash-\(n)", commands: IntermediateStage.commands(drafts: ["login": state.draft]), store: idle)
            if let prefix = state.prefix { try renderPanel("ia-panel-slash-\(n)", prefix: prefix, items: state.items) }
        }
        try StageLayers.renderFixture("ia-finder", size: CGSize(width: 400, height: 250)) { IntermediateFinderWindow() }
        try StageLayers.render("ia-dragchip", pad: 12) { IntermediateDragChip(name: attachFileName) }
    }

    /// The production suggestion panel with mock suggestions, as Pi's autocomplete provider returns them.
    private static func renderPanel(_ name: String, prefix: String, items: [PickyAutocompleteItem]) throws {
        let snapshot = PickyAutocompleteSuggestionsSnapshot(
            sessionId: "login", requestId: "stage", generation: 1, draftRevision: 1, draftFingerprint: "stage",
            cursorLine: 0, cursorCol: 0, prefix: prefix, items: items)
        let height = PickyComposerAutocompletePanelView.panelHeight(forSuggestionCount: items.count)
        try StageLayers.render(name, size: CGSize(width: composerWidth, height: height), pad: panelPad) {
            PickyComposerAutocompletePanelView(snapshot: snapshot, selectedIndex: 0, slashCommands: slashCommands, onAccept: { _ in })
        }
    }

    // MARK: Clips

    /// Drop a file onto the card; the chip appears above the composer.
    static let attachDrop = GuideClip(duration: 5.6) { t in
        var s = DesktopState()
        s.mascot = nil
        let grab = easeInOut(prog(t, 0.2, 0.7))
        let drag = easeInOut(prog(t, 1.1, 1.2))
        let dropped = t >= 2.4
        s.cursor = drag > 0 ? lerp(finderFile, dropPoint, drag)
            : lerp(CGPoint(x: 700, y: 760), finderFile, grab)
        s.belowHUD = [StageOverlay(name: "ia-finder", origin: finderOrigin)]
        if t >= 1.0 && !dropped {
            s.top = [StageOverlay(name: "ia-dragchip", origin: CGPoint(x: s.cursor.x + 6 - 12, y: s.cursor.y + 8 - 12))]
        }
        if t >= 0.95 && t < 1.3 { s.clickRipple = (finderFile, prog(t, 0.95, 0.35)) }
        s.card = dropped ? "ia-card-attach" : "ia-card-idle"
        if t >= 2.4 && t < 2.65 { s.cardPrevious = "ia-card-idle"; s.cardMix = easeOut(prog(t, 2.4, 0.25)) }
        s.dock = "ia-dock-idle"
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.25, focus: CGPoint(x: 830, y: 405)))
    }

    /// Type `@che`, pick the file with Tab.
    static let attachMention = GuideClip(duration: 6.2) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showPointer = false
        s.dock = "ia-dock-idle"
        let stage: Int = t < 0.5 ? 0 : (t < 1.5 ? 1 : (t < 2.5 ? 2 : (t < 3.5 ? 3 : 4)))
        s.card = "ia-card-at-\(stage)"
        if stage >= 1 && stage <= 3 {
            s.aboveHUD = [StageOverlay(name: "ia-panel-at-\(stage)", origin: panelOrigin(rows: mentionStates[stage].items.count))]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 1130, y: 560)),
                          keys: shortcutKeys([("⇥", "tab")], t, show: 2.8, press: 3.2, release: 3.5, hide: 4.2))
    }

    /// Type `/`, narrow with `c`, pick with Tab.
    static let attachSlash = GuideClip(duration: 5.6) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showPointer = false
        s.dock = "ia-dock-idle"
        let stage: Int = t < 0.5 ? 0 : (t < 1.7 ? 1 : (t < 2.7 ? 2 : 3))
        s.card = "ia-card-slash-\(stage)"
        if stage >= 1 && stage <= 2 {
            s.aboveHUD = [StageOverlay(name: "ia-panel-slash-\(stage)", origin: panelOrigin(rows: slashStates[stage].items.count))]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 1130, y: 560)),
                          keys: shortcutKeys([("⇥", "tab")], t, show: 2.2, press: 2.6, release: 2.9, hide: 3.6))
    }
}

/// A Finder-style window for the file the user drags (not a Picky surface).
struct IntermediateFinderWindow: View {
    private var items: [(String, String)] {
        [("photo", "checkout-error.png"), ("doc.text", "server.log"), ("folder.fill", tr("보고서", "Reports"))]
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color(red: 0.2, green: 0.2, blue: 0.22)
                HStack { TrafficLights(); Spacer() }.padding(.horizontal, 14)
                Text(tr("다운로드", "Downloads")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.white.opacity(0.85))
            }
            .frame(height: 38)
            HStack(alignment: .top, spacing: 26) {
                ForEach(items, id: \.1) { item in
                    VStack(spacing: 8) {
                        Image(systemName: item.0).font(.system(size: 42, weight: .light))
                            .foregroundStyle(item.0 == "folder.fill" ? Color(red: 0.36, green: 0.7, blue: 1) : Color.white.opacity(0.8))
                            .frame(width: 72, height: 62)
                        Text(item.1).font(.system(size: 12)).foregroundStyle(Color.white.opacity(0.9))
                            .lineLimit(1).minimumScaleFactor(0.7).frame(width: 96)
                    }
                }
            }
            .padding(.top, 34).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(Color(red: 0.15, green: 0.15, blue: 0.17))
        }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.14), lineWidth: 1))
        .padding(0)
    }
}

/// The file label that follows the pointer during a drag.
struct IntermediateDragChip: View {
    let name: String
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "photo").font(.system(size: 13))
            Text(name).font(.system(size: 12, weight: .medium))
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color(red: 0.25, green: 0.27, blue: 0.33).opacity(0.95)))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Color.white.opacity(0.25), lineWidth: 1))
    }
}
