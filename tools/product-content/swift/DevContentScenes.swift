import AppKit
import SwiftTerm
import SwiftUI
@testable import Picky

// Scenes for the landing section "From a quick question to real code changes":
// 09-review, 10-projects and 11-terminal.
//
// Production: the Dock with project groups, the conversation card (its git chip and the
// review window read a throwaway repository that render.sh creates with dev-repo.sh, through
// DevRepositoryQueries, which runs the Host's repository query code without a Host), the
// review window with a comment added through the real draft path, and the card's bottom
// terminal (resize grip and Local Terminal panel on SwiftTerm).
// Sample data: every conversation, the repository, and the terminal text, which is fed to
// SwiftTerm through a process host that never starts a shell. Static states, not a
// recorded model run.

/// The terminal panel's process boundary, without a process: nothing is spawned.
final class DevSceneTerminalHost: PickyTerminalProcessHosting {
    var processDelegate: LocalProcessTerminalViewDelegate?
    var processID: pid_t { 0 }
    private(set) var startedExecutable: String?
    func startPickyProcess(executable: String, args: [String], environment: [String]?, currentDirectory: String?) {
        startedExecutable = executable
    }
    func terminatePickyProcess() {}
}

final class DevSceneArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

final class DevSceneManualOrderStore: PickySessionManualOrderStoring {
    var manualOrder: [String] = []
    var isLegacyManualOrderReplayPending = false
}

// MARK: - Sample data

@MainActor
enum DevContentFixtures {
    static var repo = ""
    static let projectsCwd = "/Users/you/Projects/shop"

    static func agentSession(id: String, title: String, status: PickySessionStatus, cwd: String, summary: String,
                             messages: [PickySessionMessage] = [], activity: PickyActivitySummary = .zero) -> PickyAgentSession {
        var session = PickyAgentSession(
            id: id, title: title, status: status, cwd: cwd,
            createdAt: StageClock.ago(900), updatedAt: StageClock.ago(20),
            lastSummary: summary, logs: [], tools: [], artifacts: [], changedFiles: [],
            messages: messages, activitySummary: activity,
            contextUsage: PickyContextUsage(tokens: 38_400, contextWindow: 200_000, percent: 19.2),
            currentAssistantRun: PickyAssistantRunMetadata(model: "claude-opus-5-5", thinkingLevel: .medium))
        session.messageJournalAvailable = true
        return session
    }

