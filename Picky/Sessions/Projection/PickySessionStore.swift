//
//  PickySessionStore.swift
//  Picky
//

import Observation

/// Stable child-store aggregate for a single session.
@MainActor
@Observable
final class PickySessionStore {
    let sessionID: String
    let metaStore = PickySessionMetaStore()
    /// Dock-only scalar projection. Its equality-guarded updates isolate tiles
    /// from high-frequency conversation/tool/log mutations.
    let dockStore = PickySessionDockStore()
    let logStore = PickySessionLogStore()
    let toolStore = PickySessionToolStore()
    let todoStore = PickySessionTodoStore()
    let subagentStore = PickySessionSubagentStore()
    let asyncTaskStore = PickySessionAsyncTaskStore()
    let artifactStore = PickySessionArtifactStore()
    let conversationStore = PickyConversationStore()
    let queueStore = PickySessionQueueStore()
    let activityStore = PickySessionActivityStore()
    let extensionUiStore = PickySessionExtensionUiStore()

    /// SessionCard has a handful of presentation-only values that have no
    /// daemon field owner (for example an optimistic request timestamp). Keep
    /// only those scalar values beside their owning child stores; never retain
    /// a writable SessionCard or session-list array.
    @ObservationIgnored private var presentation = PickySessionCardPresentation.empty

    init(sessionID: String) {
        self.sessionID = sessionID
    }

    /// Highest projection revision applied to this session, or nil while its
    /// metadata has not loaded. Callers that waited on a daemon commit use it
    /// to tell "the app has caught up" from "the app is still behind".
    var projectedRevision: Int? {
        guard case .loaded(let metadata) = metaStore.metadataState else { return nil }
        return metadata.revision
    }

    /// Imports the current v1 façade card into independently-owned sections.
    /// Empty v1 collections are the only representation available for a P0
    /// omitted section at this boundary, so they explicitly clear the child to
    /// `.unavailable` rather than retaining a previous hydrated value.
    func replace(card: PickySessionListViewModel.SessionCard) {
        precondition(card.id == sessionID)
        var metadata = PickySessionMetadata(card: card)
        if case .loaded(let previous) = metaStore.metadataState {
            // `SessionCard` cannot represent these, so an installation through
            // the façade must carry them instead of resetting them.
            metadata.revision = previous.revision
            metadata.finalAnswer = previous.finalAnswer
            metadata.titleOrigin = previous.titleOrigin
            if previous.lastRequest?.text == card.lastRequestText {
                metadata.lastRequest = previous.lastRequest
            }
        }
        metaStore.replace(metadata)
        presentation = PickySessionCardPresentation(card: card)

        replaceLogs(for: card)
        replaceTools(for: card)
        replaceTodo(for: card)
        replaceSubagentRuns(for: card)
        asyncTaskStore.replace(tasks: card.asyncTasks, tickets: card.completionTickets, control: card.asyncControl)
        replaceArtifacts(for: card)
        replaceMessages(for: card)
        replaceQueue(for: card)
        activityStore.replace(card.activitySummary)
        replaceExtensionUiRequest(for: card)
        refreshDockProjection()
    }

    /// Refreshes the dock-only scalar projection after a v2 mutation has
    /// updated independently owned children. The dock store itself suppresses
    /// equivalent values, so a message-only transaction remains invisible to
    /// dock tiles.
    func refreshDockProjection() {
        guard case .loaded(let metadata) = metaStore.metadataState else {
            dockStore.markUnavailable()
            return
        }
        let todoState: PickyTodoState? = {
            guard case .loaded(let value) = todoStore.todoState else { return nil }
            return value
        }()
        dockStore.replace(
            metadata: metadata,
            todoState: todoState,
            piSessionFilePath: presentation.piSessionFilePath,
            scheduledMessages: queueStore.queueState.loadedValue?.scheduled ?? []
        )
    }

