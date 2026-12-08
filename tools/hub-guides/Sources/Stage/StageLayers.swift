// Production components rendered once to transparent 2x PNG layers, then
// composited into guide frames. Adapted from the README promo renderer.
import AppKit
import Combine
import SwiftUI
@testable import Picky

/// The live HUD always hands Pickle composers a dictation controller
/// (`CompanionManager.composerDictation`), which is what shows the mic button.
/// Staged composers get one too, driven by a driver that never opens the microphone.
@MainActor
enum StageDictation {
    static let controller = PickyComposerDictationController(driver: InertDriver())

    private final class InertDriver: PickyComposerDictationDriving {
        var isDictationInProgress: Bool { false }
        var hasDictationPermissionProblem: Bool { false }
        var composerRecordingStartedPublisher: AnyPublisher<Date?, Never> { Just(nil).eraseToAnyPublisher() }
        var composerSessionEventPublisher: AnyPublisher<BuddyDictationSessionEvent, Never> { Empty().eraseToAnyPublisher() }
        func startComposerDictation(inputID: UUID, onTranscript: @escaping (String) -> Void) async {}
        func stopComposerDictation() {}
        func cancelComposerDictation() {}
    }
}

@MainActor
enum StageLayers {
    static var directory: URL!
    static var images: [String: NSImage] = [:]
    static let scale: CGFloat = 2

    @discardableResult
    /// `settle` turns the run loop a few times before the capture, for views that size a part from a measurement.
    /// `inWindow` also puts the host in an offscreen window first, for views that only act once they are in one (a
    /// scroll view that moves to its starting row on appear).
    static func render<V: View>(_ name: String, dark: Bool = true, size: CGSize? = nil, pad: CGFloat = 0, settle: Bool = false,
                                inWindow: Bool = false, @ViewBuilder _ content: () -> V) throws -> NSImage {
        let body = content()
            .environment(\.pickyAppFontScale, 1)
            .environment(\.locale, StageLang.locale)
            .environment(\.colorScheme, dark ? .dark : .light)
            .environment(\.pickyComposerDictation, StageDictation.controller)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let measured: CGSize
        if let size { measured = size } else {
            let host = NSHostingView(rootView: body.fixedSize())
            host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            host.layoutSubtreeIfNeeded()
            measured = host.fittingSize
        }
        guard measured.width > 0, measured.height > 0 else { throw StageError.empty(name) }
        let logical = CGSize(width: ceil(measured.width + pad * 2), height: ceil(measured.height + pad * 2))
        let framed = body.frame(width: measured.width, height: measured.height, alignment: .topLeading).padding(pad)
        let appearance: NSAppearance.Name = dark ? .darkAqua : .aqua
        let captured = inWindow
            ? StageWindowRasterizer.rasterize(framed, logicalSize: logical, scale: scale, appearance: appearance)
            : PickyRenderGalleryRasterizer.rasterize(framed, logicalSize: logical, scale: scale, appearance: appearance, settlesLayout: settle)
        guard let bitmap = captured, let png = bitmap.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
        try png.write(to: directory.appendingPathComponent("\(name).png"), options: .atomic)
        let image = NSImage(size: logical)
        image.addRepresentation(bitmap)
        images[name] = image
        return image
    }

