// Layers the advanced guides draw. Picky surfaces are production views with mock
// data; the terminal, editor, menu, and popover are staged around them.
import AppKit
import SwiftUI
@testable import Picky

/// Mock text that appears inside advanced guide frames.
enum AdvCopy {
    // teach-rules
    static var ruleSpoken: String {
        tr("앞으로 picky 레포 얘기하면 ~/Projects/picky에서 Pickle 시작해줘",
           "From now on, when I mention the picky repo, start the Pickle in ~/Projects/picky")
    }
    static var ruleReply: String {
        tr("알겠어요. 이 규칙을 **AGENTS.md**의 **Pickle execution** 섹션에 적었어요.",
           "Got it. I added this rule to the **Pickle execution** section of **AGENTS.md**.")
    }
    static var ruleLine: String {
        tr("- picky 레포 요청은 ~/Projects/picky에서 Pickle을 시작하고, 그 폴더의 AGENTS.md를 따른다.",
           "- For the picky repo, start Pickles in ~/Projects/picky and follow its AGENTS.md.")
    }

    // terminal-resume and pi-handoff
    static let sessionFile = "/Users/you/.pi/agent/sessions/--Users-you-shop--/2026-10-11T05-12-40_login-tests.jsonl"
    static var resumeCommand: String { PickyPiTerminalCommand.makeCliResumeCommand(sessionFilePath: sessionFile, cwd: "/Users/you/shop") }
    static var terminalFollowUp: String { tr("고마워. PR 올려줘", "Thanks. Open the PR") }
    static var terminalReply: String {
        tr("PR #482를 올렸어요. 설명은 리포트에 정리해 둔 초안을 그대로 넣었어요.",
           "I opened PR #482 with the draft from the report as its description.")
    }
    static var handoffInstruction: String { tr("이어서 진행하고 최종 리포트까지 만들어줘", "continue and produce a final report") }
    static var handoffCommand: String { "/handoff-to-picky \(handoffInstruction)" }

    // scheduled-jobs
    static var scheduleAsk: String { tr("매일 오전 9시에 열린 PR 목록을 요약해줘", "Every day at 9, summarize open PRs") }
    static var scheduleReply: String {
        tr("매일 오전 9시에 실행하는 작업으로 예약했어요.", "I scheduled it to run every day at 9:00 AM.")
    }
    static var scheduleInstructions: String {
        tr("열린 PR 목록을 가져와서 리뷰가 필요한 순서로 정리해 줘.\n리뷰어가 정해지지 않은 PR은 따로 표시해 줘.",
           "Fetch the list of open PRs and sort them by how soon they need review.\nFlag PRs that have no reviewer yet.")
    }
}

/// Fixture builders and layer rendering shared by the advanced guides.
@MainActor
enum AdvLayers {
    static let commands = PickySessionListViewModel(client: FakePickyAgentClient())
    static var cardSize: CGSize { CGSize(width: StageLayerSet.cardWidth, height: StageLayerSet.cardHeight) }

    // MARK: Prefix text

    static func renderVoice(_ base: String, _ text: String) throws {
        for (n, prefix) in StageLayerSet.prefixes(of: text, words: false).enumerated() {
            try StageLayers.render("\(base)-\(n + 1)", pad: 24) { StageVoicePromptBubble(text: prefix) }
        }
    }

    static func renderReply(_ base: String, _ text: String) throws {
        for (n, prefix) in StageLayerSet.prefixes(of: text, words: true).enumerated() {
            try StageLayers.render("\(base)-\(n + 1)", pad: 24) {
                PickyCursorResponseBubbleView(layout: PickyCursorResponseBubbleLayout(sourceText: prefix))
            }
        }
    }

    static func renderQuickInput(_ base: String, _ text: String) throws {
        for (n, prefix) in ([""] + StageLayerSet.prefixes(of: text, words: false)).enumerated() {
            let quick = QuickInputPanelViewModel()
            quick.draftText = prefix
            quick.beginPresentation()
            try StageLayers.render("\(base)-\(n)", pad: 8) { QuickInputPanelView(viewModel: quick, tasks: PickyMainTaskStore()) }
        }
    }

    // MARK: Pickle sessions

