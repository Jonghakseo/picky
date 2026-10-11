// 고급 (advanced) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum AdvancedGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "teach-rules",
            steps: [
                .init(clip: ruleSpeak),
                .init(clip: ruleReply),
                .init(clip: ruleFile),
            ]
        ),
        GuideDefinition(
            id: "terminal-resume",
            steps: [
                .init(clip: resumeCopy),
                .init(clip: resumeTerminal),
                .init(clip: resumeSync),
            ]
        ),
        GuideDefinition(
            id: "scheduled-jobs",
            steps: [
                .init(clip: scheduleAsk),
                .init(clip: scheduleCalendar),
                .init(clip: scheduleDetail),
            ]
        ),
        GuideDefinition(
            id: "mcp-servers",
            steps: [
                .init(clip: mcpList),
                .init(clip: mcpAdded),
            ]
        ),
        GuideDefinition(
            id: "phone-access",
            steps: [
                .init(clip: phoneSetup),
                .init(clip: phonePair),
                .init(clip: phoneUse),
            ]
        ),
        GuideDefinition(
            id: "pi-handoff",
            steps: [
                .init(clip: handoffType),
                .init(clip: handoffDock),
                .init(clip: handoffCard),
            ]
        ),
    ] }

    // MARK: Layers

    static let editorSize = CGSize(width: 720, height: 300)
    static let terminalSize = CGSize(width: 580, height: 330)
    static let terminalOrigin = CGPoint(x: 690, y: 190)
    static let resumeTerminalSize = CGSize(width: 680, height: 400)
    static let resumeTerminalOrigin = CGPoint(x: 260, y: 170)
    static var handoffTypedStops: [String] { AdvLayers.typedStops(AdvCopy.handoffCommand, step: 3) }
    static var resumeTypedStops: [String] { AdvLayers.typedStops(AdvCopy.terminalFollowUp, step: 2) }

    static func renderLayers(hub: StageHubFixture) throws {
        let F = StageFixtures.self

        // teach-rules
        try AdvLayers.renderVoice("adv-rule-voice", AdvCopy.ruleSpoken)
        try AdvLayers.renderReply("adv-rule-reply", AdvCopy.ruleReply)
        let editorLines: [AdvEditorLine] = [
            .init(text: "## Persona", kind: .heading), .init(text: "…", kind: .gap),
            .init(text: "## Work routing", kind: .heading), .init(text: "…", kind: .gap),
            .init(text: "## Self-update", kind: .heading), .init(text: "…", kind: .gap),
            .init(text: ""),
            .init(text: "## Pickle execution", kind: .added),
            .init(text: AdvCopy.ruleLine, kind: .added),
        ]
        try StageLayers.renderFixture("adv-rule-editor", size: AdvEditorWindow.layerSize(editorSize)) {
            AdvEditorWindow(title: "AGENTS.md", lines: editorLines, size: editorSize)
        }

        // terminal-resume
        let artifact = PickyArtifact(id: "pr", kind: "report", title: tr("PR 설명 초안", "PR description draft"),
                                     path: "/tmp/pr.md", url: nil, updatedAt: StageClock.ago(20))
        let before = Array(F.loginDoneMessages.prefix(3))
        let followUp = F.message("u-pr", .userText, ago: 40, AdvCopy.terminalFollowUp)
        let prReply = F.message("a-pr", .agentText, ago: 25, AdvCopy.terminalReply)
        let loginTitle = tr("로그인 테스트 수정", "Fix login tests")
        try AdvLayers.renderCard("adv-card-resume-0", AdvLayers.session(
            id: "login", title: loginTitle, summary: tr("테스트 18개 통과", "18 tests passing"),
            status: .completed, running: false, messages: before, artifacts: [artifact]))
        try AdvLayers.renderCard("adv-card-resume-1", AdvLayers.session(
            id: "login", title: loginTitle, summary: tr("PR #482 올림", "Opened PR #482"),
            status: .completed, running: false, messages: before + [followUp, prReply], artifacts: [artifact],
            sync: PickyTerminalSessionSyncOutcome(sessionId: "login", baselineFound: true, importedMessageCount: 2,
                                                  activeLastMessageId: "a-pr", baselinePiMessageId: "a3")))
        for (name, highlight) in [("adv-menu", nil), ("adv-menu-copy", "copy"), ("adv-menu-sync", "sync")] as [(String, String?)] {
            try StageLayers.renderFixture(name, size: CGSize(width: 250 + AdvMacMenu.margin * 2, height: 392)) {
                AdvMacMenu.conversationMenu(highlight: highlight)
            }
        }
        let shop = "/Users/you/shop"
        let history: [AdvTermLine] = [
            .init(text: "pi · \(shop)", style: .dim), .init(text: "", style: .dim),
            .init(text: "> " + F.loginDoneMessages[0].text!, style: .user),
            .init(text: tr("다 고쳤어요. 로그인 테스트 18개가 모두 통과했고, CI도 초록불이에요.",
                           "All fixed. All 18 login tests pass and CI is green."), style: .agent),
            .init(text: "", style: .dim),
        ]
        let rs = resumeTerminalSize
        try AdvLayers.renderTerminal("adv-term-empty", title: "zsh", lines: [.init(text: "% ", style: .command)], size: rs, caret: true)
        try AdvLayers.renderTerminal("adv-term-paste", title: "zsh", lines: [.init(text: "% " + AdvCopy.resumeCommand, style: .command)], size: rs)
        for (i, typed) in resumeTypedStops.enumerated() {
            try AdvLayers.renderTerminal("adv-term-type-\(i)", title: "pi", lines: history + [.init(text: "> " + typed, style: .user)], size: rs, caret: true)
        }
        try AdvLayers.renderTerminal("adv-term-hist", title: "pi", lines: history + [.init(text: "> ", style: .user)], size: rs, caret: true)
        try AdvLayers.renderTerminal("adv-term-reply", title: "pi", lines: history + [
            .init(text: "> " + AdvCopy.terminalFollowUp, style: .user), .init(text: AdvCopy.terminalReply, style: .agent),
            .init(text: "", style: .dim), .init(text: "> ", style: .user)], size: rs, caret: true)

        // scheduled-jobs
        try AdvLayers.renderQuickInput("adv-sched-quick", AdvCopy.scheduleAsk)
        try AdvLayers.renderReply("adv-sched-reply", AdvCopy.scheduleReply)
        try AdvHub.renderCalendar(hub: hub)

        // mcp-servers
        try AdvHub.renderMcp(hub: hub)

        // phone-access
        try AdvHub.renderRemote(hub: hub)

        // pi-handoff
        let ts = terminalSize
        let piBase: [AdvTermLine] = [
            .init(text: "pi · \(shop)", style: .dim), .init(text: "", style: .dim),
            .init(text: "> " + tr("로그인 테스트 깨진 거 고쳐줘", "Fix the broken login tests"), style: .user),
            .init(text: tr("세션 쿠키 이름이 바뀐 게 원인 같아요. 픽스처를 고치고 테스트를 다시 돌리는 중…",
                           "The session cookie rename looks like the cause. Fixing the fixtures and rerunning the tests…"), style: .agent),
            .init(text: "", style: .dim),
        ]
        for (i, typed) in handoffTypedStops.enumerated() {
            try AdvLayers.renderTerminal("adv-hand-type-\(i)", title: "pi", lines: piBase + [.init(text: "> " + typed, style: .user)], size: ts, caret: true)
        }
        try AdvLayers.renderTerminal("adv-hand-base", title: "pi", lines: piBase + [.init(text: "> ", style: .user)], size: ts, caret: true)
        try AdvLayers.renderTerminal("adv-hand-done", title: "pi", lines: piBase + [
            .init(text: "> " + AdvCopy.handoffCommand, style: .user),
            .init(text: "Picky Pickle started: " + AdvCopy.handoffInstruction, style: .notice),
            .init(text: "", style: .dim), .init(text: "> ", style: .user)], size: ts, caret: true)
        try AdvLayers.renderHandoffDock()
        let kickoff = F.message("h1", .userText, ago: 20, AdvCopy.handoffInstruction)
        let activity = F.message("hact", .agentActivity, ago: 12, nil, activity: PickyActivitySummary(bash: 2, read: 4))
        let hello = F.message("h2", .agentText, ago: 6,
            tr("Pi 세션에서 하던 로그인 테스트 수정을 이어받았어요. 마지막 테스트 결과부터 확인할게요.",
               "I picked up the login test fix from the Pi session. I'll check the last test run first."))
        try AdvLayers.renderCard("adv-card-handoff", AdvLayers.session(
            id: "handoff", title: AdvCopy.handoffInstruction, summary: AdvLayers.handoffSpec.summary,
            status: .running, running: true, messages: [kickoff, activity, hello]))
    }

    // MARK: Shared geometry

    static let hubOrigin = CGPoint(x: 290, y: 90)
    static var cardOrigin: CGPoint { DesktopState.cardOrigin }
    /// The ⋯ button in the card header, in desktop points.
    static var ellipsis: CGPoint { CGPoint(x: cardOrigin.x + StageLayerSet.cardWidth - 50, y: cardOrigin.y + 23) }
    static var cardCamera: Camera { Camera(zoom: 1.6, focus: CGPoint(x: cardOrigin.x + 250, y: 300)) }

    static func keyframePoint(_ t: Double, _ keys: [(Double, CGPoint)]) -> CGPoint {
        guard var previous = keys.first else { return .zero }
        if t <= previous.0 { return previous.1 }
        for key in keys.dropFirst() {
            if t <= key.0 {
                let span = max(0.0001, key.0 - previous.0)
                return lerp(previous.1, key.1, easeInOut(clamp01((t - previous.0) / span)))
            }
            previous = key
        }
        return previous.1
    }

    static func ripple(_ t: Double, at start: Double, _ point: CGPoint) -> (CGPoint, Double)? {
        t >= start && t < start + 0.45 ? (point, prog(t, start, 0.45)) : nil
    }

    // MARK: teach-rules

    static let pRule = CGPoint(x: 760, y: 440)

    static let ruleSpeak = GuideClip(duration: 7.2) { t in
        var s = DesktopState()
        s.cursor = pRule
        s.mascotTime = t
        s.mascot = t < 0.7 ? .idle : (t < 4.6 ? .listening : .processing)
        s.captureBorder = window(t, 0.7, 5.4, fade: 0.25)
        if t >= 0.9 {
            s.voice = prefixLayer("adv-rule-voice", AdvCopy.ruleSpoken, words: false, prog(t, 0.9, 2.8))
            s.voiceOpacity = 1 - prog(t, 6.7, 0.3)
        }
        if t >= 4.9 { s.chips = "chips-thinking"; s.chipsOpacity = prog(t, 4.9, 0.2) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.7, focus: CGPoint(x: 830, y: 470)),
                          keys: pushToTalkKeys(t, show: 0.2, press: 0.7, release: 4.6, hide: 5.4))
    }

    static let ruleReply = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.cursor = pRule
        s.mascotTime = t
        s.mascot = .responding
        s.reply = prefixLayer("adv-rule-reply", AdvCopy.ruleReply, words: true, prog(t, 0.3, 2.2))
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.7, focus: CGPoint(x: 850, y: 470)))
    }

    static let ruleFile = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "adv-rule-editor", origin: CGPoint(x: 400, y: 190))]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.4, focus: CGPoint(x: 800, y: 340)))
    }

    // MARK: terminal-resume

    /// Row centers inside the staged menu, in desktop points.
    static var menuOrigin: CGPoint { CGPoint(x: ellipsis.x - 250 + 20 - AdvMacMenu.margin, y: ellipsis.y + 12 - AdvMacMenu.margin) }
    static var copyRow: CGPoint { CGPoint(x: menuOrigin.x + AdvMacMenu.margin + 90, y: menuOrigin.y + AdvMacMenu.margin + 42) }
    static var syncRow: CGPoint { CGPoint(x: menuOrigin.x + AdvMacMenu.margin + 90, y: menuOrigin.y + AdvMacMenu.margin + 68) }

    /// Pointer opens the card menu, picks `row`, and the menu closes. With `after`, the card then updates.
    static func menuClip(duration: Double, pick row: CGPoint, highlight: String, before: String, after: String?) -> GuideClip {
        GuideClip(duration: duration) { t in
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            s.dock = "dock-done"
            s.card = before
            s.cursor = keyframePoint(t, [(0, CGPoint(x: ellipsis.x - 220, y: ellipsis.y + 190)), (1.0, ellipsis),
                                         (1.9, ellipsis), (2.6, row)])
            let openAt = 1.15, pickAt = 3.3
            if t >= openAt && t < pickAt + 0.1 {
                let shown = min(prog(t, openAt, 0.12), 1 - prog(t, pickAt, 0.1))
                let name = t >= 2.6 ? "adv-menu-\(highlight)" : "adv-menu"
                s.aboveHUD = [StageOverlay(name: name, origin: menuOrigin, opacity: shown)]
            }
            s.clickRipple = ripple(t, at: 1.05, ellipsis) ?? ripple(t, at: pickAt, row)
            if let after, t >= 3.9 {
                s.cardPrevious = before
                s.card = after
                s.cardMix = easeOut(prog(t, 3.9, 0.5))
            }
            s.cursor = t > pickAt + 0.6 ? lerp(row, CGPoint(x: row.x - 80, y: row.y + 130), easeInOut(prog(t, pickAt + 0.6, 0.8))) : s.cursor
            return GuideFrame(desktop: s, camera: cardCamera)
        }
    }

    static var resumeCopy: GuideClip {
        menuClip(duration: 5.6, pick: copyRow, highlight: "copy", before: "adv-card-resume-0", after: nil)
    }

    static var resumeSync: GuideClip {
        menuClip(duration: 6.6, pick: syncRow, highlight: "sync", before: "adv-card-resume-0", after: "adv-card-resume-1")
    }

    static let resumeTerminal = GuideClip(duration: 8.6) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        let typedStart = 3.6, typedEnd = 5.8
        let layer: String
        if t < 0.5 { layer = "adv-term-empty" }
        else if t < 2.0 { layer = "adv-term-paste" }
        else if t < typedStart { layer = "adv-term-hist" }
        else if t < 6.2 {
            let stops = resumeTypedStops
            layer = t < typedStart + 0.15 ? "adv-term-hist" : "adv-term-type-\(min(stops.count - 1, Int(prog(t, typedStart, typedEnd - typedStart) * Double(stops.count))))"
        } else { layer = "adv-term-reply" }
        let origin = CGPoint(x: resumeTerminalOrigin.x - AdvTerminalWindow.margin, y: resumeTerminalOrigin.y - AdvTerminalWindow.margin)
        s.windows = [StageOverlay(name: layer, origin: origin)]
        var keys: GuideKeycaps.Spec?
        if t >= 0.2 && t < 1.5 {
            keys = shortcutKeys([("⌘", "command"), ("V", "v")], t, show: 0.2, press: 0.55, release: 1.0, hide: 1.5)
        } else if t >= 2.0 && t < 3.0 {
            keys = shortcutKeys([("↩", "return")], t, show: 2.0, press: 2.3, release: 2.5, hide: 3.0)
        } else if t >= 5.6 && t < 6.6 {
            keys = shortcutKeys([("↩", "return")], t, show: 5.6, press: 5.95, release: 6.15, hide: 6.6)
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.75, focus: CGPoint(x: resumeTerminalOrigin.x + 340, y: resumeTerminalOrigin.y + 170)), keys: keys)
    }

    // MARK: scheduled-jobs

    static let scheduleAsk = GuideClip(duration: 7.6) { t in
        var s = DesktopState()
        s.cursor = CGPoint(x: 560, y: 430)
        s.mascotTime = t
        s.mascot = t < 4.2 ? .idle : (t < 5.2 ? .processing : .responding)
        if t >= 0.95 && t < 4.5 {
            s.quickInput = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.2, 0.25))
            let typed = prog(t, 1.4, 2.0)
            s.quickInputLayer = typed <= 0 ? "adv-sched-quick-0" : prefixLayer("adv-sched-quick", AdvCopy.scheduleAsk, words: false, typed)
            s.captureBorder = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.6, 0.3))
        }
        if t >= 4.3 && t < 5.4 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.3, 5.4, fade: 0.2) }
        if t >= 5.2 { s.reply = prefixLayer("adv-sched-reply", AdvCopy.scheduleReply, words: true, prog(t, 5.2, 1.2)) }
        var keys: GuideKeycaps.Spec?
        if t >= 0.1 && t < 1.4 {
            let tapped = (t >= 0.45 && t < 0.6) || (t >= 0.75 && t < 0.9)
            keys = .init(keys: [("⌃", "control")], pressed: tapped, status: tr("두 번", "twice"), opacity: window(t, 0.1, 1.4, fade: 0.2))
        } else if t >= 3.7 && t < 4.7 {
            keys = .init(keys: [("↩", "return")], pressed: t >= 4.0 && t < 4.2, status: nil, opacity: window(t, 3.7, 4.7, fade: 0.2))
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 700, y: 470)), keys: keys)
    }

    static var calendarCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

    static let scheduleCalendar = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "adv-hub-calendar", origin: hubOrigin)]
        return GuideFrame(desktop: s, camera: calendarCamera)
    }

    /// The first projected run of the new job, where the pointer clicks.
    static let calendarMark = CGPoint(x: hubOrigin.x + 643, y: hubOrigin.y + 401)

    static let scheduleDetail = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = calendarMark
        s.windows = [StageOverlay(name: "adv-hub-calendar", origin: hubOrigin)]
        s.aboveHUD = [StageOverlay(name: "adv-hub-calendar-detail",
                                   origin: CGPoint(x: calendarMark.x - 280 - AdvPopover.margin, y: calendarMark.y + 18 - AdvPopover.margin))]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.45, focus: CGPoint(x: 880, y: 545)))
    }

    // MARK: mcp-servers

    static var mcpCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

    static let mcpList = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: hubOrigin.x + 285, y: hubOrigin.y + 235)
        s.windows = [StageOverlay(name: "adv-hub-mcp-1", origin: hubOrigin)]
        return GuideFrame(desktop: s, camera: mcpCamera)
    }

    static let mcpAdded = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: hubOrigin.x + 410, y: hubOrigin.y + 530)
        s.windows = [StageOverlay(name: "adv-hub-mcp-2", origin: hubOrigin)]
        return GuideFrame(desktop: s, camera: mcpCamera)
    }

    // MARK: phone-access

    static let phoneSetup = GuideClip.still {
        GuideFrame(replacement: AnyView(AdvCrop(layer: "adv-hub-remote", rect: CGRect(x: 0, y: 0, width: 1020, height: 637.5))))
    }

    static let phonePair = GuideClip.still {
        GuideFrame(replacement: AnyView(AdvCrop(layer: "adv-hub-remote", rect: CGRect(x: 0, y: 500, width: 1020, height: 637.5))))
    }

    static let phoneUse = GuideClip(duration: 7.0) { t in
        let list = "pwa-rooms-dark", room = "pwa-room-deploy-dark"
        let mix = easeInOut(prog(t, 1.7, 0.5))
        var taps: [AdvPhoneScene.Tap] = []
        // CSS pixel positions inside the 402×778 web viewport.
        if t >= 1.4 && t < 1.9 { taps.append(.init(point: CGPoint(x: 190, y: 462), progress: prog(t, 1.4, 0.5))) }
        if t >= 4.6 && t < 5.1 { taps.append(.init(point: CGPoint(x: 201, y: 259), progress: prog(t, 4.6, 0.5))) }
        let scene = AdvPhoneScene(screen: t < 1.7 ? list : room, previous: t >= 1.7 && mix < 1 ? list : nil, mix: mix, taps: taps)
        return GuideFrame(replacement: AnyView(scene))
    }

    // MARK: pi-handoff

    static var handoffCamera: Camera { Camera(zoom: 1.5, focus: CGPoint(x: 1120, y: 330)) }
    static var handoffTerminalLayerOrigin: CGPoint {
        CGPoint(x: terminalOrigin.x - AdvTerminalWindow.margin, y: terminalOrigin.y - AdvTerminalWindow.margin)
    }

    static let handoffType = GuideClip(duration: 7.0) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        let stops = handoffTypedStops
        let layer: String
        if t < 0.9 { layer = "adv-hand-base" }
        else if t < 4.3 { layer = "adv-hand-type-\(min(stops.count - 1, Int(prog(t, 0.9, 2.8) * Double(stops.count))))" }
        else { layer = "adv-hand-done" }
        s.windows = [StageOverlay(name: layer, origin: handoffTerminalLayerOrigin)]
        let keys = shortcutKeys([("↩", "return")], t, show: 3.6, press: 4.0, release: 4.25, hide: 4.9)
        return GuideFrame(desktop: s, camera: handoffCamera, keys: keys)
    }

    static let handoffDock = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "adv-hand-done", origin: handoffTerminalLayerOrigin)]
        s.dock = t < 1.2 ? "dock-pre" : "adv-dock-handoff"
        if t >= 1.2 { s.dockPrevious = "dock-pre"; s.dockMix = easeOut(prog(t, 1.2, 0.4)) }
        return GuideFrame(desktop: s, camera: handoffCamera)
    }

    static let handoffCard = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: 1010, y: 700)
        s.dock = "adv-dock-handoff-open"
        s.card = "adv-card-handoff"
        return GuideFrame(desktop: s, camera: cardCamera)
    }
}

