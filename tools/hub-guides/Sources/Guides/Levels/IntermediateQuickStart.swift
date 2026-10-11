// quick-start: Hub Quick Start page and the Pickle it opens.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    // MARK: Hub window helper (shared with the plugins guide)

    static let hubWindowOrigin = CGPoint(x: 290, y: 100)
    static let hubPad: CGFloat = 24

    /// The production Hub at its default size as a desktop window: rounded corners, a hairline, a shadow, and
    /// traffic lights over the sidebar. `PickyHubWindowController` draws the real title bar natively.
    @discardableResult
    static func renderHubWindow(_ name: String, hub: StageHubFixture, page: PickyHubPage) throws -> NSImage {
        hub.navigator.select(page)
        return try StageLayers.render(name, size: PickyHubTheme.Layout.defaultWindowSize, pad: hubPad) {
            ZStack(alignment: .topLeading) {
                PickyAppFontScaleRoot(store: hub.fontScaleStore) {
                    PickyHubRootView(dependencies: hub.dependencies, dockDisplayIDProvider: { nil })
                        .environmentObject(hub.appearanceStore)
                        .environmentObject(hub.hudVisibilityStore)
                        .environmentObject(hub.updaterController)
                        .environmentObject(hub.pluginReloadController)
                        .preferredColorScheme(.dark)
                }
                TrafficLights().padding(.leading, 18).padding(.top, 16)
            }
            .frame(width: PickyHubTheme.Layout.defaultWindowSize.width, height: PickyHubTheme.Layout.defaultWindowSize.height)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 1))
            .shadow(color: .black.opacity(0.4), radius: 20, x: 0, y: 10)
        }
    }

    // MARK: Mock data

    static var qsTitle: String { tr("랜딩 페이지 만들기", "Build a landing page") }

    /// The opening of the guide Hub sends as the first instruction (`PickyHubQuickStartLauncher.firstInstruction`),
    /// read from this checkout. The real bubble holds the whole guide, collapsed behind "Show more"; an offscreen
    /// card cannot scroll to the bottom, so only the heading and first paragraph are kept to leave room for the question.
    static func qsInstruction() throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let guide = try String(contentsOf: root.appendingPathComponent("Picky/Resources/quick-start-landing.md"), encoding: .utf8)
        let paragraphs = guide.components(separatedBy: "\n\n")
        let firstSentence = paragraphs[1].components(separatedBy: ". ").first.map { $0 + "." } ?? paragraphs[1]
        return paragraphs[0] + "\n\n" + firstSentence
    }

    static func qsQuestion() -> PickyExtensionUiRequest {
        PickyExtensionUiRequest(
            id: "qs-q1", sessionId: "landing", method: "askUserQuestion",
            title: nil, prompt: nil, description: nil, options: nil,
            questions: [PickyExtensionUiQuestion(
                id: "goal", type: .radio,
                prompt: tr("이 페이지로 무엇을 이루고 싶으세요?", "What should this page achieve?"),
                label: tr("목적", "Purpose"),
                options: [
                    .init(value: "signup", label: tr("가입·대기 명단 늘리기", "Get sign-ups or a waitlist")),
                    .init(value: "booking", label: tr("예약 받기", "Take bookings")),
                    .init(value: "sales", label: tr("제품 판매", "Sell a product")),
                ],
                allowOther: false, required: true, placeholder: nil, defaultValue: .string("signup"))],
            createdAt: StageClock.ago(4))
    }

    // MARK: Layers

    static func renderQuickStartLayers(hub: StageHubFixture) throws {
        try renderHubWindow("ia-hub-quickstart", hub: hub, page: .quickStart)

        let F = StageFixtures.self
        let instruction = try qsInstruction()
        let user = IntermediateStage.message("qs-u1", .userText, ago: 20, instruction)
        let question = qsQuestion()
        let asking = IntermediateStage.message("qs-q", .agentQuestion, ago: 4, nil, question: question)
        let working = IntermediateStage.session(id: "landing", title: qsTitle, status: .running, messages: [user],
                                                cwd: "/Users/you/Picky", summary: tr("첫 질문을 준비하고 있어요", "Preparing the first question"), running: true)
        let waiting = IntermediateStage.session(id: "landing", title: qsTitle, status: .waiting_for_input, messages: [user, asking],
                                                cwd: "/Users/you/Picky", summary: tr("질문에 답을 기다려요", "Waiting for your answer"), pending: question)
        try IntermediateStage.renderCard("ia-qs-card-a", commands: IntermediateStage.commands(), store: working)
        try IntermediateStage.renderCard("ia-qs-card-b", commands: IntermediateStage.commands(), store: waiting)

        let others = F.pickles.filter { $0.id != "login" }
        func dock(_ status: PickySessionStatus) -> [PickyHUDDockSession] {
            let landing = F.PickleSpec(id: "landing", title: qsTitle, status: status, summary: "")
            return ([landing] + others).map { F.dockSession($0) }
        }
        let group = PickyDockGroup(id: "launch", name: tr("출시 준비", "Launch prep"), color: .blue,
                                   memberSessionIDs: ["copy", "report", "qa"], isCollapsed: false)
        let layout = PickyDockLayout(entries: [.session(id: "landing"), .session(id: "webhook"), .group(group), .session(id: "deps")])
        try StageLayers.render("ia-qs-dock-a", pad: 24) {
            IntermediateStage.dockRail(sessions: dock(.running), layout: layout, openedSessionID: "landing")
        }
        try StageLayers.render("ia-qs-dock-b", pad: 24) {
            IntermediateStage.dockRail(sessions: dock(.waiting_for_input), layout: layout, openedSessionID: "landing")
        }
    }

    // MARK: Clips

    /// Hub-local position of the landing card's Start button (from the rendered layer).
    static let qsStartInHub = CGPoint(x: 283, y: 338)

    static let qsHub = GuideClip(duration: 3.2) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showBrowser = false
        let target = CGPoint(x: hubWindowOrigin.x + qsStartInHub.x, y: hubWindowOrigin.y + qsStartInHub.y)
        s.cursor = lerp(CGPoint(x: 1000, y: 640), target, easeInOut(prog(t, 0.3, 1.0)))
        if t >= 1.6 && t < 2.05 { s.clickRipple = (target, prog(t, 1.6, 0.45)) }
        s.windows = [StageOverlay(name: "ia-hub-quickstart", origin: CGPoint(x: hubWindowOrigin.x - hubPad, y: hubWindowOrigin.y - hubPad))]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)))
    }

    /// The new Pickle opens and asks its first question.
    static let qsPickle = GuideClip(duration: 6.4) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showPointer = false
        let asked = t >= 2.2
        s.card = asked ? "ia-qs-card-b" : "ia-qs-card-a"
        s.dock = asked ? "ia-qs-dock-b" : "ia-qs-dock-a"
        if t >= 2.2 && t < 2.45 {
            s.cardPrevious = "ia-qs-card-a"; s.cardMix = easeOut(prog(t, 2.2, 0.25))
            s.dockPrevious = "ia-qs-dock-a"; s.dockMix = easeOut(prog(t, 2.2, 0.25))
        }
        s.cardIn = prog(t, 0.0, 0.4)
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1000, y: 410)))
    }
}
