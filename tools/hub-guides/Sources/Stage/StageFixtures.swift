// Copied from the README promo renderer (`build/promo`, not tracked) so Hub
// guides can be re-rendered from the repository. Every Picky surface is a
// production component; only data and the desktop around it are staged.
import AppKit
import SwiftUI
@testable import Picky

/// `GUIDE_LANG=en` renders the English set.
enum StageLang {
    static let isEnglish = ProcessInfo.processInfo.environment["GUIDE_LANG"] == "en"
    static var locale: Locale { Locale(identifier: isEnglish ? "en_US" : "ko_KR") }
}
func tr(_ ko: String, _ en: String) -> String { StageLang.isEnglish ? en : ko }

// Mock data for the staged desktop. Every Picky surface below is a production component;
// only the data is fixed. Times are relative to `StageClock.now` so relative
// labels ("방금", "42초") stay stable between frames.
enum StageClock {
    static let now = Date()
    static func ago(_ seconds: TimeInterval) -> Date { now.addingTimeInterval(-seconds) }
}

@MainActor
enum StageFixtures {
    // MARK: Pickle sessions

    struct PickleSpec {
        let id: String
        let title: String
        let status: PickySessionStatus
        let summary: String
    }

    static let pickles: [PickleSpec] = [
        .init(id: "login", title: tr("로그인 테스트 수정", "Fix login tests"), status: .running, summary: tr("로그인 테스트 다시 실행 중", "Rerunning login tests")),
        .init(id: "webhook", title: tr("웹훅 재시도 조사", "Webhook retries"), status: .running, summary: tr("로그 분석 중", "Reading logs")),
        .init(id: "copy", title: tr("랜딩 카피 리뷰", "Copy review"), status: .waiting_for_input, summary: tr("톤 선택을 기다려요", "Waiting for a tone pick")),
        .init(id: "report", title: tr("주간 지표 리포트", "Weekly report"), status: .completed, summary: tr("리포트를 만들었어요", "Report is ready")),
        .init(id: "qa", title: tr("디자인 QA", "Design QA"), status: .completed, summary: tr("12개 화면 확인", "Checked 12 screens")),
        .init(id: "deps", title: tr("의존성 업데이트", "Update deps"), status: .failed, summary: tr("빌드 실패: 타입 오류 2건", "Build failed: 2 type errors")),
    ]

    static func dockSession(_ spec: PickleSpec, status: PickySessionStatus? = nil) -> PickyHUDDockSession {
        PickyHUDDockSession(session: PickySessionCard.fromAgentSession(PickyAgentSession(
            id: spec.id, title: spec.title, status: status ?? spec.status, cwd: "/Users/you/shop",
            createdAt: StageClock.ago(3600), updatedAt: StageClock.ago(30), lastSummary: spec.summary,
            logs: [], tools: [], artifacts: [], changedFiles: [])))
    }

    // MARK: Messages

    static func message(_ id: String, _ kind: PickySessionMessageKind, ago: TimeInterval, _ text: String?,
                        activity: PickyActivitySummary? = nil) -> PickySessionMessage {
        PickySessionMessage(id: id, kind: kind, createdAt: StageClock.ago(ago), originatedBy: nil, text: text,
                            question: nil, cancelledAt: nil, activitySnapshot: activity, errorContext: nil, errorMessage: nil)
    }

    /// The login-test Pickle conversation, revealed message by message in the video.
    static let loginMessages: [PickySessionMessage] = [
        message("u1", .userText, ago: 260, tr("로그인 페이지 테스트가 깨져. 원인 찾아서 고쳐줘", "The login page tests are failing. Find the cause and fix it")),
        message("act1", .agentActivity, ago: 200, nil, activity: PickyActivitySummary(bash: 3, read: 6)),
        message("a1", .agentText, ago: 190, tr("원인 찾았어요. 세션 쿠키 이름이 `sid`에서 `shop_sid`로 바뀌었는데, 테스트 픽스처가 아직 옛 이름을 쓰고 있었어요.", "Found it. The session cookie was renamed from `sid` to `shop_sid`, but the test fixtures still use the old name.")),
        message("act2", .agentActivity, ago: 120, nil, activity: PickyActivitySummary(edit: 2, bash: 1, read: 1)),
        message("a2", .agentText, ago: 110, tr("픽스처 2곳을 고쳤어요.\n\n- `tests/fixtures/session.ts`\n- `tests/e2e/login.spec.ts`\n\n로그인 테스트를 다시 돌리고 있어요.", "I fixed the fixtures in 2 places.\n\n- `tests/fixtures/session.ts`\n- `tests/e2e/login.spec.ts`\n\nRerunning the login tests now.")),
        message("u2", .userText, ago: 60, tr("끝나면 CI도 확인해줘", "Check CI too when you're done")),
    ]