    /// Rebuilds the legacy card input from independently owned child snapshots.
    /// Unavailable sections intentionally contribute their empty/default value,
    /// so omitted P0 hydration data can never revive stale child projection.
    func materializedSessionCard(includeAsyncDetail: Bool = true) -> PickySessionListViewModel.SessionCard? {
        guard case .loaded(let metadata) = metaStore.metadataState,
              metadata.id == sessionID else {
            return nil
        }

        let tools = toolStore.toolsState.loadedValue ?? []
        let todoState: PickyTodoState? = {
            guard case .loaded(let value) = todoStore.todoState else { return nil }
            return value
        }()
        let subagentRuns = subagentStore.runsState.loadedValue ?? []
        let artifacts = artifactStore.artifactsState.loadedValue ?? []
        let changedFiles = artifactStore.changedFilesProjectionState.loadedValue ?? []
        let messages = conversationStore.messagesState.loadedValue ?? []
        let queue = queueStore.queueState.loadedValue
        let queueModes = queueStore.queueModes
        let activity = activityStore.activityState.loadedValue ?? .zero
        let request: PickyExtensionUiRequest? = {
            guard case .loaded(let value) = extensionUiStore.requestState else { return nil }
            return value
        }()

        return PickySessionListViewModel.SessionCard(
            id: metadata.id,
            title: metadata.shownTitle,
            status: metadata.status,
            cwd: metadata.cwd,
            createdAt: metadata.createdAt,
            updatedAt: metadata.updatedAt,
            lastSummary: metadata.lastSummary ?? "",
            thinkingPreview: metadata.thinkingPreview,
            isWritingReply: presentation.isWritingReply,
            isPreparingToolCall: presentation.isPreparingToolCall,
            autoRetry: presentation.autoRetry,
            logPreview: presentation.logPreview,
            lastRequestText: presentation.lastRequestText,
            lastRequestAt: presentation.lastRequestAt,
            tools: tools,
            todoState: todoState,
            subagentRuns: subagentRuns,
            agentCycle: metadata.agentCycle,
            asyncWorkSummary: metadata.asyncWorkSummary,
            asyncTasks: includeAsyncDetail ? asyncTaskStore.detailState.loadedValue?.tasks : nil,
            completionTickets: includeAsyncDetail ? asyncTaskStore.detailState.loadedValue?.tickets : nil,
            asyncControl: includeAsyncDetail ? asyncTaskStore.controlState.loadedValue : nil,
            artifacts: artifacts,
            changedFiles: changedFiles,
            messages: messages,
            queuedSteers: queue?.steers ?? [],
            queuedFollowUps: queue?.followUps ?? [],
            scheduledMessages: queue?.scheduled ?? [],
            heldInputs: queue?.held ?? [],
            steeringMode: queueModes.steeringMode,
            followUpMode: queueModes.followUpMode,
            activitySummary: activity,
            lastTerminalSyncOutcome: presentation.lastTerminalSyncOutcome,
            contextUsage: metadata.contextUsage,
            currentAssistantRun: metadata.currentAssistantRun,
            pendingExtensionUiRequest: request,
            piSessionFilePath: presentation.piSessionFilePath ?? metadata.piSessionFilePath,
            notifyMainOnCompletion: metadata.notifyMainOnCompletion,
            notifyMacOSOnCompletion: metadata.notifyMacOSOnCompletion,
            muteCompletionUnread: metadata.muteCompletionUnread,
            fastMode: metadata.fastMode,
            fastModeSupported: metadata.fastModeSupported,
            unread: metadata.unread,
            runtimeRecovery: metadata.runtimeRecovery,
            promptCache: metadata.promptCache,
            pinned: metadata.pinned ?? false,
            archived: metadata.archived ?? false,
            archivedAt: metadata.archivedAt
        )
    }