    /// Quick Input, rendered like any layer, then with the stroke artifact at its two ends removed. The offscreen capture
    /// draws the capsule's 0.8 pt border straight down each rounded end, a thin vertical line just outside the capsule
    /// (a plain `Capsule(style: .continuous)` stroke shows the same line; `.circular` and `ImageRenderer` do not). The
    /// app does not draw it. `ImageRenderer` draws the ends correctly but cannot draw the text field, so only the pixels
    /// in the two end caps where the offscreen capture covers much more than `ImageRenderer` are replaced, by the shadow pixel
    /// just outside them.
    static func renderQuickInput(_ name: String, _ quick: QuickInputPanelViewModel) throws {
        let pad: CGFloat = 8
        let image = try render(name, pad: pad) { QuickInputPanelView(viewModel: quick, tasks: PickyMainTaskStore()) }
        let logical = image.size
        let renderer = ImageRenderer(content: QuickInputPanelView(viewModel: quick, tasks: PickyMainTaskStore())
            .frame(width: logical.width - pad * 2, height: logical.height - pad * 2, alignment: .topLeading)
            .padding(pad)
            .environment(\.pickyAppFontScale, 1)
            .environment(\.locale, StageLang.locale)
            .environment(\.colorScheme, .dark))
        renderer.scale = scale
        guard let reference = renderer.cgImage,
              let captured = (image.representations.first as? NSBitmapImageRep)?.cgImage else { throw StageError.bitmap(name) }
        let width = captured.width, height = captured.height
        guard reference.width == width, reference.height == height else { throw StageError.bitmap("\(name): reference size") }
        // Both go into the capture's own color space, so the capture's pixels stay exactly as rendered.
        let space = captured.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!
        func pixels(_ cg: CGImage) -> [UInt8] {
            var bytes = [UInt8](repeating: 0, count: width * height * 4)
            bytes.withUnsafeMutableBytes { buffer in
                let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                        space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                context.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
            }
            return bytes
        }
        var out = pixels(captured)
        let ref = pixels(reference)
        // The composer card is the bottom row of the panel: its band in pixels, and the width of each rounded end plus a margin.
        let outset = (pad + QuickInputPanelLayout.shadowOutset) * scale
        let capsule = QuickInputPanelLayout.composerHeight * scale
        let rows = max(0, Int(CGFloat(height) - outset - capsule) - 4)..<min(height, Int(CGFloat(height) - outset) + 4)
        let cap = Int(outset + QuickInputPanelLayout.pillCornerRadius * scale)
        // A pixel the capture covers well beyond the reference is the line: it takes the capture's own shadow from the
        // pixel just outside it, so the shadow stays one smooth gradient.
        for y in rows {
            for columns in [Array(0..<cap), Array((max(cap, width - cap)..<width).reversed())] {
                var outside: Int?
                for x in columns {
                    let i = (y * width + x) * 4
                    if Int(out[i + 3]) - Int(ref[i + 3]) > 0x30, let source = outside {
                        for k in 0..<4 { out[i + k] = out[source + k] }
                    } else {
                        outside = i
                    }
                }
            }
        }
        let fixed: CGImage? = out.withUnsafeMutableBytes { buffer in
            CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()
        }
        guard let fixed else { throw StageError.bitmap(name) }
        let rep = NSBitmapImageRep(cgImage: fixed)
        rep.size = logical
        guard let png = rep.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
        try png.write(to: directory.appendingPathComponent("\(name).png"), options: .atomic)
        images[name] = nil
    }

    /// Pure-SwiftUI fixtures (blur needs ImageRenderer; the offscreen host drops it).
    static func renderFixture<V: View>(_ name: String, size: CGSize, @ViewBuilder _ content: () -> V) throws {
        let renderer = ImageRenderer(content: content().frame(width: size.width, height: size.height)
            .environment(\.colorScheme, .dark))
        renderer.scale = scale
        guard let cg = renderer.cgImage else { throw StageError.bitmap(name) }
        let rep = NSBitmapImageRep(cgImage: cg)
        rep.size = size
        try rep.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent("\(name).png"))
        images[name] = nil
    }

    /// PWA captures from `pwa/pwa-shots.mjs` (3x), named `pwa-*`.
    static var pwaDirectory: URL?

    static func load(_ name: String) -> NSImage {
        if let cached = images[name] { return cached }
        let isPWA = name.hasPrefix("pwa-")
        let url = isPWA
            ? (pwaDirectory ?? directory).appendingPathComponent("\(name).png")
            : directory.appendingPathComponent("\(name).png")
        guard let rep = NSImageRep(contentsOf: url) as? NSBitmapImageRep else { fatalError("missing layer \(name) at \(url.path)") }
        let factor: CGFloat = isPWA ? 3 : scale
        let size = CGSize(width: CGFloat(rep.pixelsWide) / factor, height: CGFloat(rep.pixelsHigh) / factor)
        rep.size = size
        let image = NSImage(size: size)
        image.addRepresentation(rep)
        images[name] = image
        return image
    }
}

enum StageError: Error { case empty(String), bitmap(String), encoder(String) }

/// Desktop pieces and production components every guide clip draws from.
@MainActor
enum StageLayerSet {
    static let cardWidth: CGFloat = PickyHUDDockLayout.detailWidth
    static let cardHeight: CGFloat = 640

