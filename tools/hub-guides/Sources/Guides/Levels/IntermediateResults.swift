// results: open the latest reply as a report, then inspect the tool calls behind it.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    // MARK: Copy and mock data

    static var resultsTitle: String { tr("로그인 테스트 수정", "Fix login tests") }
    static var resultsReply: String {
        tr("""
        로그인 테스트를 고쳤어요.

        ## 원인
        세션 쿠키 이름이 `sid`에서 `shop_sid`로 바뀌었는데, 테스트 픽스처가 옛 이름을 쓰고 있었어요.

        ## 수정
        - `tests/fixtures/session.ts`
        - `tests/e2e/login.spec.ts`

        ## 확인
        로그인 테스트 18개가 모두 통과했고, CI도 초록불이에요.
        """, """
        I fixed the login tests.

        ## Cause
        The session cookie was renamed from `sid` to `shop_sid`, but the test fixtures still used the old name.

        ## Fix
        - `tests/fixtures/session.ts`
        - `tests/e2e/login.spec.ts`

        ## Result
        All 18 login tests pass and CI is green.
        """)
    }

    static func toolActivities() -> [PickyToolActivity] {
        func tool(_ id: String, _ name: String, _ args: String, _ result: String, failed: Bool = false, ms: Int, at: TimeInterval) -> PickyToolActivity {
            PickyToolActivity(toolCallId: id, name: name, status: failed ? "failed" : "succeeded", argsPreview: args, resultPreview: result,
                              startedAt: StageClock.ago(at), endedAt: StageClock.ago(at - Double(ms) / 1000), durationMs: ms)
        }
        let run = tr("로그인 테스트 실행", "Run login tests")
        let checkCI = tr("CI 확인", "Check CI")
        return [
            tool("t1", "read", #"{"path":"tests/e2e/login.spec.ts"}"#, "import { test } from '@playwright/test'", ms: 140, at: 200),
            tool("t2", "read", #"{"path":"src/auth/session.ts"}"#, "export const COOKIE = 'shop_sid'", ms: 90, at: 196),
            tool("t3", "grep", #"{"pattern":"sid","path":"tests"}"#, "tests/fixtures/session.ts:3: const cookie = 'sid'", ms: 210, at: 192),
            tool("t4", "bash", #"{"command":"pnpm vitest run login","title":"\#(run)"}"#, "Tests  2 failed | 16 passed", failed: true, ms: 8_400, at: 188),
            tool("t5", "read", #"{"path":"tests/fixtures/session.ts"}"#, "export const cookie = 'sid'", ms: 110, at: 170),
            tool("t6", "read", #"{"path":"tests/fixtures/users.ts"}"#, "export const users = []", ms: 80, at: 166),
            tool("t7", "edit", #"{"path":"tests/fixtures/session.ts","oldText":"'sid'","newText":"'shop_sid'"}"#, "Successfully replaced text in tests/fixtures/session.ts.", ms: 310, at: 150),
            tool("t8", "edit", #"{"path":"tests/e2e/login.spec.ts","oldText":"sid=","newText":"shop_sid="}"#, "Successfully replaced text in tests/e2e/login.spec.ts.", ms: 280, at: 140),
            tool("t9", "bash", #"{"command":"pnpm vitest run login","title":"\#(run)"}"#, "Tests  18 passed", ms: 7_900, at: 120),
            tool("t10", "bash", #"{"command":"git diff --stat","title":"\#(tr("변경 범위 확인", "Check the diff"))"}"#, "2 files changed", ms: 180, at: 108),
            tool("t11", "bash", #"{"command":"gh pr checks","title":"\#(checkCI)"}"#, "All checks passed", ms: 1_300, at: 100),
        ]
    }

    static let reportFileURL = URL(fileURLWithPath: "/Users/you/Library/Application Support/Picky/GeneratedReports/msg-7f3a2c.md")

    // MARK: Geometry

    static let resultsWindowOrigin = CGPoint(x: 676, y: 49)
    static let reportWindowSize = CGSize(width: 860, height: 680)
    static let historyWindowSize = CGSize(width: 900, height: 720)
    static let windowPad: CGFloat = 24
    /// The activity summary row in the card (card-local), found by looking at the rendered layer.
    static let activityRowInCard = CGPoint(x: 62, y: 218)

    // MARK: Layers

    static func renderResultsLayers() throws {
        let messages = [
            StageFixtures.loginDoneMessages[0],
            IntermediateStage.message("act", .agentActivity, ago: 30, nil, activity: PickyActivitySummary(edit: 2, bash: 3, read: 3)),
            IntermediateStage.message("a3", .agentText, ago: 20, resultsReply),
        ]
        let store = IntermediateStage.session(status: .completed, messages: messages, summary: tr("테스트 18개 통과", "18 tests passing"))
        try IntermediateStage.renderCard("ia-res-card", commands: IntermediateStage.commands(), store: store)

        for outline in [false, true] {
            let model = PickyReportViewerModel(title: resultsTitle, fileURL: reportFileURL, markdown: resultsReply)
            if outline { model.toggleOutline() }
            let title = L10n.t("hud.report.windowTitle", resultsTitle)
            let chrome = PickyReportViewerChrome.window(PickyReportWindowChrome(
                identity: .init(title: resultsTitle, groupName: nil, color: .defaultColor),
                tabs: [.init(id: "report", title: resultsTitle)],
                selectedID: "report",
                onSelectTab: { _ in },
                onCloseTab: { _ in },
                onOpenPickle: {}
            ))
            try StageLayers.render(outline ? "ia-res-report-outline" : "ia-res-report", size: reportWindowSize, pad: windowPad) {
                IntermediateWindow(title: title, size: reportWindowSize) {
                    PickyReportViewerWindowView(model: model, chrome: chrome)
                }
            }
        }

        let snapshot = PickyToolHistorySnapshot(tools: toolActivities(), sessionFilePath: "/Users/you/.pi/agent/sessions/login.jsonl",
                                                workingDirectory: "/Users/you/shop")
        let history = PickyToolHistoryViewerModel(title: resultsTitle, snapshot: snapshot, scope: .dateRange(start: nil, end: nil),
                                                  refresh: { snapshot }) { _, file, part, _ in
            PickyToolHistoryDetailResult(sessionId: "stage", requestId: "stage", toolCallId: "stage", expectedSessionFile: file,
                                         part: part, status: .unavailable)
        }
        let historyTitle = L10n.t("hud.toolHistory.windowTitle", resultsTitle)
        try StageLayers.render("ia-res-history", size: historyWindowSize, pad: windowPad) {
            IntermediateWindow(title: historyTitle, size: historyWindowSize) { PickyToolHistoryViewerWindowView(model: history) }
        }
    }

    // MARK: Clips

    private static func overlayOrigin() -> CGPoint {
        CGPoint(x: resultsWindowOrigin.x - windowPad, y: resultsWindowOrigin.y - windowPad)
    }

    /// Cmd + R on a finished Pickle opens its latest reply as a report.
    static let resultsReport = GuideClip(duration: 5.4) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showPointer = false
        s.card = "ia-res-card"
        s.dock = "ia-dock-idle"
        if t >= 1.6 {
            let p = easeOut(prog(t, 1.6, 0.3))
            s.aboveHUD = [StageOverlay(name: "ia-res-report", origin: CGPoint(x: overlayOrigin().x, y: overlayOrigin().y + (1 - p) * 12), opacity: p)]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1150, y: 385)),
                          keys: shortcutKeys([("⌘", "command"), ("R", "")], t, show: 0.5, press: 1.1, release: 1.7, hide: 2.4))
    }

    /// Cmd + Shift + O shows the outline of a report with two or more headings.
    static let resultsOutline = GuideClip(duration: 4.6) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showPointer = false
        s.card = "ia-res-card"
        s.dock = "ia-dock-idle"
        let shown = t >= 1.6
        s.aboveHUD = [StageOverlay(name: shown ? "ia-res-report-outline" : "ia-res-report", origin: overlayOrigin())]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1150, y: 385)),
                          keys: shortcutKeys([("⌘", "command"), ("⇧", "shift"), ("O", "")], t, show: 0.4, press: 1.1, release: 1.7, hide: 2.4))
    }

    /// Click the activity summary in a card to open Tool History.
    static let resultsHistory = GuideClip(duration: 5.4) { t in
        var s = DesktopState()
        s.mascot = nil
        s.card = "ia-res-card"
        s.dock = "ia-dock-idle"
        let target = CGPoint(x: DesktopState.cardOrigin.x + activityRowInCard.x, y: DesktopState.cardOrigin.y + activityRowInCard.y)
        s.cursor = lerp(CGPoint(x: 700, y: 640), target, easeInOut(prog(t, 0.3, 0.9)))
        if t >= 1.4 && t < 1.85 { s.clickRipple = (target, prog(t, 1.4, 0.45)) }
        if t >= 1.6 {
            let p = easeOut(prog(t, 1.6, 0.3))
            s.aboveHUD = [StageOverlay(name: "ia-res-history", origin: CGPoint(x: overlayOrigin().x, y: overlayOrigin().y + (1 - p) * 12), opacity: p)]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1150, y: 385)))
    }
}

/// A macOS window around a production view. The report and Tool History panels
/// use a transparent title bar over the window background, and SwiftUI lays the
/// content out below it, so this draws that 28pt bar (traffic lights and a
/// centered title) and puts the view beneath.
struct IntermediateWindow<Content: View>: View {
    let title: String
    let size: CGSize
    @ViewBuilder let content: Content
    static var titleBarHeight: CGFloat { 28 }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                HStack { TrafficLights().padding(.leading, 14); Spacer() }
                Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.white.opacity(0.8))
            }
            .frame(width: size.width, height: Self.titleBarHeight)
            .background(PickyAppearancePanelChrome.overlayBackground)
            content.frame(width: size.width, height: size.height - Self.titleBarHeight)
        }
        .frame(width: size.width, height: size.height)
        .background(PickyAppearancePanelChrome.overlayBackground)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 1))
        .shadow(color: .black.opacity(0.4), radius: 20, x: 0, y: 10)
    }
}
