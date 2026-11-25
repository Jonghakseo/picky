// 입문 (starter) guides 4-7: ink marks, screen context, clear/stop, Hub tour.
// Picky surfaces are production views. The two private ones (the screen-context
// capsule and the Clear annotations button) are staged copies; see the notes on
// `StageCaptureContextCapsule` and `StageClearDrawingButton`.
import AppKit
import ObjectiveC
import SwiftUI
@testable import Picky

extension StarterGuides {
    static var extraGuides: [GuideDefinition] { [
        GuideDefinition(id: "ink-mark", steps: [.native, .native]),
        GuideDefinition(
            id: "screen-context",
            steps: [
                .init(clip: ctxShown),
                .init(clip: ctxToggle),
            ]
        ),
        GuideDefinition(
            id: "clear-stop",
            steps: [
                .init(clip: clearDrawing),
                .init(clip: stopClick),
                .init(clip: stopEsc),
                .init(clip: dismissReplyClick),
            ]
        ),
        GuideDefinition(
            id: "hub-tour",
            steps: [
                .init(clip: hubOpen),
                .init(clip: hubDashboard),
            ]
        ),
    ] }

    // MARK: Layers

    static func renderExtraLayers(hub: StageHubFixture) throws {
        // Ink: growing stroke around the billing line, cropped to its bounds.
        let frame = CGRect(x: inkCrop.minX, y: DesktopState.size.height - inkCrop.maxY, width: inkCrop.width, height: inkCrop.height)
        for layer in 1...inkLayerCount {
            let count = min(inkPoints.count, layer * inkPointsPerLayer)
            let stroke = PickyInkOverlayStroke(
                id: "stroke", points: inkPoints.prefix(count).map { CGPoint(x: $0.x, y: DesktopState.size.height - $0.y) },
                strokeWidth: 8, opacity: 0.34)
            let state = PickyInkOverlayState(isActive: true, source: .voice, virtualCursorGlobalPoint: nil, strokes: [stroke],
                                             didCrossThreshold: false, thresholdFeedbackGlobalPoint: nil, cursorTrailPoints: [])
            try StageLayers.render("ink-ring-\(layer)", size: inkCrop.size) { PickyInkOverlayView(screenFrame: frame, state: state) }
        }
        for (n, prefix) in StageLayerSet.prefixes(of: inkSpoken, words: false).enumerated() {
            try StageLayers.render("ink-voice-\(n + 1)", pad: 24) { StageVoicePromptBubble(text: prefix) }
        }
        for (n, prefix) in StageLayerSet.prefixes(of: inkReplyText, words: true).enumerated() {
            try StageLayers.render("ink-reply-\(n + 1)", pad: 24) {
                PickyCursorResponseBubbleView(layout: PickyCursorResponseBubbleLayout(sourceText: prefix))
            }
        }
        let landing = CGRect(origin: .zero, size: StageLandingPage.size)
        try StageLayers.render("ink-annot", size: StageLandingPage.size) {
            PickyAgentAnnotationOverlayView(screenFrame: landing, annotations: [StageLandingPage.annotations()[4]])
        }

        // Screen-context capsule (included / left out) and the Clear annotations button.
        try StageLayers.render("ctx-capsule-in", pad: 8) { StageCaptureContextCapsule(isIncluded: true) }
        try StageLayers.render("ctx-capsule-out", pad: 8) { StageCaptureContextCapsule(isIncluded: false) }
        // Quick Input on the same screen, its screen button on (this screen included) and off (none included).
        for (name, count) in [("ctx-quick-on", 1), ("ctx-quick-off", 0)] {
            let quick = QuickInputPanelViewModel()
            quick.beginPresentation()
            quick.screenContextIncludedCount = count
            try StageLayers.renderQuickInput(name, quick)
        }
        try StageLayers.render("clear-btn", pad: 24) { StageClearDrawingButton(isHovered: false) }
        try StageLayers.render("clear-btn-hover", pad: 24) { StageClearDrawingButton(isHovered: true) }

        // Main-turn pill states (Stop and Dismiss) and the Escape keycaps (frame chrome, placed in frame points).
        let pillStates: [(String, PickyMainCancelPillState, PickyMainCancelReplyControl, Bool)] = [
            ("rest", .rest, .available, false), ("hover", .hover, .available, false),
            ("armed", .escapeArmed, .available, false), ("cancelled", .cancelled, .hidden, false),
            ("dismiss-hover", .rest, .available, true), ("dismissed", .rest, .dismissedConfirmation, false),
            ("stop-only", .rest, .hidden, false),
        ]
        for (name, state, replyControl, dismissHovered) in pillStates {
            let model = PickyMainCancelPillViewModel()
            model.state = state
            model.replyControl = replyControl
            model.isDismissReplyHovered = dismissHovered
            try StageLayers.render("stop-pill-\(name)", size: stopPillSize) {
                PickyMainCancelPillView(viewModel: model, onHoverChanged: { _ in }, onCancel: {},
                                        onDismissReplyHoverChanged: { _ in }, onDismissReply: {})
            }
        }
        try StageLayers.render("stop-reply", pad: 24) {
            PickyCursorResponseBubbleView(layout: PickyCursorResponseBubbleLayout(sourceText: stopReplyText))
        }
        for (name, pressed) in [("up", false), ("down", true)] {
            try StageLayers.render("esc-keys-\(name)", pad: 24) {
                GuideKeycaps(spec: .init(keys: [("⎋", "esc")], pressed: pressed, status: tr("두 번", "twice"), opacity: 1))
            }
        }

        // Hub pages in a framed window, as on a Mac where setup is complete.
        hub.dependencies.permissions.refresh()
        installGuideFeedForDashboard()
        try StageShellCommandMask.run {
            for (name, page) in [("dashboard", PickyHubPage.dashboard), ("conversation", .conversation)] {
                try StageLayers.renderHub("hub-raw-\(name)", hub: hub, page: page)
                try StageLayers.renderFixture("hub-window-\(name)", size: hubWindowFrameSize) {
                    StageHubWindow(raw: "hub-raw-\(name)")
                }
            }
            // The Dashboard scrolled down to its guides, Quick Start, and recommended plugins. The root view cannot be scrolled
            // offscreen, so the production page sits in the Hub's shell with its content moved up under a still sidebar.
            hub.navigator.select(.dashboard)
            for (n, scroll) in hubDashboardScrolls.enumerated() {
                try StageLayers.render("hub-raw-dashboard-scrolled-\(n)", size: PickyHubTheme.Layout.defaultWindowSize) {
                    PickyAppFontScaleRoot(store: hub.fontScaleStore) {
                        AdvHubShell(hub: hub) {
                            GeometryReader { viewport in
                                PickyHubDashboardPage(dependencies: hub.dependencies)
                                    .frame(width: viewport.size.width, height: viewport.size.height + scroll)
                                    .offset(y: -scroll)
                            }
                            .clipped()
                        }
                        .environmentObject(hub.appearanceStore)
                        .environmentObject(hub.hudVisibilityStore)
                        .environmentObject(hub.updaterController)
                        .environmentObject(hub.pluginReloadController)
                        .preferredColorScheme(.dark)
                    }
                }
                try StageLayers.renderFixture("hub-window-dashboard-scrolled-\(n)", size: hubWindowFrameSize) {
                    StageHubWindow(raw: "hub-raw-dashboard-scrolled-\(n)")
                }
            }
        }
    }