    /// Completed view: the request, the whole turn's activity, and the final answer.
    static let loginDoneMessages: [PickySessionMessage] = [
        loginMessages[0],
        message("actAll", .agentActivity, ago: 30, nil, activity: PickyActivitySummary(edit: 2, bash: 6, read: 8)),
        message("a3", .agentText, ago: 20, tr("다 고쳤어요. 로그인 테스트 18개가 모두 통과했고, CI도 초록불이에요.\n\n- 원인: 세션 쿠키 이름 변경 (`sid` → `shop_sid`)\n- 수정: 테스트 픽스처 2곳\n\nPR 설명 초안은 리포트에 정리해 뒀어요.", "All fixed. All 18 login tests pass and CI is green.\n\n- Cause: session cookie renamed (`sid` → `shop_sid`)\n- Fix: 2 test fixtures\n\nI left a PR description draft in the report.")),
        message("u3", .userText, ago: 10, tr("고마워. PR 올려줘", "Thanks. Open the PR")),
    ]

    static func loginSession(messageCount: Int, running: Bool, done: Bool = false) -> PickySessionStore {
        let all = done ? loginDoneMessages : loginMessages
        let messages = Array(all.prefix(messageCount))
        let tool = PickyToolActivity(
            toolCallId: "call-bash", name: "bash", status: "running",
            argsPreview: StageLang.isEnglish ? #"{"command":"pnpm vitest run login","title":"Run login tests"}"# : #"{"command":"pnpm vitest run login","title":"로그인 테스트 실행"}"#,
            startedAt: StageClock.ago(42))
        var session = PickyAgentSession(
            id: "login", title: tr("로그인 테스트 수정", "Fix login tests"), status: done ? .completed : (running ? .running : .waiting_for_input),
            cwd: "/Users/you/shop", createdAt: StageClock.ago(300), updatedAt: StageClock.ago(5),
            lastSummary: done ? tr("테스트 18개 통과", "18 tests passing") : tr("로그인 테스트 다시 실행 중", "Rerunning login tests"),
            logs: [], tools: running ? [tool] : [],
            artifacts: done ? [PickyArtifact(id: "pr", kind: "report", title: tr("PR 설명 초안", "PR description draft"), path: "/tmp/pr.md", url: nil, updatedAt: StageClock.ago(20))] : [],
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
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        return store
    }

    // MARK: Main agent activity

    static func mainTool(_ id: String, _ name: String, _ args: String, status: String = "running") -> PickyMainActivity {
        PickyMainActivity(kind: .tool, toolCallId: id, toolName: name, status: status, argsPreview: args)
    }
}

// MARK: - Landing page fixture (stands in for a third-party site in the browser)

struct StageLandingPage: View {
    struct Block: Identifiable {
        let id: String
        let rect: CGRect
        let source: String
        let translation: String
        let size: CGFloat
        let weight: Font.Weight
        let color: Color
    }
    static let size = CGSize(width: 1000, height: 600)
    static let navy = Color(red: 0.07, green: 0.11, blue: 0.22)
    static let ink = Color(red: 0.13, green: 0.15, blue: 0.19)
    static let blue = Color(red: 0.15, green: 0.39, blue: 0.92)
    static let card = Color(red: 0.95, green: 0.96, blue: 0.98)

