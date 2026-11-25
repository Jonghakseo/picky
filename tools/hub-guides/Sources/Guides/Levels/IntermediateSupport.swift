// Shared helpers for the intermediate guides: in-memory stores so a card can
// render armed targets, drafts, and attachments without touching UserDefaults,
// a session builder, and a Dock rail that can show the armed Pickle.
import AppKit
import SwiftUI
@testable import Picky

// MARK: - In-memory stores

final class IntermediateSelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky = false
    private(set) var screenContextTargetRevision: UInt64 = 0

    init(armed: String? = nil, sticky: Bool = false) {
        screenContextTargetSessionID = armed
        screenContextTargetSticky = armed == nil ? false : sticky
    }

    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = sessionID == nil ? false : sticky
        screenContextTargetRevision &+= 1
    }
}

private final class IntermediateArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

private final class IntermediateManualOrderStore: PickySessionManualOrderStoring {
    var manualOrder: [String] = []
    var isLegacyManualOrderReplayPending = false
}

final class IntermediateDraftStore: PickyComposerDraftStoring {
    private var values: [String: String]
    init(_ values: [String: String] = [:]) { self.values = values }
    func draft(for sessionID: String) -> String? { values[sessionID] }
    func setDraft(_ draft: String?, for sessionID: String) { values[sessionID] = draft }
    func prune(knownSessionIDs: Set<String>) {}
}

final class IntermediateAttachmentStore: PickyComposerAttachmentDraftStoring {
    private var values: [String: [String]]
    init(_ values: [String: [String]] = [:]) { self.values = values }
    func attachmentPaths(for sessionID: String) -> [String] { values[sessionID] ?? [] }
    func setAttachmentPaths(_ paths: [String], for sessionID: String) { values[sessionID] = paths }
    func prune(knownSessionIDs: Set<String>) {}
}

// MARK: - Stage helpers

@MainActor
enum IntermediateStage {
    static let cardSize = CGSize(width: StageLayerSet.cardWidth, height: StageLayerSet.cardHeight)

    /// A session list view model that renders with the given armed target,
    /// draft text, and attachment paths. The fake client records any command,
    /// so a guide that sends something fails the precondition below.
    static func commands(armed: String? = nil, sticky: Bool = false,
                         drafts: [String: String] = [:], attachments: [String: [String]] = [:]) -> PickySessionListViewModel {
        PickySessionListViewModel(
            client: FakePickyAgentClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: IntermediateSelectionStore(armed: armed, sticky: sticky),
            archiveStore: IntermediateArchiveStore(),
            manualOrderStore: IntermediateManualOrderStore(),
            composerDraftStore: IntermediateDraftStore(drafts),
            composerAttachmentDraftStore: IntermediateAttachmentStore(attachments)
        )
    }

    /// The login-test Pickle used by the Dock and card scenes.
    static func session(id: String = "login", title: String? = nil, status: PickySessionStatus, messages: [PickySessionMessage],
                        cwd: String = "/Users/you/shop", summary: String = "", artifacts: [PickyArtifact] = [],
                        pending: PickyExtensionUiRequest? = nil, running: Bool = false) -> PickySessionStore {
        var session = PickyAgentSession(
            id: id, title: title ?? tr("로그인 테스트 수정", "Fix login tests"), status: status,
            cwd: cwd, createdAt: StageClock.ago(300), updatedAt: StageClock.ago(5),
            lastSummary: summary, logs: [], tools: [], artifacts: artifacts,
            changedFiles: [],
            messages: messages,
            activitySummary: PickyActivitySummary(edit: 2, bash: 4, read: 7),
            contextUsage: PickyContextUsage(tokens: 41_200, contextWindow: 200_000, percent: 20.6),
            currentAssistantRun: PickyAssistantRunMetadata(model: "claude-opus-5-5", thinkingLevel: .medium))
        session.pendingExtensionUiRequest = pending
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

    @discardableResult
    static func renderCard(_ name: String, commands: PickySessionListViewModel, store: PickySessionStore,
                           commandHint: Bool = false) throws -> NSImage {
        try StageLayers.render(name, size: cardSize) {
            PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: cardSize.height,
                                      width: cardSize.width, fixedHeight: cardSize.height,
                                      isCommandShortcutHintVisible: commandHint)
        }
    }

    static func message(_ id: String, _ kind: PickySessionMessageKind, ago: TimeInterval, _ text: String?,
                        activity: PickyActivitySummary? = nil, images: Int? = nil,
                        screenContext: PickyScreenContextAttachment? = nil,
                        question: PickyExtensionUiRequest? = nil) -> PickySessionMessage {
        var message = PickySessionMessage(id: id, kind: kind, createdAt: StageClock.ago(ago), originatedBy: nil, text: text,
                                          question: question, cancelledAt: nil, activitySnapshot: activity,
                                          errorContext: nil, errorMessage: nil)
        message.attachedImagesCount = images
        message.screenContext = screenContext
        return message
    }

    /// Dock rail like `stageDockRail`, plus the armed target (cursor glyph and
    /// outline) and its pin. `login` opens by default.
    static func dockRail(sessions: [PickyHUDDockSession], layout: PickyDockLayout, openedSessionID: String?,
                         armed: String? = nil, sticky: Bool = false, unread: Set<String> = [],
                         expanded: Bool = true) -> some View {
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: sessions.map(\.id))
        let archive = StageEmptyArchive()
        let expansion = PickyHUDDockExpansionController()
        if expanded { expansion.update(pointerInside: false, heldOpen: true) }
        return PickyHUDDockRailView(
            sessions: sessions, baseProjection: projection, layout: layout,
            activeSessionID: openedSessionID, openedSessionID: openedSessionID,
            screenContextTargetSessionID: armed, screenContextTargetSticky: armed != nil && sticky,
            dockSide: .right, isCommandShortcutHintVisible: false, pendingDoneFlashSessionIDs: [],
            unreadSessionIDs: unread, metrics: .medium, availableRailLength: 900,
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

    /// The same Dock layout `StageLayerSet` uses once the login Pickle exists.
    static var dockLayout: PickyDockLayout {
        let group = PickyDockGroup(id: "launch", name: tr("출시 준비", "Launch prep"), color: .blue,
                                   memberSessionIDs: ["copy", "report", "qa"], isCollapsed: false)
        return PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"), .group(group), .session(id: "deps")])
    }

    static func dockSessions(login: PickySessionStatus) -> [PickyHUDDockSession] {
        StageFixtures.pickles.map { StageFixtures.dockSession($0, status: $0.id == "login" ? login : nil) }
    }
}

/// Pointer, finger, and rings that belong to the guide, not to Picky.
struct IntermediateHoldRing: View {
    /// 0...1, the hold progress of the ring drawn around the pointer.
    let progress: Double

    var body: some View {
        ZStack {
            Circle().stroke(Color.white.opacity(0.25), lineWidth: 3)
            Circle().trim(from: 0, to: max(0.001, progress))
                .stroke(StagePalette.brand, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 40, height: 40)
    }
}