    /// The Dashboard previews the bundled guide feed, and the render harness bundle has none.
    /// Copies the repository's current feed and media into the harness bundle (a temporary
    /// directory) so the preview shows real cards. Never touches an installed app bundle.
    static func installGuideFeedForDashboard() {
        let fileManager = FileManager.default
        guard let resources = Bundle.main.resourceURL, resources.path.contains("PickyGuideHarness"),
              let layers = StageLayers.directory else { return }
        let root = layers.deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let shipped = root.appendingPathComponent("Picky/Resources", isDirectory: true)
        let sources = [shipped.appendingPathComponent("hub-guides.json")]
            + ((try? fileManager.contentsOfDirectory(at: shipped.appendingPathComponent("HubGuides"),
                                                    includingPropertiesForKeys: nil)) ?? [])
        for source in sources {
            let destination = resources.appendingPathComponent(source.lastPathComponent)
            if !fileManager.fileExists(atPath: destination.path) { try? fileManager.copyItem(at: source, to: destination) }
        }
        // CoreFoundation lists a bundle's Resources once; flush so the copied files can be found.
        if let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_CFBundleFlushBundleCaches") {
            typealias Flush = @convention(c) (CFBundle) -> Void
            unsafeBitCast(symbol, to: Flush.self)(CFBundleGetMainBundle())
        }
    }

    // MARK: Shared geometry

    static let landingOrigin = DesktopState.landingOrigin
    /// Billing line on the landing page, in desktop points.
    static let billingCenter = CGPoint(x: landingOrigin.x + 282, y: landingOrigin.y + 462)

    static let inkSpoken = tr("이거 뭐야?", "What is this?")
    static var inkReplyText: String {
        tr("**결제 주기** 문구예요. 연간 결제이고, 중간에 상위 요금제로 바꾸면 남은 기간만큼만 차액을 내요.",
           "That's the **billing** line. You pay yearly, and if you upgrade mid-term you pay only the prorated difference.")
    }
    static let inkPointsPerLayer = 3
    static let inkLayerCount = 25
    /// One loop around the billing line, in desktop points (top-left origin).
    static let inkPoints: [CGPoint] = (0...72).map { (i: Int) -> CGPoint in
        let u: Double = Double(i) / 72.0
        let degrees: Double = -120.0 + 400.0 * u
        let theta: Double = degrees * Double.pi / 180.0
        let wobble: Double = 1.0 + 0.035 * sin(theta * 2.0 + 0.6)
        let scale: Double = wobble * (1.0 + 0.05 * u)
        let x: Double = Double(billingCenter.x) + 250.0 * scale * cos(theta)
        let y: Double = Double(billingCenter.y) + 38.0 * scale * sin(theta)
        return CGPoint(x: x, y: y)
    }
    static let inkCrop = CGRect(x: billingCenter.x - 288, y: billingCenter.y - 64, width: 580, height: 130)

    static let stopPillSize = CGSize(width: 360, height: 82)
    /// `PickyMainCancelPillPanelManager`: centered on the cursor's display, 64 pt below its top edge.
    static let stopPillOrigin = CGPoint(x: (DesktopState.size.width - stopPillSize.width) / 2, y: 64)
    static var stopReplyText: String {
        tr("로그를 보니 재시작할 때 잠금 파일이 남아 있어요. 내용을 확인해 볼게요.",
           "The logs show a lock file left after the restart. Let me check what is inside it.")
    }
    static let hubWindowFrameSize = CGSize(width: PickyHubTheme.Layout.defaultWindowSize.width + 80,
                                           height: PickyHubTheme.Layout.defaultWindowSize.height + 80)
    /// Hub window top-left, centered on the desktop.
    static let hubOrigin = CGPoint(x: (DesktopState.size.width - PickyHubTheme.Layout.defaultWindowSize.width) / 2,
                                   y: (DesktopState.size.height - PickyHubTheme.Layout.defaultWindowSize.height) / 2)
    /// Picky status item in the staged menu bar.
    static let menuIcon = CGPoint(x: StageLang.isEnglish ? 1326 : 1321, y: 13)

    static func overlay(_ name: String, at origin: CGPoint, opacity: Double = 1) -> StageOverlay {
        StageOverlay(name: name, origin: origin, opacity: opacity)
    }

    /// A layer centered on `center`.
    static func centered(_ name: String, on center: CGPoint, opacity: Double = 1) -> StageOverlay {
        let size = StageLayers.load(name).size
        return overlay(name, at: CGPoint(x: center.x - size.width / 2, y: center.y - size.height / 2), opacity: opacity)
    }

    // MARK: Which screen is shared

    /// `PickyCaptureContextControlPanelLayout`: 420x48 panel, 56 pt below the display top, centered.
    static let ctxCapsuleCenter = CGPoint(x: DesktopState.size.width / 2, y: 56 + 24)

    /// Center of the capsule's trailing button, from the same layout the staged capsule uses.
    static func ctxButtonCenter(included: Bool) -> CGPoint {
        let image = StageLayers.load(included ? "ctx-capsule-in" : "ctx-capsule-out")
        let button = StageCaptureContextCapsule.buttonWidth(isIncluded: included)
        // pad 8 + trailing padding 5, then half the button.
        return CGPoint(x: ctxCapsuleCenter.x + image.size.width / 2 - 8 - 5 - button / 2, y: ctxCapsuleCenter.y)
    }

    static let ctxPointer = CGPoint(x: 800, y: 420)
    static let ctxCamera = Camera(zoom: 1.6, focus: CGPoint(x: 800, y: 150))

    static let ctxShown = GuideClip(duration: 4.6) { t in
        var s = DesktopState()
        s.cursor = ctxPointer
        s.mascotTime = t
        s.mascot = t < 0.5 ? .idle : .listening
        s.captureBorder = window(t, 0.5, 99, fade: 0.4)
        if t >= 0.9 { s.voice = prefixLayer("voice-translate", GuideCopy.voiceTranslate, words: false, prog(t, 0.9, 1.0)) }
        if t >= 2.5 { s.top = [centered("ctx-capsule-in", on: ctxCapsuleCenter, opacity: prog(t, 2.5, 0.3))] }
        let push = easeInOut(prog(t, 1.9, 0.5))
        return GuideFrame(desktop: s, camera: Camera.mix(Camera(), ctxCamera, push))
    }

    /// Where the pointer is when Quick Input opens, and the Quick Input layer's origin beside it (as `StageCompositor` places it).
    static let ctxQuickAnchor = CGPoint(x: 560, y: 300)
    static var ctxQuickOrigin: CGPoint { CGPoint(x: ctxQuickAnchor.x + 18, y: ctxQuickAnchor.y + 22) }
    /// The screen button at the left of Quick Input's field (layer points, measured on `ctx-quick-on`).
    static let ctxQuickButtonInLayer = CGPoint(x: 34, y: 34)
    static var ctxQuickButton: CGPoint { CGPoint(x: ctxQuickOrigin.x + ctxQuickButtonInLayer.x, y: ctxQuickOrigin.y + ctxQuickButtonInLayer.y) }

    /// Cancel and Include in the notice, then Quick Input on the same screen: its screen button replaces the notice there, and a
    /// click on it leaves every screen out.
    static let ctxToggle = GuideClip(duration: 8.2) { t in
        var s = DesktopState()
        let cancel = ctxButtonCenter(included: true)
        let include = ctxButtonCenter(included: false)
        var included = true
        if t >= 1.4 && t < 3.3 { included = false }
        // Pointer: to Cancel, click, to Include, click, then where Quick Input opens, and to its screen button.
        if t < 1.8 {
            s.cursor = pointerPath(t, from: CGPoint(x: 940, y: 300), to: cancel, start: 0.3, duration: 0.8)
        } else if t < 3.8 {
            s.cursor = pointerPath(t, from: cancel, to: include, start: 1.8, duration: 0.7)
        } else if t < 5.0 {
            s.cursor = pointerPath(t, from: include, to: ctxQuickAnchor, start: 3.8, duration: 0.6)
        } else if t < 6.6 {
            s.cursor = pointerPath(t, from: ctxQuickAnchor, to: ctxQuickButton, start: 5.0, duration: 0.7)
        } else {
            // Off the button after the click, so its crossed-out icon shows.
            s.cursor = pointerPath(t, from: ctxQuickButton, to: CGPoint(x: ctxQuickButton.x + 40, y: ctxQuickButton.y + 70), start: 6.6, duration: 0.5)
        }
        if t >= 1.1 && t < 1.55 { s.clickRipple = (cancel, prog(t, 1.1, 0.45)) }
        if t >= 2.8 && t < 3.25 { s.clickRipple = (include, prog(t, 2.8, 0.45)) }
        if t >= 6.0 && t < 6.45 { s.clickRipple = (ctxQuickButton, prog(t, 6.0, 0.45)) }
        let quickOpen = t >= 4.5
        let quickOff = t >= 6.1
        s.mascotTime = t
        s.mascot = quickOpen ? .idle : .listening
        if quickOff {
            s.captureBorder = 1 - prog(t, 6.1, 0.25)
        } else {
            s.captureBorder = included ? (t >= 3.3 ? prog(t, 3.3, 0.25) : 1) : 0
        }
        let notice = 1 - prog(t, 4.5, 0.25)
        s.top = notice > 0 ? [centered(included ? "ctx-capsule-in" : "ctx-capsule-out", on: ctxCapsuleCenter, opacity: notice)] : []
        if quickOpen {
            let shown = easeOut(prog(t, 4.5, 0.25))
            s.aboveHUD = [overlay(quickOff ? "ctx-quick-off" : "ctx-quick-on", at: ctxQuickOrigin, opacity: shown)]
        }
        // Down to Quick Input; the screen button's icon shows the change (the edge glow is hard to see on the blue wallpaper).
        return GuideFrame(desktop: s, camera: Camera.mix(ctxCamera, Camera(zoom: 1.6, focus: CGPoint(x: 760, y: 340)), easeInOut(prog(t, 3.8, 0.6))))
    }

    // MARK: Clear annotations

    static let clearButtonCenter = CGPoint(x: DesktopState.size.width / 2, y: 769)

    static let clearDrawing = GuideClip(duration: 5.6) { t in
        var s = DesktopState()
        s.mascotTime = t
        s.mascot = .idle
        s.cursor = pointerPath(t, from: CGPoint(x: 1150, y: 430), to: clearButtonCenter, start: 1.4, duration: 1.1)
        s.annotations = "annot-5"
        s.annotationsOpacity = 1 - prog(t, 3.2, 0.3)
        let hover = t >= 2.6
        let opacity = min(prog(t, 0.5, 0.3), 1 - prog(t, 3.2, 0.3))
        if opacity > 0 { s.aboveHUD = [centered(hover ? "clear-btn-hover" : "clear-btn", on: clearButtonCenter, opacity: opacity)] }
        if t >= 3.0 && t < 3.45 { s.clickRipple = (clearButtonCenter, prog(t, 3.0, 0.45)) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 700, y: 560)))
    }

    // MARK: Stop the main turn

    static let stopPointerStart = CGPoint(x: 780, y: 250)
    /// The Stop and Dismiss controls sit side by side, centered: Stop left of center, Dismiss right.
    static let stopPillTip = CGPoint(x: DesktopState.size.width / 2 - 35, y: 78)
    static let dismissPillTip = CGPoint(x: DesktopState.size.width / 2 + 38, y: 78)
    static let stopCamera = Camera(zoom: 2.0, focus: CGPoint(x: 800, y: 160))

    static func stopScene(t: Double, pill: String, pointer: CGPoint, stopped: Double?, fadeOut: Double) -> DesktopState {
        var s = DesktopState()
        s.cursor = pointer
        s.mascotTime = t
        let isStopped = stopped.map { t >= $0 } ?? false
        s.mascot = isStopped ? .idle : .processing
        s.chips = "chips-thinking"
        s.chipsOpacity = isStopped ? 1 - prog(t, stopped ?? 0, 0.2) : 1
        s.aboveHUD = [overlay(pill, at: stopPillOrigin, opacity: min(prog(t, 0.1, 0.25), 1 - prog(t, fadeOut, 0.3)))]
        return s
    }

    static let stopClick = GuideClip(duration: 4.6) { t in
        let pointer = pointerPath(t, from: stopPointerStart, to: stopPillTip, start: 0.8, duration: 0.9)
        let pill = t >= 2.5 ? "stop-pill-cancelled" : (t >= 1.7 ? "stop-pill-hover" : "stop-pill-rest")
        var s = stopScene(t: t, pill: pill, pointer: pointer, stopped: 2.5, fadeOut: 3.9)
        // Below the pointer, so the chips do not cover Dismiss beside the Stop control.
        s.chipsSide = [.bottomRight, .bottomLeft, .topRight, .topLeft]
        if t >= 2.4 && t < 2.85 { s.clickRipple = (stopPillTip, prog(t, 2.4, 0.45)) }
        return GuideFrame(desktop: s, camera: stopCamera)
    }

    static let stopEsc = GuideClip(duration: 4.6) { t in
        let pill = t >= 1.95 ? "stop-pill-cancelled" : (t >= 1.3 ? "stop-pill-armed" : "stop-pill-rest")
        let s = stopScene(t: t, pill: pill, pointer: stopPointerStart, stopped: 1.95, fadeOut: 3.6)
        let pressed = (t >= 1.3 && t < 1.45) || (t >= 1.95 && t < 2.1)
        let keys = StageLayers.load("esc-keys-up").size
        let origin = CGPoint(x: (GuideFrameView.size.width - keys.width) / 2, y: GuideFrameView.size.height - keys.height - 36)
        let cap = overlay(pressed ? "esc-keys-down" : "esc-keys-up", at: origin, opacity: window(t, 0.3, 3.4, fade: 0.2))
        return GuideFrame(desktop: s, camera: stopCamera, overlays: [cap])
    }

    /// Dismiss closes the reply being read aloud; the work (thinking chips, processing mascot) goes on.
    static let dismissReplyClick = GuideClip(duration: 5.4) { t in
        let pointer = pointerPath(t, from: stopPointerStart, to: dismissPillTip, start: 0.9, duration: 0.9)
        let pill = t >= 3.9 ? "stop-pill-stop-only" : (t >= 2.6 ? "stop-pill-dismissed" : (t >= 1.8 ? "stop-pill-dismiss-hover" : "stop-pill-rest"))
        var s = stopScene(t: t, pill: pill, pointer: pointer, stopped: nil, fadeOut: 4.9)
        let dismissed = t >= 2.6
        s.mascot = dismissed ? .processing : .responding
        s.reply = "stop-reply"
        s.replyOpacity = min(prog(t, 0.1, 0.25), 1 - prog(t, 2.6, 0.2))
        if t >= 2.5 && t < 2.95 { s.clickRipple = (dismissPillTip, prog(t, 2.5, 0.45)) }
        // Wider than the Stop clips so the whole reply bubble beside the mascot stays in view.
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 880, y: 200)))
    }

    // MARK: Hub tour

    /// The whole Hub window with 15 points of desktop above and below it.
    static let hubCamera = Camera(zoom: DesktopState.size.height / (PickyHubTheme.Layout.defaultWindowSize.height + 30),
                                  focus: CGPoint(x: 800, y: 450))
    static let hubWindowOrigin = CGPoint(x: hubOrigin.x - 40, y: hubOrigin.y - 40)

    static let hubOpen = GuideClip(duration: 4.4) { t in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pointerPath(t, from: CGPoint(x: 1120, y: 340), to: menuIcon, start: 0.3, duration: 0.9)
        if t >= 1.5 && t < 1.95 { s.clickRipple = (menuIcon, prog(t, 1.5, 0.45)) }
        if t >= 1.6 {
            let p = easeOut(prog(t, 1.6, 0.45))
            // Hub opens on the page it showed last; a first launch shows Conversation.
            let size = StageLayers.load("hub-window-conversation").size
            let k = lerp(0.95, 1, p)
            let center = CGPoint(x: hubWindowOrigin.x + size.width / 2, y: hubWindowOrigin.y + size.height / 2)
            s.belowHUD = [StageOverlay(name: "hub-window-conversation",
                                       origin: CGPoint(x: center.x - size.width * k / 2, y: center.y - size.height * k / 2),
                                       opacity: p, scale: k)]
        }
        let pull = easeInOut(prog(t, 1.9, 0.5))
        return GuideFrame(desktop: s, camera: Camera.mix(Camera(zoom: 1.7, focus: CGPoint(x: 1300, y: 250)), hubCamera, pull))
    }

    /// The Picky wordmark at the top of the sidebar, the only way to the Dashboard (desktop points).
    static let hubWordmark = CGPoint(x: hubOrigin.x + 60, y: hubOrigin.y + 47)

    /// Where step 2 scrolls the Dashboard, in points: to Guides and updates with Quick Start below it, then to the rest of Quick
    /// Start and Recommended plugins (measured on a full-height render of the page). The last one puts page point 1980 at the
    /// window's bottom: the end of the Korean page, with its share line; the English page wraps longer and goes on below.
    static var hubDashboardScrolls: [CGFloat] { [680, 1980 - PickyHubTheme.Layout.defaultWindowSize.height] }
    /// Where the pointer rests over the page while it scrolls (desktop points).
    static var hubDashboardScrollPoint: CGPoint { CGPoint(x: hubOrigin.x + 600, y: hubOrigin.y + 420) }

    /// The wordmark opens the Dashboard; the page then scrolls down to the guides, Quick Start, and recommended plugins.
    static let hubDashboard = GuideClip(duration: 7.0) { t in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pointerPath(t, from: CGPoint(x: hubOrigin.x + 560, y: hubOrigin.y + 400), to: hubWordmark, start: 0.5, duration: 1.0)
        if t >= 2.6 { s.cursor = pointerPath(t, from: hubWordmark, to: hubDashboardScrollPoint, start: 2.6, duration: 0.7) }
        if t >= 1.8 && t < 2.25 { s.clickRipple = (hubWordmark, prog(t, 1.8, 0.45)) }
        let mix = easeOut(prog(t, 1.9, 0.3))
        s.belowHUD = [
            overlay("hub-window-conversation", at: hubWindowOrigin),
            overlay("hub-window-dashboard", at: hubWindowOrigin, opacity: mix),
            overlay("hub-window-dashboard-scrolled-0", at: hubWindowOrigin, opacity: easeInOut(prog(t, 3.4, 0.2))),
            overlay("hub-window-dashboard-scrolled-1", at: hubWindowOrigin, opacity: easeInOut(prog(t, 5.0, 0.2))),
        ]
        return GuideFrame(desktop: s, camera: hubCamera)
    }
}