    /// Rebuilds the CLI bridge summary from the registry-owned metadata and
    /// child stores. Unlike `SessionCard`, this preserves terminal-only
    /// metadata (`finalAnswer` and `archivedAt`) that the CLI needs for its
    /// management loop. The bridge never owns or mutates this projection.
    func materializedAgentSessionSummary() -> PickyAgentSession? {
        guard case .loaded(let metadata) = metaStore.metadataState,
              metadata.id == sessionID else {
            return nil
        }

        let queue = queueStore.queueState.loadedValue
        let queueModes = queueStore.queueModes
        let todoState: PickyTodoState? = {
            guard case .loaded(let value) = todoStore.todoState else { return nil }
            return value
        }()
        let pendingExtensionUiRequest: PickyExtensionUiRequest? = {
            guard case .loaded(let request) = extensionUiStore.requestState else { return nil }
            return request
        }()
        return PickyAgentSession(
            id: metadata.id,
            title: metadata.shownTitle,
            titleOrigin: metadata.titleOrigin,
            status: metadata.status,
            cwd: metadata.cwd,
            piSessionFilePath: metadata.piSessionFilePath,
            createdAt: metadata.createdAt,
            updatedAt: metadata.updatedAt,
            lastSummary: metadata.lastSummary,
            thinkingPreview: metadata.thinkingPreview,
            finalAnswer: metadata.finalAnswer,
            logs: logStore.logsState.loadedValue ?? [],
            tools: toolStore.toolsState.loadedValue ?? [],
            todoState: todoState,
            subagentRuns: subagentStore.runsState.loadedValue ?? [],
            agentCycle: metadata.agentCycle,
            asyncWorkSummary: metadata.asyncWorkSummary,
            asyncTasks: asyncTaskStore.detailState.loadedValue?.tasks,
            completionTickets: asyncTaskStore.detailState.loadedValue?.tickets,
            asyncControl: asyncTaskStore.controlState.loadedValue,
            artifacts: artifactStore.artifactsState.loadedValue ?? [],
            changedFiles: artifactStore.changedFilesProjectionState.loadedValue ?? [],
            messages: [],
            messageJournalAvailable: false,
            queuedSteers: queue?.steers ?? [],
            queuedFollowUps: queue?.followUps ?? [],
            scheduledMessages: queue?.scheduled ?? [],
            heldInputs: queue?.held ?? [],
            steeringMode: queueModes.steeringMode,
            followUpMode: queueModes.followUpMode,
            activitySummary: activityStore.activityState.loadedValue ?? .zero,
            contextUsage: metadata.contextUsage,
            currentAssistantRun: metadata.currentAssistantRun,
            pendingExtensionUiRequest: pendingExtensionUiRequest,
            notifyMainOnCompletion: metadata.notifyMainOnCompletion,
            notifyMacOSOnCompletion: metadata.notifyMacOSOnCompletion,
            muteCompletionUnread: metadata.muteCompletionUnread,
            fastMode: metadata.fastMode,
            fastModeSupported: metadata.fastModeSupported,
            unread: metadata.unread,
            archived: metadata.archived,
            archivedAt: metadata.archivedAt,
            pinned: metadata.pinned,
            lastRequest: metadata.lastRequest,
            runtimeRecovery: metadata.runtimeRecovery,
            promptCache: metadata.promptCache
        )
    }

    private func replaceLogs(for card: PickySessionListViewModel.SessionCard) {
        guard !card.logPreview.isEmpty else {
            logStore.markUnavailable()
            return
        }
        logStore.replace([card.logPreview])
    }

    private func replaceTools(for card: PickySessionListViewModel.SessionCard) {
        guard !card.tools.isEmpty else {
            toolStore.markUnavailable()
            return
        }
        toolStore.replace(card.tools)
    }

    private func replaceTodo(for card: PickySessionListViewModel.SessionCard) {
        guard let todoState = card.todoState else {
            todoStore.markUnavailable()
            return
        }
        todoStore.replace(todoState)
    }

    private func replaceSubagentRuns(for card: PickySessionListViewModel.SessionCard) {
        guard !card.subagentRuns.isEmpty else {
            subagentStore.markUnavailable()
            return
        }
        subagentStore.replace(card.subagentRuns)
    }

    private func replaceArtifacts(for card: PickySessionListViewModel.SessionCard) {
        guard !card.artifacts.isEmpty || !card.changedFiles.isEmpty else {
            artifactStore.markUnavailable()
            return
        }
        artifactStore.replace(artifacts: card.artifacts, changedFiles: card.changedFiles)
    }

    private func replaceMessages(for card: PickySessionListViewModel.SessionCard) {
        guard !card.messages.isEmpty else {
            conversationStore.markMessagesUnavailable()
            return
        }
        conversationStore.replaceMessages(card.messages)
        conversationStore.replaceMessageJournalAvailability(true)
    }

    private func replaceQueue(for card: PickySessionListViewModel.SessionCard) {
        guard !card.queuedSteers.isEmpty || !card.queuedFollowUps.isEmpty || !card.scheduledMessages.isEmpty || !card.heldInputs.isEmpty else {
            queueStore.markUnavailable(steeringMode: card.steeringMode, followUpMode: card.followUpMode)
            return
        }
        queueStore.replace(
            steers: card.queuedSteers,
            followUps: card.queuedFollowUps,
            scheduled: card.scheduledMessages,
            held: card.heldInputs,
            steeringMode: card.steeringMode,
            followUpMode: card.followUpMode
        )
    }

    private func replaceExtensionUiRequest(for card: PickySessionListViewModel.SessionCard) {
        guard let request = card.pendingExtensionUiRequest else {
            extensionUiStore.markUnavailable()
            return
        }
        extensionUiStore.replace(request)
    }