    static func card(_ session: PickyAgentSession) -> PickySessionCard {
        var card = PickySessionCard.fromAgentSession(session)
        let finished = session.status == .completed
        card.agentCycle = .init(cycleId: "dev-\(session.id)", runtimeInstanceId: "dev-\(session.id)",
                                phase: finished ? .settled : .idle,
                                outcome: finished ? .completed : nil, controlGeneration: 1)
        card.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 0, pendingCompletionCount: 0,
                                      uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true)
        card.asyncTasks = []
        card.completionTickets = []
        return card
    }

    static func store(_ session: PickyAgentSession) -> PickySessionStore {
        let card = card(session)
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        return store
    }

    static var retryTitle: String { tr("결제 재시도 버그 수정", "Fix payment retries") }

    /// The finished coding Pickle. Its cwd is the sample repository, so the context
    /// line shows the real branch and `+N −M` chip.
    static var retryDone: PickyAgentSession {
        let m = IntermediateStage.message
        return agentSession(
            id: "payment-retry", title: retryTitle, status: .completed, cwd: repo,
            summary: tr("재시도 제한과 테스트 3개를 추가했어요", "Capped retries and added 3 tests"),
            messages: [
                m("r-u1", .userText, 640, tr("결제가 실패하면 재시도가 끝나지 않아요. 고치고 테스트도 추가해줘.",
                                              "Failed payments retry forever. Fix it and add tests."), nil, nil, nil, nil),
                m("r-act1", .agentActivity, 600, nil, PickyActivitySummary(edit: 2, bash: 4, read: 6), nil, nil, nil),
                m("r-a1", .agentText, 40, tr(
                    "`chargeWithRetry`가 시도 횟수를 세지 않아서, 결제 서버가 계속 실패하면 끝없이 다시 호출되고 있었어요.\n\n- 최대 5번까지만 재시도하고, 시도 사이 대기 시간을 늘려요.\n- 카드 거절(402)처럼 다시 해도 안 되는 오류는 바로 멈춰요.\n- 테스트 3개를 새 파일 `retry.test.ts`에 추가했어요.\n\n`pnpm test`가 통과했어요.",
                    "`chargeWithRetry` never counted attempts, so a failing payment server was called again and again.\n\n- Retries stop after five attempts, with a longer wait each time.\n- Errors a retry cannot fix, like a declined card (402), stop right away.\n- Added three tests in a new `retry.test.ts`.\n\n`pnpm test` passes."), nil, nil, nil, nil),
            ],
            activity: PickyActivitySummary(edit: 2, bash: 4, read: 6))
    }

    /// The same Pickle after the review comment came back and it lowered the cap.
    /// `reviewMessage` is what the review window's Send to Pickle produced.
    static func retryReviewed(reviewMessage: String) -> PickyAgentSession {
        let m = IntermediateStage.message
        var done = retryDone
        done.messages = [
            m("v-u2", .userText, 30, reviewMessage, nil, nil, nil, nil),
            m("v-act2", .agentActivity, 22, nil, PickyActivitySummary(edit: 2, bash: 1, read: 2), nil, nil, nil),
            m("v-a2", .agentText, 8, tr(
                "`MAX_ATTEMPTS`를 3으로 줄이고, 테스트도 3번 시도 기준으로 고쳤어요. `pnpm test`가 통과했어요.",
                "Lowered `MAX_ATTEMPTS` to 3 and updated the test. `pnpm test` passes."), nil, nil, nil, nil),
        ]
        done.lastSummary = tr("재시도를 3번으로 줄였어요", "Capped retries at three")
        return done
    }

    /// What the user ran in the card's terminal: sample output shown by the real SwiftTerm view.
    static var terminalTranscript: String {
        let e = "\u{1B}["
        let prompt = "\(e)1;32myou@MacBook\(e)0m \(e)1;34mshop\(e)0m % "
        return [
            prompt + "pnpm test payments",
            " \(e)32m✓\(e)0m src/payments/retry.test.ts \(e)2m(3 tests) 9ms\(e)0m",
            "   \(e)32m✓\(e)0m stops after three attempts",
            "   \(e)32m✓\(e)0m does not retry a declined card",
            "   \(e)32m✓\(e)0m waits longer before each retry",
            " \(e)2mTest Files\(e)0m  \(e)1;32m1 passed\(e)0m (1)",
            "      \(e)2mTests\(e)0m  \(e)1;32m3 passed\(e)0m (3)",
            prompt,
        ].joined(separator: "\r\n")
    }

    static func dockSession(_ session: PickyAgentSession) -> PickyHUDDockSession {
        PickyHUDDockSession(session: PickySessionCard.fromAgentSession(session))
    }

    static func others() -> [PickyAgentSession] {
        [
            agentSession(id: "product-list", title: tr("상품 목록 페이지 속도 개선", "Speed up the product list"), status: .running,
                         cwd: projectsCwd, summary: tr("느린 쿼리 분석 중", "Profiling slow queries")),
            agentSession(id: "refund-webhook", title: tr("환불 웹훅 테스트 보강", "Harden refund webhook tests"), status: .waiting_for_input,
                         cwd: "/Users/you/Projects/payments-api", summary: tr("테스트 DB를 새로 만들지 물어봐요", "Asks whether to create a test DB")),
            agentSession(id: "settlement", title: tr("정산 배치 로그 분석", "Read settlement batch logs"), status: .completed,
                         cwd: "/Users/you/Projects/payments-api", summary: tr("실패 원인 2가지를 찾았어요", "Found two failure causes")),
            agentSession(id: "onboarding", title: tr("온보딩 문서 정리", "Tidy the onboarding doc"), status: .completed,
                         cwd: "/Users/you/Documents/Handbook", summary: tr("목차를 새로 만들었어요", "Rebuilt the outline")),
            agentSession(id: "release-notes", title: tr("릴리스 노트 초안", "Draft release notes"), status: .completed,
                         cwd: "/Users/you/Documents/Handbook", summary: tr("초안을 만들었어요", "Draft is ready")),
            agentSession(id: "week-plan", title: tr("다음 주 일정 정리", "Plan next week"), status: .completed,
                         cwd: "/Users/you/Documents", summary: tr("일정 5개를 정리했어요", "Sorted five events")),
        ]
    }

    static func dockLayout(paymentsCollapsed: Bool) -> PickyDockLayout {
        PickyDockLayout(entries: [
            .session(id: "week-plan"),
            .group(PickyDockGroup(id: "g-shop", name: tr("쇼핑몰", "Shop"), color: .teal,
                                  memberSessionIDs: ["payment-retry", "product-list"], isCollapsed: false)),
            .group(PickyDockGroup(id: "g-payments", name: tr("결제 API", "Payments"), color: .purple,
                                  memberSessionIDs: ["refund-webhook", "settlement"], isCollapsed: paymentsCollapsed)),
            .group(PickyDockGroup(id: "g-handbook", name: tr("사내 문서", "Handbook"), color: .amber,
                                  memberSessionIDs: ["onboarding", "release-notes"], isCollapsed: true)),
        ])
    }
}

