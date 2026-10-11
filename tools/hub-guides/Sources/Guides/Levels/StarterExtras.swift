// 입문 (starter) guides 4-7: ink marks, screen context, clear/stop, Hub tour.
// Picky surfaces are production views. The two private ones (the screen-context
// capsule and the Clear drawing button) are staged copies; see the notes on
// `StageCaptureContextCapsule` and `StageClearDrawingButton`.
import AppKit
import ObjectiveC
import SwiftUI
@testable import Picky

extension StarterGuides {
    static var extraGuides: [GuideDefinition] { [
        GuideDefinition(
            id: "ink-mark",
            level: .starter,
            title: (ko: "화면에 표시하며 묻기", en: "Mark the screen while you ask"),
            summary: (ko: "물어보는 동안 화면에 점이나 동그라미를 그려서 어디를 말하는지 알려줘요.",
                      en: "Draw a dot or a circle while you ask, so Picky knows exactly where you mean."),
            steps: [
                .init(clip: inkDraw, caption: (
                    ko: "눌러서 말하기 단축키(기본값 Control + Option)를 누른 채 말하면서 화면을 표시해요. 클릭하면 점이, 드래그하면 자유 곡선이 남아요. 빠른 입력 중에도 똑같이 그릴 수 있어요.",
                    en: "Hold the Push-to-Talk shortcut (Control + Option by default), talk, and mark the screen. A click leaves a dot; a drag draws a freehand stroke. You can draw the same way while Quick Input is open.")),
                .init(clip: inkReply, caption: (
                    ko: "손을 떼면 표시한 곳이 스크린샷에 맞춰져 요청과 함께 가요. 답이 표시한 곳을 직접 가리킬 수 있어요.",
                    en: "Let go and your marks are mapped onto the screenshot and sent with the request. The answer can point right at the area you marked.")),
            ]
        ),
        GuideDefinition(
            id: "screen-context",
            level: .starter,
            title: (ko: "어떤 화면이 같이 가는지", en: "See which screen is shared"),
            summary: (ko: "요청에 담길 화면은 파란 테두리로 보여요. 보내고 싶지 않으면 뺄 수 있어요.",
                      en: "A blue edge marks the screen that goes with your request. Leave it out if you prefer."),
            steps: [
                .init(clip: ctxShown, caption: (
                    ko: "눌러서 말하는 동안이나 빠른 입력을 열어 둔 동안, 요청에 담길 화면의 가장자리가 파랗게 빛나요. 위쪽 캡슐에는 ‘다음 요청에 이 화면을 포함해요’가 떠요.",
                    en: "While you hold Push-to-Talk or have Quick Input open, the edge of every screen that goes with your request glows blue. A capsule at the top reads “Include this screen with the next request.”")),
                .init(clip: ctxToggle, caption: (
                    ko: "캡슐의 ‘취소’를 누르면 이 화면은 이번 요청에서 빠지고 파란 테두리도 사라져요. ‘포함’을 누르면 다시 넣어요. 화면이 여러 개면 화면마다 캡슐이 따로 떠요.",
                    en: "Click Cancel on the capsule to leave this screen out of the request; the blue edge goes away. Click Include to put it back. With several displays, each one gets its own capsule.")),
            ]
        ),
        GuideDefinition(
            id: "clear-stop",
            level: .starter,
            title: (ko: "답 지우고 멈추기", en: "Clear a drawing or stop a reply"),
            summary: (ko: "화면에 남은 그림은 지우고, 진행 중인 답변은 중간에 멈춰요.",
                      en: "Clear drawings left on screen, or stop an answer while it is in progress."),
            steps: [
                .init(clip: clearDrawing, caption: (
                    ko: "답이 끝난 뒤에도 화면에 그림이 남아 있으면 아래쪽 가운데에 ‘낙서 지우기’가 떠요. 누르면 그림이 사라져요.",
                    en: "If drawings stay on screen after the reply, “Clear drawing” appears at the lower center. Click it to remove them.")),
                .init(clip: stopClick, caption: (
                    ko: "Picky가 답하는 동안 화면 위쪽에 ‘응답 중지’가 떠요. 누르면 지금 답변을 멈춰요. 이미 Pickle에 넘긴 일은 멈추지 않아요.",
                    en: "While Picky is answering, “Stop” appears at the top of the screen. Click it to stop the current answer. Work already handed to a Pickle keeps going.")),
                .init(clip: stopEsc, caption: (
                    ko: "키보드로는 Esc를 두 번 눌러요. 첫 번째에 ‘한 번 더 눌러서 중지’로 바뀌고, 0.8초 안에 한 번 더 누르면 ‘중지됨’이 떠요.",
                    en: "From the keyboard, press Escape twice. The first press changes the pill to “press once more to stop”; press again within 0.8 seconds and it reads “Stopped.”")),
            ]
        ),
        GuideDefinition(
            id: "hub-tour",
            level: .starter,
            title: (ko: "Hub 둘러보기", en: "Tour the Hub"),
            summary: (ko: "메뉴 막대에서 Hub를 열고 대시보드와 최근 대화를 살펴봐요.",
                      en: "Open Hub from the menu bar and look at the Dashboard and Recent Conversation."),
            steps: [
                .init(clip: hubOpen, caption: (
                    ko: "메뉴 막대의 Picky 아이콘을 누르면 Hub가 창으로 열려요. 창을 닫아도 Picky와 Pickle은 그대로 실행돼요. 닫을 때는 Cmd + W를 눌러요.",
                    en: "Click the Picky icon in the menu bar to open Hub in its own window. Closing it does not quit Picky or stop your Pickles. Press Cmd + W to close it.")),
                .init(clip: hubConversation, caption: (
                    ko: "왼쪽 목록에서 페이지를 골라요. 대시보드에서는 Picky와 함께한 날과 가이드, 빠른 시작을 보고, ‘최근 대화’에서는 Picky와 나눈 대화를 봐요. 아래 입력창으로 바로 메시지도 보낼 수 있어요.",
                    en: "Pick a page in the sidebar. The Dashboard shows your days with Picky, guides, and Quick Start; Recent Conversation shows your chat with Picky. You can send a message right from the composer at the bottom.")),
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

        // Screen-context capsule (included / left out) and the Clear drawing button.
        try StageLayers.render("ctx-capsule-in", pad: 8) { StageCaptureContextCapsule(isIncluded: true) }
        try StageLayers.render("ctx-capsule-out", pad: 8) { StageCaptureContextCapsule(isIncluded: false) }
        try StageLayers.render("clear-btn", pad: 24) { StageClearDrawingButton(isHovered: false) }
        try StageLayers.render("clear-btn-hover", pad: 24) { StageClearDrawingButton(isHovered: true) }

        // Main-turn Stop pill states and the Escape keycaps (frame chrome, placed in frame points).
        for (name, state) in [("rest", PickyMainCancelPillState.rest), ("hover", .hover),
                              ("armed", .escapeArmed), ("cancelled", .cancelled)] {
            let model = PickyMainCancelPillViewModel()
            model.state = state
            try StageLayers.render("stop-pill-\(name)", size: stopPillSize) {
                PickyMainCancelPillView(viewModel: model, onHoverChanged: { _ in }, onCancel: {})
            }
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

    static let stopPillSize = CGSize(width: 260, height: 82)
    /// `PickyMainCancelPillPanelManager`: centered on the cursor's display, 64 pt below its top edge.
    static let stopPillOrigin = CGPoint(x: (DesktopState.size.width - 260) / 2, y: 64)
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

    // MARK: Mark the screen while you ask

    static func inkTip(_ progress: Double) -> CGPoint {
        inkPoints[min(inkPoints.count - 1, Int(progress * Double(inkPoints.count - 1)))]
    }

    static let inkDraw = GuideClip(duration: 5.4) { t in
        var s = DesktopState()
        let draw = easeInOut(prog(t, 1.3, 2.4))
        s.cursor = draw > 0 ? inkTip(draw) : inkPoints[0]
        s.mascotTime = t
        s.mascot = t < 0.6 ? .idle : (t < 4.3 ? .listening : .processing)
        s.captureBorder = window(t, 0.7, 4.9, fade: 0.25)
        if t >= 1.0 { s.voice = prefixLayer("ink-voice", inkSpoken, words: false, prog(t, 1.0, 0.9)) }
        if draw > 0 {
            let layer = max(1, min(inkLayerCount, Int(ceil(draw * Double(inkLayerCount)))))
            s.aboveHUD = [overlay("ink-ring-\(layer)", at: inkCrop.origin)]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.55, focus: CGPoint(x: 480, y: 545)),
                          keys: pushToTalkKeys(t, show: 0.2, press: 0.6, release: 4.3, hide: 4.9))
    }

    static let inkReply = GuideClip(duration: 6.6) { t in
        var s = DesktopState()
        s.cursor = inkPoints[inkPoints.count - 1]
        s.mascotTime = t
        s.mascot = t < 0.4 ? .listening : (t < 2.6 ? .processing : .responding)
        s.captureBorder = 1 - prog(t, 0.4, 0.3)
        let fade = 1 - prog(t, 0.5, 0.3)
        if fade > 0 { s.aboveHUD = [overlay("ink-ring-\(inkLayerCount)", at: inkCrop.origin, opacity: fade)] }
        if t >= 0.8 && t < 2.7 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 0.8, 2.7, fade: 0.2) }
        if t >= 2.6 { s.reply = prefixLayer("ink-reply", inkReplyText, words: true, prog(t, 2.6, 1.5)) }
        if t >= 3.4 { s.annotations = "ink-annot"; s.annotationsOpacity = prog(t, 3.4, 0.3) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.55, focus: CGPoint(x: 480, y: 545)),
                          keys: pushToTalkKeys(t, show: -1, press: -0.5, release: 0.4, hide: 1.0))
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

    static let ctxToggle = GuideClip(duration: 7.2) { t in
        var s = DesktopState()
        let cancel = ctxButtonCenter(included: true)
        let include = ctxButtonCenter(included: false)
        var included = true
        if t >= 1.9 && t < 4.7 { included = false }
        // Pointer: to Cancel, click, to Include, click.
        if t < 2.8 {
            s.cursor = pointerPath(t, from: CGPoint(x: 940, y: 300), to: cancel, start: 0.4, duration: 1.1)
        } else {
            s.cursor = pointerPath(t, from: cancel, to: include, start: 2.8, duration: 0.9)
        }
        if t >= 1.5 && t < 1.95 { s.clickRipple = (cancel, prog(t, 1.5, 0.45)) }
        if t >= 4.2 && t < 4.65 { s.clickRipple = (include, prog(t, 4.2, 0.45)) }
        s.mascotTime = t
        s.mascot = .listening
        s.captureBorder = included ? (t >= 4.7 ? prog(t, 4.7, 0.25) : 1) : 0
        s.top = [centered(included ? "ctx-capsule-in" : "ctx-capsule-out", on: ctxCapsuleCenter)]
        return GuideFrame(desktop: s, camera: ctxCamera)
    }

    // MARK: Clear drawing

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
    static let stopPillTip = CGPoint(x: DesktopState.size.width / 2, y: 78)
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

    // MARK: Hub tour

    static let hubCamera = Camera(zoom: 1.2, focus: CGPoint(x: 800, y: 450))
    static let hubWindowOrigin = CGPoint(x: hubOrigin.x - 40, y: hubOrigin.y - 40)

    static let hubOpen = GuideClip(duration: 4.4) { t in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pointerPath(t, from: CGPoint(x: 1120, y: 340), to: menuIcon, start: 0.3, duration: 0.9)
        if t >= 1.5 && t < 1.95 { s.clickRipple = (menuIcon, prog(t, 1.5, 0.45)) }
        if t >= 1.6 {
            let p = easeOut(prog(t, 1.6, 0.45))
            let size = StageLayers.load("hub-window-dashboard").size
            let k = lerp(0.95, 1, p)
            let center = CGPoint(x: hubWindowOrigin.x + size.width / 2, y: hubWindowOrigin.y + size.height / 2)
            s.belowHUD = [StageOverlay(name: "hub-window-dashboard",
                                       origin: CGPoint(x: center.x - size.width * k / 2, y: center.y - size.height * k / 2),
                                       opacity: p, scale: k)]
        }
        let pull = easeInOut(prog(t, 1.9, 0.5))
        return GuideFrame(desktop: s, camera: Camera.mix(Camera(zoom: 1.7, focus: CGPoint(x: 1300, y: 250)), hubCamera, pull))
    }

    /// Sidebar row for Recent Conversation inside the Hub window (desktop points).
    static let hubConversationRow = CGPoint(x: hubOrigin.x + 90, y: hubOrigin.y + 394)

    static let hubConversation = GuideClip(duration: 4.8) { t in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pointerPath(t, from: CGPoint(x: hubOrigin.x + 560, y: hubOrigin.y + 400), to: hubConversationRow, start: 0.5, duration: 1.0)
        if t >= 1.8 && t < 2.25 { s.clickRipple = (hubConversationRow, prog(t, 1.8, 0.45)) }
        let mix = easeOut(prog(t, 1.9, 0.3))
        s.belowHUD = [
            overlay("hub-window-dashboard", at: hubWindowOrigin),
            overlay("hub-window-conversation", at: hubWindowOrigin, opacity: mix),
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