    static let blocks: [Block] = [
        Block(id: "nav", rect: CGRect(x: 690, y: 22, width: 270, height: 18),
              source: tr("Pricing      Docs      Sign in", "요금제      문서      로그인"), translation: tr("요금    문서    로그인", "Pricing      Docs      Sign in"),
              size: 14, weight: .medium, color: .white),
        Block(id: "title", rect: CGRect(x: 64, y: 128, width: 600, height: 44),
              source: tr("Ship faster with fewer meetings", "회의는 줄이고, 출시는 더 빠르게"), translation: tr("회의는 줄이고, 출시는 더 빠르게", "Fewer meetings, faster releases"),
              size: 38, weight: .bold, color: ink),
        Block(id: "body", rect: CGRect(x: 64, y: 190, width: 520, height: 46),
              source: tr("Async standups, decision logs and review queues keep your team moving without another call.", "비동기 스탠드업, 결정 기록, 리뷰 대기열로 통화 없이도 팀이 계속 앞으로 나아갑니다."),
              translation: tr("비동기 스탠드업, 결정 기록, 리뷰 대기열로 회의 없이도 팀이 계속 움직여요.", "Async standups, decision logs, and review queues keep the team moving without another call."),
              size: 16, weight: .regular, color: ink.opacity(0.72)),
        Block(id: "cta", rect: CGRect(x: 84, y: 272, width: 140, height: 20),
              source: tr("Start free trial", "무료로 시작하기"), translation: tr("무료 체험 시작", "Start free trial"),
              size: 16, weight: .semibold, color: .white),
        Block(id: "billing", rect: CGRect(x: 92, y: 452, width: 380, height: 20),
              source: tr("Billing: annual, prorated on upgrade", "결제: 연간, 업그레이드 시 일할 계산"),
              translation: tr("결제 주기: 연간. 상위 요금제로 바꾸면 남은 기간만큼 일할 계산해 차액만 청구해요.", "Billing: annual. If you upgrade mid-term, you pay only the prorated difference for the days left."),
              size: 15, weight: .medium, color: ink),
    ]

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.white
            Self.navy.frame(height: 64)
            Text("acme")
                .font(.system(size: 22, weight: .heavy))
                .foregroundStyle(.white)
                .position(x: 96, y: 32)
            RoundedRectangle(cornerRadius: 10).fill(Self.blue)
                .frame(width: 180, height: 48).position(x: 154, y: 282)
            // Hero illustration
            RoundedRectangle(cornerRadius: 18)
                .fill(LinearGradient(colors: [Color(red: 0.86, green: 0.91, blue: 1), Color(red: 0.93, green: 0.88, blue: 1)],
                                     startPoint: .topLeading, endPoint: .bottomTrailing))
                .frame(width: 280, height: 230).position(x: 830, y: 220)
            VStack(spacing: 10) {
                ForEach(0..<4) { i in
                    RoundedRectangle(cornerRadius: 5).fill(Color.white.opacity(0.85))
                        .frame(width: CGFloat([200, 160, 180, 120][i]), height: 14)
                }
            }.position(x: 830, y: 220)
            RoundedRectangle(cornerRadius: 14).fill(Self.card)
                .frame(width: 872, height: 150).position(x: 500, y: 490)
            Text(tr("PLAN DETAILS", "요금제 상세"))
                .font(.system(size: 11, weight: .semibold)).kerning(1.2)
                .foregroundStyle(Self.ink.opacity(0.45))
                .position(x: 136, y: 432)
            ForEach(0..<3) { i in
                RoundedRectangle(cornerRadius: 4).fill(Self.ink.opacity(0.08))
                    .frame(width: CGFloat([340, 300, 220][i]), height: 10)
                    .position(x: 92 + CGFloat([340, 300, 220][i]) / 2, y: 496 + CGFloat(i) * 22)
            }
            ForEach(Self.blocks) { block in
                Text(block.source)
                    .font(.system(size: block.size, weight: block.weight))
                    .foregroundStyle(block.color)
                    .lineLimit(2)
                    .minimumScaleFactor(0.5)
                    .frame(width: block.rect.width, height: block.rect.height, alignment: .leading)
                    .position(x: block.rect.midX, y: block.rect.midY)
            }
        }
        .frame(width: Self.size.width, height: Self.size.height)
        .environment(\.colorScheme, .light)
    }

    /// Production overlay annotations for the translated blocks (AppKit bottom-left rects).
    static func annotations(count: Int? = nil) -> [PickyAgentAnnotation] {
        let frame = CGRect(origin: .zero, size: size)
        let list = blocks.map { block in
            PickyAgentAnnotation(id: block.id, shape: .rect, displayFrame: frame,
                rect: CGRect(x: block.rect.minX, y: size.height - block.rect.maxY,
                             width: block.rect.width, height: block.rect.height).insetBy(dx: -8, dy: -6),
                label: nil, text: block.translation)
        }
        return Array(list.prefix(count ?? list.count))
    }
}

// MARK: - Cursor mascot (BlueCursorView keeps its mascot view private; this mirrors it
// with the same assets, colors and glow layer from the production style defaults)

enum StageCursorState { case idle, listening, processing, responding }

struct StageCursorMascot: View {
    let state: StageCursorState
    var body: some View {
        let tint: Color = switch state {
        case .idle, .responding: Color(hex: "#3380FF")
        case .listening: Color(hex: "#F0B440")
        case .processing: Color(hex: "#FFB224")
        }
        let asset = switch state {
        case .idle: "PickyCursorNormal"
        case .listening, .responding: "PickyCursorHappy"
        case .processing: "PickyCursorWink"
        }
        ZStack {
            MascotGlowLayer(assetName: asset, tint: tint, glowOpacity: 0.3, glowSize: 14, glowBlur: 0.3)
                .scaleEffect(1.18)
            Image(asset).resizable().renderingMode(.template).foregroundStyle(tint).scaledToFit()
                .frame(width: 25, height: 25)
            Image(asset).resizable().renderingMode(.template).foregroundStyle(Color.white.opacity(0.12)).scaledToFit()
                .frame(width: 25, height: 25).offset(x: -0.4, y: -0.4)
        }
        .frame(width: 39, height: 39)
    }
}