// MARK: - Frame helpers

/// A crop of a rendered layer (layer points) scaled to fill the 960x600 frame.
struct AdvCrop: View {
    let layer: String
    let rect: CGRect

    var body: some View {
        let image = StageLayers.load(layer)
        let scale = GuideFrameView.size.width / rect.width
        Image(nsImage: image).resizable().interpolation(.high)
            .frame(width: image.size.width * scale, height: image.size.height * scale)
            .offset(x: -rect.minX * scale, y: -rect.minY * scale)
            .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height, alignment: .topLeading)
            .clipped()
    }
}

/// A phone bezel on the shared wallpaper with optional touch ripples (PWA captures are staged chrome).
struct AdvPhoneScene: View {
    struct Tap { let point: CGPoint; let progress: Double }

    let screen: String
    var previous: String? = nil
    var mix: Double = 1
    var taps: [Tap] = []
    static let phoneHeight: CGFloat = 544
    static let phoneTop: CGFloat = 28

    var body: some View {
        let height = Self.phoneHeight
        let unit = PhoneFrame.screenScale(height: height)
        let width = PhoneFrame.screenSize.width * unit
        let displayInset = (height - PhoneFrame.screenSize.height * unit) / 2
        let origin = CGPoint(x: GuideFrameView.size.width / 2 - width / 2, y: Self.phoneTop + displayInset)
        ZStack(alignment: .topLeading) {
            Image(nsImage: StageLayers.load("wallpaper")).resizable().interpolation(.high)
                .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height)
            PhoneFrame(screen: screen, previous: previous, mix: mix, height: height)
                .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height)
                .offset(y: Self.phoneTop + height / 2 - GuideFrameView.size.height / 2)
            ForEach(Array(taps.enumerated()), id: \.offset) { _, tap in
                let p = CGPoint(x: origin.x + tap.point.x * unit, y: origin.y + (PhoneFrame.statusHeight + tap.point.y) * unit)
                Circle().fill(Color.white.opacity(0.35 * (1 - tap.progress)))
                    .overlay(Circle().stroke(Color.white.opacity(0.85 * (1 - tap.progress)), lineWidth: 2))
                    .frame(width: 22 + 30 * tap.progress, height: 22 + 30 * tap.progress)
                    .position(p)
            }
        }
        .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height)
    }
}