    static func renderAll() throws {
        let F = StageFixtures.self
        let client = FakePickyAgentClient()
        let commands = PickySessionListViewModel(client: client)

        // Dock before and after a new Pickle joins, then once it finishes.
        let group = { (members: [String]) in
            PickyDockGroup(id: "launch", name: tr("출시 준비", "Launch prep"), color: .blue, memberSessionIDs: members, isCollapsed: false)
        }
        let existing = F.pickles.filter { $0.id != "login" }
        let preLayout = PickyDockLayout(entries: [.session(id: "webhook"), .group(group(["copy", "report", "qa"])), .session(id: "deps")])
        let layout = PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"),
                                                .group(group(["copy", "report", "qa"])), .session(id: "deps")])
        try StageLayers.render("dock-pre", pad: 24) {
            stageDockRail(sessions: existing.map { F.dockSession($0) }, layout: preLayout, openedSessionID: nil)
        }
        try StageLayers.render("dock-pre-collapsed", pad: 24) {
            stageDockRail(sessions: existing.map { F.dockSession($0) }, layout: preLayout, openedSessionID: nil, expanded: false)
        }
        try StageLayers.render("dock-new", pad: 24) {
            stageDockRail(sessions: F.pickles.map { F.dockSession($0) }, layout: layout, openedSessionID: nil)
        }
        try StageLayers.render("dock-new-collapsed", pad: 24) {
            stageDockRail(sessions: F.pickles.map { F.dockSession($0) }, layout: layout, openedSessionID: nil, expanded: false)
        }
        try StageLayers.render("dock-open", pad: 24) {
            stageDockRail(sessions: F.pickles.map { F.dockSession($0) }, layout: layout, openedSessionID: "login")
        }
        let doneSessions = F.pickles.map { F.dockSession($0, status: $0.id == "login" ? .completed : nil) }
        try StageLayers.render("dock-done", pad: 24) {
            stageDockRail(sessions: doneSessions, layout: layout, openedSessionID: "login")
        }

        // Conversation card, message by message, then completed.
        for count in 1...F.loginMessages.count {
            let store = F.loginSession(messageCount: count, running: true)
            try StageLayers.render("card-\(count)", size: CGSize(width: cardWidth, height: cardHeight)) {
                PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: cardHeight,
                                          width: cardWidth, fixedHeight: cardHeight)
            }
        }
        do {
            let store = F.loginSession(messageCount: F.loginDoneMessages.count, running: false, done: true)
            try StageLayers.render("card-done", size: CGSize(width: cardWidth, height: cardHeight)) {
                PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: cardHeight,
                                          width: cardWidth, fixedHeight: cardHeight)
            }
        }

        // Screen annotations over the landing page.
        try StageLayers.render("landing", dark: false, size: StageLandingPage.size) { StageLandingPage() }
        for count in 1...StageLandingPage.blocks.count {
            let frame = CGRect(origin: .zero, size: StageLandingPage.size)
            try StageLayers.render("annot-\(count)", size: StageLandingPage.size) {
                PickyAgentAnnotationOverlayView(screenFrame: frame, annotations: StageLandingPage.annotations(count: count))
            }
        }

        // Cursor chrome.
        for (name, state) in [("idle", StageCursorState.idle), ("listening", .listening),
                              ("processing", .processing), ("responding", .responding)] {
            try StageLayers.render("cursor-\(name)", pad: 12) { StageCursorMascot(state: state) }
        }
        for (name, text) in GuideCopy.voicePrompts {
            for (n, prefix) in prefixes(of: text, words: false).enumerated() {
                try StageLayers.render("\(name)-\(n + 1)", pad: 24) { StageVoicePromptBubble(text: prefix) }
            }
        }
        for (name, text) in GuideCopy.replies {
            for (n, prefix) in prefixes(of: text, words: true).enumerated() {
                try StageLayers.render("\(name)-\(n + 1)", pad: 24) {
                    PickyCursorResponseBubbleView(layout: PickyCursorResponseBubbleLayout(sourceText: prefix))
                }
            }
        }
        try StageLayers.render("chips-thinking", pad: 16) {
            PickyMainActivityChipStackView(presentation: PickyMainActivityChipPresentation(
                models: PickyMainActivityConcisePolicy.models(for: [PickyMainActivity(kind: .thinking, thinkingPreview: "")]),
                isQuestionPending: false))
        }
        try StageLayers.render("statusbar-icon", size: CGSize(width: 18, height: 18)) {
            Image("PickyStatusBarIcon").resizable().renderingMode(.template).foregroundStyle(Color.white).scaledToFit()
        }

        // Quick Input while typing.
        for (n, prefix) in ([""] + prefixes(of: GuideCopy.quickInputDraft, words: false)).enumerated() {
            let quick = QuickInputPanelViewModel()
            quick.draftText = prefix
            quick.beginPresentation()
            quick.screenContextIncludedCount = 1 // The screen button shows whenever Quick Input is open.
            try StageLayers.renderQuickInput("quick-input-\(n)", quick)
        }

        // Static desktop.
        try StageLayers.renderFixture("wallpaper", size: DesktopState.size) { StageWallpaper() }
        try StageLayers.renderFixture("menubar", size: CGSize(width: DesktopState.size.width, height: 26)) { StageMenuBar() }
        try StageLayers.renderFixture("browser", size: CGSize(width: StageLandingPage.size.width + 80,
                                                              height: StageLandingPage.size.height + DesktopState.browserToolbar + 80)) { StageBrowser() }
        try StageLayers.render("capture-border", size: DesktopState.size) {
            PickyCaptureContextBorderView(screenFrame: CGRect(origin: .zero, size: DesktopState.size))
        }
        precondition(client.sentCommands.isEmpty && client.submitted.isEmpty, "guides must not send runtime commands")
    }

    /// Growing prefixes: per character for typed or spoken input, per word for streamed replies.
    static func prefixes(of text: String, words: Bool) -> [String] {
        if words {
            let parts = text.split(separator: " ", omittingEmptySubsequences: false)
            return (1...parts.count).map { parts.prefix($0).joined(separator: " ") }
        }
        let chars = Array(text)
        return (1...chars.count).map { String(chars.prefix($0)) }
    }
}

