// tool-history: the running tool line in a card opens the Tool History window for the reply in progress.
// The tool calls and the window frame come from IntermediateResults.swift.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    static var toolHistoryGuide: GuideDefinition {
        GuideDefinition(
            id: "tool-history",
            steps: [
                .init(clip: historyOpen),
                .init(clip: historyWindow),
            ]
        )
    }

    // MARK: Layers

    /// The Pickle mid-work, and the window its running tool line opens: the calls so far, the last one still running.
    static func renderToolHistoryLayers() throws {
        let title = tr("로그인 테스트 수정", "Fix login tests")
        try AdvLayers.renderCard("ith-card", AdvLayers.session(
            id: "login", title: title, summary: tr("로그인 테스트 다시 실행 중", "Rerunning login tests"),
            status: .running, running: true, messages: Array(StageFixtures.loginMessages.prefix(5))))

        let done = Array(toolActivities().prefix(8))
        let running = PickyToolActivity(
            toolCallId: "t9", name: "bash", status: "running",
            argsPreview: StageLang.isEnglish ? #"{"command":"pnpm vitest run login","title":"Run login tests"}"# : #"{"command":"pnpm vitest run login","title":"로그인 테스트 실행"}"#,
            startedAt: StageClock.ago(42))
        let snapshot = PickyToolHistorySnapshot(tools: done + [running], sessionFilePath: "/Users/you/.pi/agent/sessions/login.jsonl",
                                                workingDirectory: "/Users/you/shop")
        let history = PickyToolHistoryViewerModel(title: title, snapshot: snapshot, scope: .dateRange(start: nil, end: nil),
                                                  refresh: { snapshot }) { _, file, part, _ in
            PickyToolHistoryDetailResult(sessionId: "stage", requestId: "stage", toolCallId: "stage", expectedSessionFile: file,
                                         part: part, status: .unavailable)
        }
        try StageLayers.render("ith-history", size: historyWindowSize, pad: windowPad) {
            IntermediateWindow(title: L10n.t("hud.toolHistory.windowTitle", title), size: historyWindowSize) {
                PickyToolHistoryViewerWindowView(model: history)
            }
        }
    }

    // MARK: Clips

    /// The running tool line in the card (card points), found by looking at the rendered layer. The English reply above it
    /// wraps longer, so the line sits lower.
    static var runningToolRowInCard: CGPoint { CGPoint(x: 120, y: StageLang.isEnglish ? 396 : 375) }

    private static var historyOrigin: CGPoint {
        CGPoint(x: resultsWindowOrigin.x - windowPad, y: resultsWindowOrigin.y - windowPad)
    }

    private static func historyBase() -> DesktopState {
        var s = DesktopState()
        s.mascot = nil
        s.card = "ith-card"
        s.dock = "dock-open"
        return s
    }

    /// Click the running tool line in the card; the window for this reply opens.
    static let historyOpen = GuideClip(duration: 5.4) { t in
        var s = historyBase()
        let target = CGPoint(x: DesktopState.cardOrigin.x + runningToolRowInCard.x, y: DesktopState.cardOrigin.y + runningToolRowInCard.y)
        s.cursor = lerp(CGPoint(x: 1000, y: 640), target, easeInOut(prog(t, 0.3, 0.9)))
        if t >= 1.4 && t < 1.85 { s.clickRipple = (target, prog(t, 1.4, 0.45)) }
        if t >= 1.6 {
            let p = easeOut(prog(t, 1.6, 0.3))
            s.aboveHUD = [StageOverlay(name: "ith-history", origin: CGPoint(x: historyOrigin.x, y: historyOrigin.y + (1 - p) * 12), opacity: p)]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1150, y: 385)))
    }

    /// The window itself: every tool call of the reply so far, with its status and time.
    static let historyWindow = GuideClip.still {
        var s = historyBase()
        s.showPointer = false
        s.aboveHUD = [StageOverlay(name: "ith-history", origin: historyOrigin)]
        // The whole title bar stays in frame, clear of the staged menu bar above it.
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: resultsWindowOrigin.x + 450, y: resultsWindowOrigin.y + 267)))
    }
}