// MARK: - Scenes

@MainActor
enum DevContentScenes {
    struct Words: Decodable { let title: [String: String]; let subtitle: [String: String] }

    /// Renders the layers, then 09-review, 10-projects and 11-terminal into
    /// `work/screenshots/` like the other landing images.
    static func render(copyFile: URL, work: URL, repositoryRoot: URL) async throws {
        guard let repo = ProcessInfo.processInfo.environment["PICKY_PRODUCT_CONTENT_DEV_REPO"], !repo.isEmpty else {
            throw StageError.bitmap("PICKY_PRODUCT_CONTENT_DEV_REPO is not set; run tools/product-content/render.sh")
        }
        DevContentFixtures.repo = repo
        // The git chip and the review window ask the Host; this answers with the Host's own query code.
        let queries = DevRepositoryQueries(repositoryRoot: repositoryRoot)
        PickyGitRepositoryStatusHostSource.shared.queries = queries
        repositoryQueries = queries
        let copy = try JSONDecoder().decode([String: Words].self, from: Data(contentsOf: copyFile))
        try await renderLayers()
        let language = StageLang.isEnglish ? "en" : "ko"
        let canvas = CGSize(width: 1440, height: 900), viewport = CGSize(width: 1152, height: 648)
        func poster<V: View>(_ id: String, @ViewBuilder _ content: () -> V) throws {
            guard let words = copy[id], let title = words.title[language], let subtitle = words.subtitle[language] else {
                throw StageError.bitmap("\(id) is missing from assets/screenshots/copy.json")
            }
            let view = ContentPoster(title: title, subtitle: subtitle) { content() }
            try ContentRenderer.png(view, to: work.appendingPathComponent("screenshots/\(id).png"), size: canvas, scale: 2)
        }
        try poster("09-review") {
            LayerImage(name: "dev-review").frame(width: viewport.width, height: viewport.height)
        }
        // Card and Dock without a document behind the translucent card, like 05-conversation.
        var projects = DesktopState()
        projects.showBackdrop = false; projects.showBrowser = false; projects.mascot = nil; projects.showPointer = false
        projects.card = "dev-card-done"; projects.dock = "dev-dock-projects"
        try poster("10-projects") {
            DesktopViewport(state: projects, camera: Camera(zoom: 1.28, focus: CGPoint(x: 1210, y: 389)), size: viewport)
        }
        var terminal = projects
        terminal.card = "dev-card-terminal"; terminal.dock = "dev-dock-terminal"
        try poster("11-terminal") {
            DesktopViewport(state: terminal, camera: Camera(zoom: 1.15, focus: CGPoint(x: 1250, y: 436)), size: viewport)
        }
    }

    private static var repositoryQueries: (any PickyRepositoryQuerying)?

