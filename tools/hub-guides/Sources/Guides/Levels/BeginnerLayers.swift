// Layers and fixtures only the beginner guides use. Every Picky surface is a
// production view with mock data; only the macOS notification banner and the
// popover surface behind the composer settings menu are staged.
import AppKit
import SwiftUI
@testable import Picky

/// In-memory composer drafts so a card renders with text already typed.
final class BeginnerDraftStore: PickyComposerDraftStoring {
    var drafts: [String: String] = [:]
    func draft(for sessionID: String) -> String? { drafts[sessionID] }
    func setDraft(_ draft: String?, for sessionID: String) { drafts[sessionID] = draft }
    func prune(knownSessionIDs: Set<String>) {}
}

@MainActor
enum BeginnerFixtures {
    typealias F = StageFixtures

    // MARK: Sessions

    struct SessionSpec {
        var id: String
        var title: String
        var status: PickySessionStatus
        var summary: String
        var messages: [PickySessionMessage]
        var queuedSteers: [PickyQueueItem] = []
        var queuedFollowUps: [PickyQueueItem] = []
        var pendingRequest: PickyExtensionUiRequest? = nil
        var notifyMain: Bool? = nil
        var notifyMacOS: Bool? = nil
        var runningTool = false
    }

    static func store(_ spec: SessionSpec) -> PickySessionStore {
        let running = spec.status == .running
        let tool = PickyToolActivity(
            toolCallId: "call-bash", name: "bash", status: "running",
            argsPreview: StageLang.isEnglish ? #"{"command":"pnpm vitest run login","title":"Run login tests"}"# : #"{"command":"pnpm vitest run login","title":"로그인 테스트 실행"}"#,
            startedAt: StageClock.ago(42))
        let session = PickyAgentSession(
            id: spec.id, title: spec.title, status: spec.status, cwd: "/Users/you/shop",
            createdAt: StageClock.ago(300), updatedAt: StageClock.ago(5), lastSummary: spec.summary,
            logs: [], tools: spec.runningTool ? [tool] : [],
            artifacts: [],
            changedFiles: [
                PickyChangedFile(path: "tests/fixtures/session.ts", status: "modified", summary: nil),
                PickyChangedFile(path: "tests/e2e/login.spec.ts", status: "modified", summary: nil),
            ],
            messages: spec.messages,
            messageJournalAvailable: true,
            queuedSteers: spec.queuedSteers,
            queuedFollowUps: spec.queuedFollowUps,
            activitySummary: PickyActivitySummary(edit: 2, bash: 4, read: 7),
            contextUsage: PickyContextUsage(tokens: 41_200, contextWindow: 200_000, percent: 20.6),
            currentAssistantRun: PickyAssistantRunMetadata(model: "claude-opus-5-6", thinkingLevel: .medium),
            pendingExtensionUiRequest: spec.pendingRequest,
            notifyMainOnCompletion: spec.notifyMain,
            notifyMacOSOnCompletion: spec.notifyMacOS)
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

    static func queueItem(_ text: String, id: String, ago: TimeInterval = 3) -> PickyQueueItem {
        PickyQueueItem(text: text, enqueuedAt: StageClock.ago(ago), id: id)
    }

    /// Renders one conversation card. `draft` is the composer text; `option`
    /// is the HUD's Option-held state (the send button switches to follow-up).
    static func renderCard(_ name: String, _ store: PickySessionStore, draft: String = "", option: Bool = false) throws {
        let drafts = BeginnerDraftStore()
        if !draft.isEmpty { drafts.drafts[store.sessionID] = draft }
        let commands = PickySessionListViewModel(client: FakePickyAgentClient(), composerDraftStore: drafts)
        let width = StageLayerSet.cardWidth, height = StageLayerSet.cardHeight
        try StageLayers.render(name, size: CGSize(width: width, height: height)) {
            PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: height,
                                      width: width, fixedHeight: height, isOptionModifierPressed: option)
        }
    }

    /// Prefix layers for typed text: index 0 is the empty composer, the last is the full text.
    static func typedStride(_ text: String) -> Int { max(1, Int((Double(text.count) / 8).rounded(.up))) }
    static func typedCount(_ text: String) -> Int { Int((Double(text.count) / Double(typedStride(text))).rounded(.up)) }
    static func typedPrefix(_ text: String, _ index: Int) -> String {
        String(text.prefix(min(text.count, index * typedStride(text))))
    }
    static func typedLayer(_ base: String, _ text: String, _ progress: Double) -> String {
        guard progress > 0 else { return "\(base)-0" }
        let index = Int(ceil(clamp01(progress) * Double(text.count) / Double(typedStride(text))))
        return "\(base)-\(min(typedCount(text), index))"
    }

    // MARK: Dock