extension StageLayers {
    /// The production Hub window at its default size, showing `page`.
    /// `dark: false` renders the light appearance. Present a modal through
    /// `hub.dependencies.modalHost` before calling to capture a dialog.
    @discardableResult
    static func renderHub(_ name: String, hub: StageHubFixture, page: PickyHubPage, dark: Bool = true,
                          size: CGSize = PickyHubTheme.Layout.defaultWindowSize, settle: Bool = false) throws -> NSImage {
        hub.navigator.select(page)
        return try render(name, dark: dark, size: size, settle: settle) {
            PickyAppFontScaleRoot(store: hub.fontScaleStore) {
                PickyHubRootView(dependencies: hub.dependencies, dockDisplayIDProvider: { nil })
                    .environmentObject(hub.appearanceStore)
                    .environmentObject(hub.hudVisibilityStore)
                    .environmentObject(hub.updaterController)
                    .environmentObject(hub.pluginReloadController)
                    .preferredColorScheme(dark ? .dark : .light)
            }
        }
    }
}

/// Captures a view hosted in an offscreen window that is never ordered in. SwiftUI runs `onAppear` and scroll
/// positioning only for a view in a window; the window is closed again before this returns.
@MainActor
enum StageWindowRasterizer {
    static func rasterize(_ content: some View, logicalSize: CGSize, scale: CGFloat, appearance: NSAppearance.Name) -> NSBitmapImageRep? {
        let host = NSHostingView(rootView: AnyView(content))
        host.appearance = NSAppearance(named: appearance)
        host.frame = CGRect(origin: .zero, size: logicalSize)
        let window = ActiveLookingWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.appearance = host.appearance
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
            host.rootView = AnyView(EmptyView())
        }
        for _ in 0..<10 {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.03))
            window.layoutIfNeeded()
            host.layoutSubtreeIfNeeded()
        }
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int((logicalSize.width * scale).rounded(.up)), pixelsHigh: Int((logicalSize.height * scale).rounded(.up)),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .calibratedRGB, bytesPerRow: 0, bitsPerPixel: 0
        ) else { return nil }
        bitmap.size = logicalSize
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return bitmap
    }

    /// Reports itself key and main so controls draw as in the front window (an inactive window draws switches and the
    /// selected segment gray). It is never ordered in and takes no input.
    final class ActiveLookingWindow: NSWindow {
        override var isKeyWindow: Bool { true }
        override var isMainWindow: Bool { true }
    }
}