    /// Scene 3 shows the follow-up that scene 2's review window produced.
    private static func renderLayers() async throws {
        let commands = IntermediateStage.commands()
        // Warm the shared git cache so the card's first frame already has the branch and chip.
        let status = await PickyGitRepositoryStatus.load(cwd: DevContentFixtures.repo, maximumAge: 0)
        precondition(status != nil, "sample repository did not load: \(DevContentFixtures.repo)")

        // The finished coding Pickle beside project groups.
        let done = DevContentFixtures.retryDone
        try await MountedNativeRenderer.render("dev-card-done", size: IntermediateStage.cardSize) {
            PickyConversationCardView(viewModel: commands, sessionStore: DevContentFixtures.store(done),
                                      maxHeight: IntermediateStage.cardSize.height, width: IntermediateStage.cardSize.width,
                                      fixedHeight: IntermediateStage.cardSize.height)
        }
        _ = try StageLayers.render("dev-dock-projects", pad: 24) {
            IntermediateStage.dockRail(sessions: ([done] + DevContentFixtures.others()).map(DevContentFixtures.dockSession),
                                       layout: DevContentFixtures.dockLayout(paymentsCollapsed: false),
                                       openedSessionID: "payment-retry", unread: ["refund-webhook"], expanded: true)
        }

        // The review window over the sample repository, with one line comment.
        let review = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "payment-retry", title: DevContentFixtures.retryTitle,
                                               cwd: DevContentFixtures.repo, isRunning: { false }, send: { _ in }),
            loader: PickyReviewHostLoader(queries: repositoryQueries!),
            layoutPreference: PickyReviewLayoutPreference(load: { .unified }, save: { _ in }))
        await review.open(.changes(.uncommitted)).value
        precondition(review.diffFiles.count == 2, "expected 2 changed files, got \(review.diffFiles.map(\.path))")
        // The reviewer has read the new test file; marking it viewed folds it, as in the app.
        review.toggleViewed(path: "src/payments/retry.test.ts")
        let anchor = PickyReviewLineAnchor(path: "src/payments/retry.ts", side: .new, startLine: 3, endLine: 3)
        precondition(review.beginDraft(anchor: anchor, excerpt: "const MAX_ATTEMPTS = 5;", origin: .changes), "draft did not open")
        review.submitDraft(text: tr("재시도는 3번까지만 해 주세요.", "Cap it at three attempts, please."))
        precondition(review.pendingCommentCount == 1, "comment was not added")
        let reviewSize = CGSize(width: 1120, height: 640)
        try await MountedNativeRenderer.render("dev-review", size: reviewSize) {
            IntermediateWindow(title: L10n.t("hud.review.window.title", DevContentFixtures.retryTitle), size: reviewSize) {
                PickyReviewWindowView(store: review)
            }
        }
        guard let reviewMessage = PickyReviewPromptBuilder.message(
            scopeDescription: review.scopeDescription(review.scope), scope: review.scope,
            comments: review.comments, overallComment: "") else { preconditionFailure("no review message") }

        // The reviewed Pickle with its bottom terminal open (Cmd+E).
        let reviewed = DevContentFixtures.retryReviewed(reviewMessage: reviewMessage)
        let reviewedStore = DevContentFixtures.store(reviewed)
        let host = DevSceneTerminalHost()
        let shell = PickyShellTerminalSession(
            sessionID: reviewed.id, title: reviewed.title, cwd: DevContentFixtures.repo,
            fontScalePersister: PickyTerminalFontScalePersister(load: { PickyFontScales.defaults.terminal }, save: { _ in }),
            processHost: host)
        let projection = PickyRegistrySessionProjectionStorage()
        let terminalCommands = PickySessionListViewModel(
            client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: IntermediateSelectionStore(), archiveStore: DevSceneArchiveStore(),
            manualOrderStore: DevSceneManualOrderStore(), composerDraftStore: IntermediateDraftStore(),
            composerAttachmentDraftStore: IntermediateAttachmentStore(),
            shellTerminalSessionFactory: { _ in shell },
            sessionProjectionStorage: projection)
        // The panel asks the view model for this Pickle's terminal, so the Pickle must be listed.
        projection.upsertSession(DevContentFixtures.card(reviewed), archived: false)
        for _ in 0..<100 where terminalCommands.card(sessionID: reviewed.id) == nil {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        precondition(terminalCommands.card(sessionID: reviewed.id) != nil, "the Pickle is not listed in the view model")
        let width = IntermediateStage.cardSize.width
        let panelHeight: CGFloat = 216
        // The HUD card is resizable; this one is taller so the review follow-up and the reply
        // fit without the list's window-driven bottom pin, which an offscreen host lacks.
        let stackSize = CGSize(width: width, height: 780)
        let cardHeight = PickyHUDUtilityPanelPolicy.conversationCardMaxHeight(
            availableCardHeight: stackSize.height, utilityPanelHeight: panelHeight)
        try await MountedNativeRenderer.render("dev-card-terminal", size: stackSize, afterLayout: { _ in
            shell.terminalView.feed(text: DevContentFixtures.terminalTranscript)
            shell.terminalView.needsDisplay = true
        }, directCapture: { shell.terminalView }) {
            VStack(alignment: .leading, spacing: 0) {
                PickyConversationCardView(viewModel: terminalCommands, sessionStore: reviewedStore,
                                          maxHeight: cardHeight, width: width, fixedHeight: cardHeight,
                                          isUtilityPanelOpen: true)
                PickyHUDUtilityPanelResizeGrip(onDragChanged: { _ in }, onDragEnded: {}).frame(width: width)
                PickySessionUtilityPanelView(sessionStore: reviewedStore, commands: terminalCommands, height: panelHeight)
                    .frame(width: width)
            }
        }
        precondition(host.startedExecutable != nil, "the terminal panel did not attach its process host")
        _ = try StageLayers.render("dev-dock-terminal", pad: 24) {
            IntermediateStage.dockRail(sessions: ([reviewed] + DevContentFixtures.others()).map(DevContentFixtures.dockSession),
                                       layout: DevContentFixtures.dockLayout(paymentsCollapsed: true),
                                       openedSessionID: "payment-retry", unread: [], expanded: true)
        }
        for (name, title) in [("dev-card-done", "Card: finished coding Pickle"), ("dev-dock-projects", "Dock: project groups"),
                              ("dev-review", "Review window with a line comment"), ("dev-card-terminal", "Card with the bottom terminal"),
                              ("dev-dock-terminal", "Dock: terminal scene")] {
            ContentRenderer.layerScene(name, title)
        }
    }
}