// MARK: - Staged chrome

/// The Dashboard shows a warning when `/usr/local/bin/picky` pins a different Picky.app, and the
/// render harness is never the pinned app. That is this machine's state, not the guide's subject,
/// so while the Hub renders the file check reports the wrapper as absent (the normal state for
/// a Mac with nothing to fix). The original implementation is restored afterwards.
enum StageShellCommandMask {
    @MainActor
    static func run<T>(_ body: () throws -> T) rethrows -> T {
        let selector = #selector(FileManager.fileExists(atPath:))
        guard let method = class_getInstanceMethod(FileManager.self, selector) else { return try body() }
        let original = method_getImplementation(method)
        typealias Original = @convention(c) (AnyObject, Selector, NSString) -> Bool
        let call = unsafeBitCast(original, to: Original.self)
        let masked = ShellCommandInstaller.defaultInstallPath.path
        let replacement: @convention(block) (AnyObject, NSString) -> Bool = { object, path in
            (path as String) == masked ? false : call(object, selector, path)
        }
        method_setImplementation(method, imp_implementationWithBlock(replacement))
        defer { method_setImplementation(method, original) }
        return try body()
    }
}

/// The Hub window the way macOS draws it: rounded, shadowed, traffic lights over the sidebar.
/// `PickyHubRootView` renders only the content, so the window chrome is staged.
struct StageHubWindow: View {
    let raw: String
    var body: some View {
        LayerImage(name: raw)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.14), lineWidth: 0.5))
            .overlay(alignment: .topLeading) { TrafficLights().padding(.leading, 16).padding(.top, 15) }
            .shadow(color: .black.opacity(0.4), radius: 30, x: 0, y: 16)
            .padding(40)
    }
}