/// Mirrors BlueCursorView's private VoicePromptCursorBubbleView.
struct StageVoicePromptBubble: View {
    let text: String
    var body: some View {
        let width = PickyBubbleLayout.textWidth(for: text, font: .systemFont(ofSize: 11, weight: .medium), maxWidth: 282)
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(Color.black.opacity(0.9))
            .frame(width: width, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .lineLimit(4)
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(DS.Colors.warning)
                .shadow(color: Color.black.opacity(0.22), radius: 10, x: 0, y: 3)
                .shadow(color: DS.Colors.warning.opacity(0.5), radius: 8, x: 0, y: 0))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Color.black.opacity(0.22), lineWidth: 0.8))
    }
}

/// Mirrors BlueCursorView's private CursorWaitingIndicatorView at a fixed phase.
struct StageWaitingDots: View {
    var phase: Double = 0
    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3, id: \.self) { index in
                let p = (phase - Double(index) * 0.13) / 0.58
                let lift = (1 - cos(p * .pi)) / 2
                Circle().fill(DS.Colors.overlayCursorBlue.opacity(0.42 + 0.53 * lift))
                    .frame(width: 4, height: 4).scaleEffect(0.72 + 0.28 * lift).offset(y: 1 - 2 * lift)
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 5.5)
        .background(Capsule(style: .continuous).fill(DS.Colors.surface1.opacity(0.88))
            .shadow(color: Color.black.opacity(0.16), radius: 8, x: 0, y: 3)
            .shadow(color: DS.Colors.overlayCursorBlue.opacity(0.18), radius: 6, x: 0, y: 0))
        .overlay(Capsule(style: .continuous).stroke(DS.Colors.overlayCursorBlue.opacity(0.26), lineWidth: 0.8))
        .fixedSize()
    }
}

// MARK: - Archive stub for the dock

final class StageEmptyArchive: PickySessionArchiveMembership, PickySessionArchiveCommands {
    var archivedSessionIDs: [String] { [] }
    func existingSessionStore(sessionID: String) -> PickySessionStore? { nil }
    func unarchive(sessionID: String) {}
    func deleteArchivedSession(sessionID: String) {}
    func deleteArchivedSession(sessionID: String, onFailure: @escaping @MainActor (Error) -> Void) {}
    func deleteAllArchivedSessions() {}
    func deleteAllArchivedSessions(onFailure: @escaping @MainActor (Error) -> Void) {}
    func stopArchivedAsyncWork(sessionID: String) async throws {}
}

@MainActor
func stageDockRail(sessions: [PickyHUDDockSession], layout: PickyDockLayout, openedSessionID: String?,
                   unread: Set<String> = [], expanded: Bool = true,
                   metrics: PickyHUDDockMetrics = .medium) -> some View {
    let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: sessions.map(\.id))
    let archive = StageEmptyArchive()
    let expansion = PickyHUDDockExpansionController()
    if expanded { expansion.update(pointerInside: false, heldOpen: true) }
    return PickyHUDDockRailView(
        sessions: sessions, baseProjection: projection, layout: layout,
        activeSessionID: openedSessionID, openedSessionID: openedSessionID,
        screenContextTargetSessionID: nil, screenContextTargetSticky: false,
        dockSide: .right, isCommandShortcutHintVisible: false, pendingDoneFlashSessionIDs: [],
        unreadSessionIDs: unread, metrics: metrics, availableRailLength: 900,
        onOpenSession: { _ in }, onToggleScreenContextTarget: { _ in }, onToggleStickyScreenContextTarget: { _ in },
        onCompactSession: { _ in }, onArchiveSession: { _ in }, onStopSession: { _ in }, onCreatePickle: { _ in },
        pinnedPickleCwds: [], recentPickleCwds: [], onCreatePickleInRecentFolder: { _, _, _ in },
        onRemoveRecentPickleFolder: { _ in }, onPinPickleFolder: { _ in }, onUnpinPickleFolder: { _ in },
        onReorderPinnedPickleFolders: { _ in }, onCreateDockGroup: { _, _, _ in "stage-group" },
        onRenameDockGroup: { _, _ in }, onSetDockGroupColor: { _, _ in }, onSetDockGroupCollapsed: { _, _ in },
        onRemoveDockGroup: { _, _ in }, onMoveSessionInDock: { _, _ in }, onMoveDockGroup: { _, _ in },
        onDockHoverChanged: { _ in }, onAddSlotExpandedChanged: { _ in }, onDoneFlashConsumed: { _ in },
        onDockHandleDragChanged: { _ in }, onDockHandleDragEnded: {}, onDockHandleDoubleClick: {},
        archiveAccess: PickyHUDArchivedSessionAccess(membership: archive, commands: archive),
        expansion: expansion
    )
    .environment(\.pickyAppFontScale, 1)
}