    /// `stageDockRail` with the Command-hint and done-flash switches the shared helper hardcodes off.
    static func dockRail(sessions: [PickyHUDDockSession], layout: PickyDockLayout, openedSessionID: String?,
                         unread: Set<String> = [], commandHint: Bool = false,
                         metrics: PickyHUDDockMetrics = .medium) -> some View {
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: sessions.map(\.id))
        let archive = StageEmptyArchive()
        let expansion = PickyHUDDockExpansionController()
        expansion.update(pointerInside: false, heldOpen: true)
        return PickyHUDDockRailView(
            sessions: sessions, baseProjection: projection, layout: layout,
            activeSessionID: openedSessionID, openedSessionID: openedSessionID,
            screenContextTargetSessionID: nil, screenContextTargetSticky: false,
            dockSide: .right, isCommandShortcutHintVisible: commandHint, pendingDoneFlashSessionIDs: [],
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

    static func group(_ name: String, _ members: [String]) -> PickyDockGroup {
        PickyDockGroup(id: "launch", name: name, color: .blue, memberSessionIDs: members, isCollapsed: false)
    }

    static func dockSessions(skipping: Set<String> = [], statuses: [String: PickySessionStatus] = [:]) -> [PickyHUDDockSession] {
        F.pickles.filter { !skipping.contains($0.id) }.map { F.dockSession($0, status: statuses[$0.id]) }
    }

    static var groupName: String { tr("출시 준비", "Launch prep") }

    @MainActor
    static func renderDock(_ name: String, layout: PickyDockLayout, opened: String? = nil, unread: Set<String> = [],
                           commandHint: Bool = false, skipping: Set<String> = [],
                           statuses: [String: PickySessionStatus] = [:]) throws {
        try StageLayers.render(name, pad: 24) {
            dockRail(sessions: dockSessions(skipping: skipping, statuses: statuses), layout: layout,
                     openedSessionID: opened, unread: unread, commandHint: commandHint)
        }
    }
}

// MARK: - Staged chrome (not Picky UI)

/// A copy of `PickyScheduledMessagesPanelView`'s private `rowToolbar`: the Send now, Edit, and Delete buttons a queued
/// message shows while the pointer is on its row. Same symbols, font, colors, and chrome; a hover cannot be given to a view
/// rendered offscreen, so this is drawn over the production panel's row.
struct ScheduledRowToolbarCopy: View {
    var body: some View {
        HStack(spacing: DS.Spacing.space3) {
            Image(systemName: "paperplane")
            Image(systemName: "pencil")
            Image(systemName: "trash")
        }
        .font(PickyHUDTypography.bodyCompact)
        .foregroundColor(DS.Colors.textSecondary)
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, 3)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 0.5))
    }
}

/// A macOS notification banner. Picky hands the banner to the system, so there
/// is no Picky view to render; this matches the stock look at a fixed size.
struct BeginnerNotificationBanner: View {
    let title: String
    let body_: String

    static let size = CGSize(width: 360, height: 76)

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image("PickyStatusBarIcon").resizable().renderingMode(.template).scaledToFit()
                .foregroundStyle(Color.white).padding(7)
                .frame(width: 38, height: 38)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(StagePalette.navy2))
            VStack(alignment: .leading, spacing: 1) {
                HStack {
                    Text(title).font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Text(tr("지금", "now")).font(.system(size: 11)).foregroundStyle(Color.white.opacity(0.55))
                }
                Text("Picky").font(.system(size: 12, weight: .medium)).foregroundStyle(Color.white.opacity(0.7))
                Text(body_).font(.system(size: 12)).foregroundStyle(Color.white.opacity(0.85)).lineLimit(1)
            }
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color(red: 0.16, green: 0.17, blue: 0.20).opacity(0.96)))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.white.opacity(0.12), lineWidth: 0.8))
        .shadow(color: .black.opacity(0.35), radius: 14, x: 0, y: 6)
        .padding(20)
    }
}

/// Surface a native popover would draw behind detached popover content.
struct BeginnerPopoverSurface<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        content
            .background(DS.Colors.surface1)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
            .shadow(color: .black.opacity(0.35), radius: 16, x: 0, y: 8)
            .padding(20)
    }
}

// MARK: - Keycaps placed away from the card

/// The shared keycap pill sits at the top center of the frame, which covers
/// the conversation card header in these guides. The same view is rendered to
/// layers here so a clip can place it at the lower left instead.
@MainActor
enum BeginnerKeys {
    struct Cap {
        let id: String
        let keys: [(String, String)]
        let status: String?
    }

    static var caps: [Cap] {
        [
            Cap(id: "ret", keys: [("↩", "return")], status: nil),
            Cap(id: "optret", keys: [("⌥", "option"), ("↩", "return")], status: nil),
            Cap(id: "cmd", keys: [("⌘", "command")], status: tr("1초 누르는 중", "Holding 1 s")),
            Cap(id: "cmd2", keys: [("⌘", "command"), ("2", tr("숫자", "number"))], status: nil),
            Cap(id: "focus", keys: [("⌘", tr("왼쪽", "left")), ("⌘", tr("오른쪽", "right"))], status: nil),
        ]
    }

    static func renderAll() throws {
        for cap in caps {
            for pressed in [false, true] {
                let spec = GuideKeycaps.Spec(keys: cap.keys, pressed: pressed, status: pressed ? cap.status : nil, opacity: 1)
                try StageLayers.render("bg-key-\(cap.id)-\(pressed ? "on" : "off")", pad: 24) { GuideKeycaps(spec: spec) }
            }
        }
    }

    /// Frame-point origin of every keycap layer (lower left, over the staged browser).
    static let origin = CGPoint(x: 16, y: 470)

    static func overlay(_ id: String, _ t: Double, show: Double, press: Double, release: Double, hide: Double) -> [StageOverlay] {
        guard t >= show && t < hide else { return [] }
        let pressed = t >= press && t < release
        return [StageOverlay(name: "bg-key-\(id)-\(pressed ? "on" : "off")", origin: origin, opacity: window(t, show, hide, fade: 0.2))]
    }
}