/// Staged copy of `PickyCaptureContextControlView` (private in
/// `PickyCaptureContextPanelController.swift`, and it needs a live `CompanionManager`).
/// Same strings, fonts, colors, and spacing.
struct StageCaptureContextCapsule: View {
    let isIncluded: Bool

    static func buttonWidth(isIncluded: Bool) -> CGFloat {
        let key = isIncluded ? "overlay.captureBorder.cancel" : "overlay.captureBorder.include"
        let font = NSFont.systemFont(ofSize: PickyHUDTypography.Size.status, weight: .semibold)
        return ceil((L10n.t(key) as NSString).size(withAttributes: [.font: font]).width) + 16
    }

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(isIncluded ? DS.Colors.overlayCursorBlue : Color.white.opacity(0.38))
                .frame(width: 7, height: 7)
            Text(L10n.t(isIncluded ? "overlay.captureBorder.contextLabel" : "overlay.captureBorder.notIncludedLabel"))
                .font(PickyHUDTypography.statusMedium)
                .foregroundStyle(Color.white.opacity(isIncluded ? 0.92 : 0.78))
                .lineLimit(1)
            Divider().overlay(Color.white.opacity(0.22)).frame(height: 14)
            Text(L10n.t(isIncluded ? "overlay.captureBorder.cancel" : "overlay.captureBorder.include"))
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(isIncluded ? Color.white.opacity(0.9) : DS.Colors.overlayCursorBlue)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(Capsule(style: .continuous).fill(Color.white.opacity(0.08)))
        }
        .padding(.leading, 11).padding(.trailing, 5).padding(.vertical, 5)
        .background(Capsule(style: .continuous).fill(Color.black.opacity(0.76)))
        .overlay(Capsule(style: .continuous)
            .stroke(isIncluded ? DS.Colors.overlayCursorBlue.opacity(0.35) : Color.white.opacity(0.18), lineWidth: 0.8))
        .fixedSize()
    }
}

/// Staged copy of `PickyAnnotationDismissButton` (private in
/// `PickyAnnotationDismissPanelController.swift`). Same string, fonts, and tokens.
struct StageClearDrawingButton: View {
    let isHovered: Bool

    var body: some View {
        HStack(spacing: DS.Spacing.sm) {
            Image(systemName: "xmark").font(.system(size: PickyHUDTypography.Size.status, weight: .semibold))
            Text(L10n.t("annotation.dismiss.button")).font(PickyHUDTypography.supportingSemibold)
        }
        .foregroundStyle(DS.Colors.textPrimary)
        .padding(.horizontal, DS.Spacing.md).padding(.vertical, DS.Spacing.sm)
        .background(Capsule().fill(isHovered ? DS.Colors.surface2 : DS.Colors.surface1))
        .overlay(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .shadow(color: Color.black.opacity(0.18), radius: 12, x: 0, y: 4)
        .fixedSize()
    }
}