    static func session(id: String, title: String, summary: String, status: PickySessionStatus, running: Bool,
                        messages: [PickySessionMessage], artifacts: [PickyArtifact] = [],
                        sync: PickyTerminalSessionSyncOutcome? = nil) -> PickySessionStore {
        let tool = PickyToolActivity(
            toolCallId: "call-bash", name: "bash", status: "running",
            argsPreview: StageLang.isEnglish ? #"{"command":"pnpm vitest run login","title":"Run login tests"}"# : #"{"command":"pnpm vitest run login","title":"로그인 테스트 실행"}"#,
            startedAt: StageClock.ago(42))
        var session = PickyAgentSession(
            id: id, title: title, status: status, cwd: "/Users/you/shop", createdAt: StageClock.ago(300), updatedAt: StageClock.ago(5),
            lastSummary: summary, logs: [], tools: running ? [tool] : [], artifacts: artifacts,
            changedFiles: [
                PickyChangedFile(path: "tests/fixtures/session.ts", status: "modified", summary: nil),
                PickyChangedFile(path: "tests/e2e/login.spec.ts", status: "modified", summary: nil),
            ],
            messages: messages,
            activitySummary: PickyActivitySummary(edit: 2, bash: 4, read: 7),
            contextUsage: PickyContextUsage(tokens: 41_200, contextWindow: 200_000, percent: 20.6),
            currentAssistantRun: PickyAssistantRunMetadata(model: "claude-opus-5-5", thinkingLevel: .medium))
        session.messageJournalAvailable = true
        var card = PickySessionCard.fromAgentSession(session)
        card.agentCycle = .init(cycleId: "stage", runtimeInstanceId: "stage",
                                phase: running ? .responding : .idle, outcome: nil, controlGeneration: 1)
        card.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 0, pendingCompletionCount: 0,
                                      uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true)
        card.asyncTasks = []
        card.completionTickets = []
        card.lastTerminalSyncOutcome = sync
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        return store
    }

    static func renderCard(_ name: String, _ store: PickySessionStore) throws {
        try StageLayers.render(name, size: cardSize) {
            PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: cardSize.height,
                                      width: cardSize.width, fixedHeight: cardSize.height)
        }
    }

    // MARK: Dock

    static let handoffSpec = StageFixtures.PickleSpec(
        id: "handoff", title: AdvCopy.handoffInstruction, status: .running,
        summary: tr("Pi 세션에서 이어받아 진행 중", "Continuing from the Pi session"))

    static func renderHandoffDock() throws {
        let F = StageFixtures.self
        let pickles = [handoffSpec] + F.pickles.filter { $0.id != "login" }
        let group = PickyDockGroup(id: "launch", name: tr("출시 준비", "Launch prep"), color: .blue,
                                   memberSessionIDs: ["copy", "report", "qa"], isCollapsed: false)
        let layout = PickyDockLayout(entries: [.session(id: "handoff"), .session(id: "webhook"), .group(group), .session(id: "deps")])
        try StageLayers.render("adv-dock-handoff-collapsed", pad: 24) {
            stageDockRail(sessions: pickles.map { F.dockSession($0) }, layout: layout, openedSessionID: nil, expanded: false)
        }
        try StageLayers.render("adv-dock-handoff", pad: 24) {
            stageDockRail(sessions: pickles.map { F.dockSession($0) }, layout: layout, openedSessionID: nil)
        }
        try StageLayers.render("adv-dock-handoff-open", pad: 24) {
            stageDockRail(sessions: pickles.map { F.dockSession($0) }, layout: layout, openedSessionID: "handoff")
        }
    }

    // MARK: Terminal states

    /// Growing prefixes of the typed line, `step` characters at a time.
    static func typedStops(_ text: String, step: Int) -> [String] {
        let chars = Array(text)
        var stops = Array(stride(from: step, to: chars.count, by: step)).map { String(chars.prefix($0)) }
        stops.append(text)
        return stops
    }

    static func renderTerminal(_ name: String, title: String, lines: [AdvTermLine], size: CGSize, caret: Bool = false) throws {
        try StageLayers.renderFixture(name, size: AdvTerminalWindow.layerSize(size)) {
            AdvTerminalWindow(title: title, lines: lines, size: size, showsCaret: caret)
        }
    }
}