    func appendProjectionLog(_ line: String) {
        if PickySessionListViewModel.SessionCard.isDisplayableLogPreview(line) {
            presentation.logPreview = line
        }
        if let piSessionFilePath = PickySessionListViewModel.SessionCard.piSessionFilePath(fromLogLine: line) {
            presentation.piSessionFilePath = piSessionFilePath
        }
    }

    /// A confirmed request starts the local elapsed timer; an authoritative
    /// clear removes both the request and its timer.
    func applyProjectionLastRequest(_ request: PickySessionLastRequest?) {
        presentation.lastRequestText = request?.text
        presentation.lastRequestAt = request == nil ? nil : Date()
    }

    func applyProjectionTool(_ tool: PickyToolActivity) {
        presentation.logPreview = [tool.name, tool.preview].compactMap { $0 }.joined(separator: ": ")
    }

    /// Snapshot hydration replaces only values derived from daemon-owned
    /// historical data. Locally-owned transient state (the terminal-sync
    /// banner and optimistic request timestamp) has no projection owner and
    /// must survive recovery and collection rehydration.
    func replaceProjectionPresentation(with card: PickySessionListViewModel.SessionCard) {
        precondition(card.id == sessionID)
        presentation.logPreview = card.logPreview
        presentation.lastRequestText = card.lastRequestText
        presentation.piSessionFilePath = card.piSessionFilePath
    }

    func replaceTerminalSyncOutcome(_ outcome: PickyTerminalSessionSyncOutcome?) {
        presentation.lastTerminalSyncOutcome = outcome
    }

    func replaceReplyWriting(_ writing: Bool) {
        presentation.isWritingReply = writing
    }

    func replaceToolCallPreparing(_ preparing: Bool) {
        presentation.isPreparingToolCall = preparing
    }

    func replaceAutoRetry(_ retry: PickyAutoRetryStatus?) {
        presentation.autoRetry = retry
    }

    /// A `session_replaced` transaction is an explicit daemon reset, unlike a
    /// recovery snapshot. Its fresh session must not retain local UI state.
    func clearLocallyOwnedProjectionPresentation() {
        presentation.lastRequestAt = nil
        presentation.lastTerminalSyncOutcome = nil
        presentation.isWritingReply = false
        presentation.isPreparingToolCall = false
        presentation.autoRetry = nil
    }
}

private struct PickySessionCardPresentation {
    var logPreview: String
    var lastRequestText: String?
    var lastRequestAt: Date?
    var piSessionFilePath: String?
    var lastTerminalSyncOutcome: PickyTerminalSessionSyncOutcome?
    var isWritingReply: Bool
    var isPreparingToolCall: Bool
    var autoRetry: PickyAutoRetryStatus?

    static let empty = Self(
        logPreview: "",
        lastRequestText: nil,
        lastRequestAt: nil,
        piSessionFilePath: nil,
        lastTerminalSyncOutcome: nil,
        isWritingReply: false,
        isPreparingToolCall: false,
        autoRetry: nil
    )

    init(card: PickySessionListViewModel.SessionCard) {
        logPreview = card.logPreview
        lastRequestText = card.lastRequestText
        lastRequestAt = card.lastRequestAt
        piSessionFilePath = card.piSessionFilePath
        lastTerminalSyncOutcome = card.lastTerminalSyncOutcome
        isWritingReply = card.isWritingReply
        isPreparingToolCall = card.isPreparingToolCall
        autoRetry = card.autoRetry
    }

    private init(
        logPreview: String,
        lastRequestText: String?,
        lastRequestAt: Date?,
        piSessionFilePath: String?,
        lastTerminalSyncOutcome: PickyTerminalSessionSyncOutcome?,
        isWritingReply: Bool,
        isPreparingToolCall: Bool,
        autoRetry: PickyAutoRetryStatus?
    ) {
        self.logPreview = logPreview
        self.lastRequestText = lastRequestText
        self.lastRequestAt = lastRequestAt
        self.piSessionFilePath = piSessionFilePath
        self.lastTerminalSyncOutcome = lastTerminalSyncOutcome
        self.isWritingReply = isWritingReply
        self.isPreparingToolCall = isPreparingToolCall
        self.autoRetry = autoRetry
    }
}

private extension PickyProjectionSectionState {
    var loadedValue: Value? {
        guard case .loaded(let value) = self else { return nil }
        return value
    }
}
