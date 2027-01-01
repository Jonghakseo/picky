//
//  PickySessionCommands.swift
//  Picky
//
//  Narrow imperative boundary for Conversation. Views observe projection stores;
//  commands remain an unobserved capability so unrelated session changes do not
//  invalidate the mounted conversation subtree.
//

import Combine
import CoreGraphics
import Foundation

@MainActor
protocol PickySessionCommands: AnyObject {
    /// Reports a failed HUD-started action for the error toast. Remote and Hub callers must not use it.
    func reportActionFailure(_ action: PickySessionFailedAction, error: Error)
    var screenContextTargetSessionID: String? { get }
    var screenContextTargetSticky: Bool { get }
    var slashCommandsBySessionID: [String: [PickySlashCommand]] { get }
    var autocompleteEvents: PassthroughSubject<PickyAutocompleteClientEvent, Never> { get }

    func toggleScreenContextTarget(sessionID: String)
    func armScreenContextTarget(sessionID: String, sticky: Bool)
    func clearScreenContextTarget(sessionID: String?)
    func ensureSlashCommandsLoaded(sessionID: String)
    func requestAutocompleteCapabilities(sessionID: String) -> String
    func queryAutocomplete(sessionID: String, generation: Int, lines: [String], cursorLine: Int, cursorCol: Int, draftRevision: Int, draftFingerprint: String, force: Bool) -> String
    func applyAutocomplete(sessionID: String, generation: Int, lines: [String], cursorLine: Int, cursorCol: Int, draftRevision: Int, draftFingerprint: String, item: PickyAutocompleteItem, prefix: String) -> String
    func slashCommandsIncludingRewindTreeCommand(_ commands: [PickySlashCommand], sessionID: String) -> [PickySlashCommand]
    func composerDraftRequest(for sessionID: String) -> PickyComposerDraftRequest?
    func composerDraftRequestPublisher(for sessionID: String) -> AnyPublisher<PickyComposerDraftRequest?, Never>
    func consumeComposerDraftRequest(sessionID: String, requestID: String)
    /// The message the Pickle's next send replies to: a bubble's Reply sets it, the composer shows it and sends it.
    func composerReply(for sessionID: String) -> PickyReplyReference?
    func composerReplyPublisher(for sessionID: String) -> AnyPublisher<PickyReplyReference?, Never>
    func setComposerReply(_ reply: PickyReplyReference?, sessionID: String)
    /// The waiting message this Pickle's composer is editing, with the draft set aside for it.
    func composerScheduledEdit(for sessionID: String) -> PickyScheduledMessageEdit?
    func composerScheduledEditPublisher(for sessionID: String) -> AnyPublisher<PickyScheduledMessageEdit?, Never>
    func setComposerScheduledEdit(_ edit: PickyScheduledMessageEdit?, sessionID: String)
    /// Saves what the composer was just given, at once: what is saved has to match the edit it belongs to.
    func storeComposerContent(_ content: PickyComposerContent, sessionID: String)
    /// Replaces what the Pickle's composer shows, now or when it opens next, and says why. `nil` content only says why.
    func replaceComposerContent(_ content: PickyComposerContent?, notice: String, sessionID: String)
    /// One composer send per session at a time; false means one is already waiting.
    func beginComposerSubmission(sessionID: String) -> Bool
    func endComposerSubmission(sessionID: String)
    func composerSubmissionInFlightPublisher(for sessionID: String) -> AnyPublisher<Bool, Never>
    func restoreFailedComposerSubmission(draft: String, attachmentPaths: [String], notice: String?, recovery: PickyComposerRecovery?, sessionID: String)
    /// A sent message shown dimmed in the thread until agentd renders it.
    @discardableResult
    func showOptimisticComposerMessage(
        text: String,
        sessionID: String,
        placement: PickyComposerOptimisticMessage.Placement
    ) -> UUID
    func acceptOptimisticComposerMessage(id: UUID, sessionID: String)
    func dropOptimisticComposerMessage(id: UUID, sessionID: String)
    func optimisticComposerMessages(for sessionID: String) -> [PickyComposerOptimisticMessage]
    func optimisticComposerMessagesPublisher(for sessionID: String) -> AnyPublisher<[PickyComposerOptimisticMessage], Never>
    func copyMessageText(_ text: String)
    /// Last message that was on screen with the transcript at its end; the
    /// card reopens at the first message after it.
    func conversationLastReadMessageID(sessionID: String) -> String?
    func markConversationRead(throughMessageID messageID: String, sessionID: String)
    func persistedComposerDraft(for sessionID: String) -> String
    func updateComposerDraft(_ draft: String, sessionID: String)
    func clearComposerDraft(sessionID: String)
    func persistedComposerAttachmentPaths(for sessionID: String) -> [String]
    func updateComposerAttachmentPaths(_ paths: [String], sessionID: String)
    func replaceComposerDraftText(_ text: String, sessionID: String)
    func appendComposerDraftText(_ text: String, sessionID: String)
    func clearQueueRestoringQueuedInputs(sessionID: String, kind: PickyQueueClearKind) async throws
    func clearQueue(sessionID: String, kind: PickyQueueClearKind) async throws
    /// Edits of one queued input or scheduled message, and the plugin behind scheduled sends.
    var queueCommands: PickySessionQueueCommands { get }
    func abortRestoringQueuedInputs(sessionID: String, scope: PickyAbortScope) async throws
    /// Read at press time so the stop decision does not add observed state to the card.
    func stopChoice(sessionID: String) -> PickyStopChoice
    func steer(text: String, sessionID: String?) async throws
    func followUp(text: String, sessionID: String?) async throws
    var composerSender: PickyComposerSender { get }
    /// Persists an explicit display name through the session's owning daemon.
    /// This is metadata, not conversation input: it never enters the queue and
    /// never starts a model turn.
    func renameSession(sessionID: String, title: String) async throws
    func listSessionRuntimeOptions(sessionID: String) async throws -> PickySessionRuntimeOptions
    func setGlobalModelScope(mode: PickyRuntimeModelScopeMode, patterns: [String]?, expectedRevision: String) async throws
    func pickleRuntimeDefaults() -> (modelPattern: String, thinkingLevel: PickyPickleAgentThinkingLevel)
    func setPickleRuntimeDefaults(modelPattern: String?, thinkingLevel: PickyPickleAgentThinkingLevel?) async throws
    func setSessionModel(sessionID: String, provider: String, modelID: String) async throws
    func setSessionThinkingLevel(sessionID: String, thinkingLevel: PickyMainAgentThinkingLevel) async throws
    func setSessionFastMode(sessionID: String, enabled: Bool) async throws
    func cycleThinkingLevel(sessionID: String) async throws
    func cycleModel(sessionID: String, direction: PickyModelCycleDirection) async throws
    func setNotifyMainOnCompletion(sessionID: String, enabled: Bool) async throws
    func setNotifyMacOSOnCompletion(sessionID: String, enabled: Bool) async throws
    func setMuteCompletionUnread(sessionID: String, muted: Bool) async throws
    func isTodoProgressExpanded(sessionID: String, isComplete: Bool) -> Bool
    func setTodoProgressExpanded(_ isExpanded: Bool, sessionID: String)
    func isSubagentInvocationExpanded(invocationID: String, sessionID: String, isComplete: Bool) -> Bool
    func setSubagentInvocationExpanded(_ isExpanded: Bool, invocationID: String, sessionID: String)
    func openToolHistoryForCurrentTurn(sessionID: String)
    func openToolHistoryForAgentActivity(sessionID: String, messageID: String)
    func openToolCall(sessionID: String, messageID: String, toolCallID: String)
    /// The calls an activity chip lists, its whole turn: the same slice `openToolCall` opens.
    func toolCallScope(sessionID: String, messageID: String) -> PickyToolHistoryScope
    /// The current request's thinking and tool calls beside the card; the presence line opens it.
    func openWorkProcessForCurrentTurn(sessionID: String)
    func openReport(sessionID: String, messageID: String) async throws
    func openSubagentRunResponse(sessionID: String, invocationID: String, runId: Int) async throws
    func continueAfterRuntimeFailure(sessionID: String) async throws
    func retryAfterRuntimeRace(sessionID: String) async throws
    func dismissTerminalSyncOutcome(sessionID: String)
    func answerExtensionUi(sessionID: String, requestID: String, value: JSONValue) async throws
    func cancelExtensionUi(sessionID: String, requestID: String) async throws
    func loadRewindTargets(sessionID: String) async throws -> [PickyRewindTarget]
    func rewind(sessionID: String, toEntry entryID: String) async
    /// Reports failures itself; the row that offers it goes away either way.
    func undoRewind(sessionID: String) async
    func rewindUndoNoticePublisher(for sessionID: String) -> AnyPublisher<PickyRewindUndoNotice?, Never>
    func copyTerminalResumeCommand(sessionID: String)
    func syncTerminalSessionOnce(sessionID: String)
    func duplicate(sessionID: String) async throws
    func requestCompaction(sessionID: String) async
    func cancelAsyncTask(owner: PickyAsyncTaskOwner, taskID: String) async throws
    func loadAsyncTaskDetail(owner: PickyAsyncTaskOwner, taskID: String) async throws -> PickyAsyncTaskDetail
    func archive(sessionID: String)
    func archiveSessionConfirmed(sessionID: String, mode: PickyAsyncTaskCommand.ArchiveMode?) async throws

    // HUD-only imperative bridge. These commands deliberately remain
    // unobserved; mounted HUD subtrees read their exact registry stores.
    func sessionCard(sessionID: String) -> PickyConversationSessionCard?
    func markDoneFlashConsumed(sessionID: String)
    func markSessionRead(sessionID: String)
    /// Wakes a sleeping Pickle's child ahead of the first message. Throttled, fire-and-forget.
    func warmSession(sessionID: String)
    func markConversationCardOpened(sessionID: String)
    func sessionStore(sessionID: String) -> PickySessionStore?
    /// Every other active Pickle's title and folder, for naming the branches
    /// they have checked out in the review window's branch picker.
    func otherPickleFolders(excluding sessionID: String) -> [PickyReviewPickleFolder]
    var archivedSessionAccess: PickyHUDArchivedSessionAccess? { get }
    func toggleStickyScreenContextTarget(sessionID: String)
    var pinnedPickleCwds: [String] { get }
    var recentPickleCwds: [String] { get }
    func removeRecentPickleFolder(_ cwd: String)
    func forgetFrequentPickleFolder(_ cwd: String)
    func pinPickleFolder(_ cwd: String)
    func unpinPickleFolder(_ cwd: String)
    func reorderPinnedPickleFolders(_ cwds: [String])
    /// `dockGroupID` is the dock group the new Pickle joins: the Host places it there before it exists. `onNamed` gets the new
    /// Pickle's id before the command is sent; the Pickle appears in the dock before its runtime is ready and this returns.
    /// With `inNewWorktree`, `cwd` is a git repository: the Host makes a new worktree of it on a new branch and the Pickle starts there.
    func createEmptyPickleSession(cwd: String, dockGroupID: String?, inNewWorktree: Bool, onNamed: @MainActor (String) -> Void) async throws -> String
    func createDockGroup(name: String, withMemberIDs memberSessionIDs: [String], color: PickyDockGroupColor?) -> String
    func renameDockGroup(id: String, to name: String)
    func setDockGroupColor(id: String, color: PickyDockGroupColor)
    func setDockGroupCollapsed(id: String, collapsed: Bool)
    func removeDockGroup(id: String, keepMembers: Bool)
    func moveSessionInDock(sessionID: String, to destination: PickyDockContainer)
    func moveDockGroup(id: String, toTopLevelIndex target: Int)
    func openLatestAgentResponseReport(sessionID: String) async throws
    func unarchive(sessionID: String)
    func requestOpenSession(sessionID: String, targetDisplayID: CGDirectDisplayID?)
    func requestCloseSession(sessionID: String, targetDisplayID: CGDirectDisplayID?)
    var shellTerminalAttachmentStore: PickyTerminalAttachmentStore { get }
    func shellTerminalSession(sessionID: String) -> PickyShellTerminalSession
    func isShellTerminalAttachmentActive(sessionID: String, attachmentID: String) -> Bool
    func activateShellTerminalAttachment(sessionID: String, attachmentID: String)
    func releaseShellTerminalAttachment(sessionID: String, attachmentID: String)
}

extension PickySessionCommands {
    func otherPickleFolders(excluding sessionID: String) -> [PickyReviewPickleFolder] { [] }
}

/// Lifecycle capability for AppKit's overlay manager. It is separate from the
/// mounted HUD command boundary so only the manager can start/stop the session
/// stream, while views never observe the global façade.
@MainActor
protocol PickyHUDSessionLifecycle: PickySessionCommands {
    var dockState: PickyHUDDockState { get }
    /// HUD-started actions that failed; the overlay manager shows them as error toasts.
    var actionFailures: PassthroughSubject<PickySessionActionFailure, Never> { get }
    func unreadFocusShortcutTargetSessionID() -> String?
    func start()
    func stop()
}

/// Compatibility name used only at the Conversation boundary. The concrete
/// legacy façade remains outside HUD view declarations.
typealias PickyConversationSessionCard = PickySessionCard

@MainActor
enum PickyConversationStoreResolver {
    static func legacyStore(for card: PickySessionCard) -> PickySessionStore {
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        return store
    }

    static func card(from store: PickySessionStore) -> PickySessionCard? {
        store.materializedSessionCard(includeAsyncDetail: false)
    }
}

enum PickyConversationJournalPresentation: Equatable {
    case unavailable
    case empty
    case messages

    init(state: PickyProjectionSectionState<[PickySessionMessage]>) {
        switch state {
        case .unavailable:
            self = .unavailable
        case .loaded(let messages):
            self = messages.isEmpty ? .empty : .messages
        }
    }
}

/// Header-only projection. It deliberately reads the metadata owner and never
/// constructs the legacy SessionCard compatibility value.
@MainActor
struct PickyConversationHeaderProjection {
    let id: String
    let title: String
    let status: PickySessionStatus
    let lastSummary: String
    let contextUsage: PickyContextUsage?
    let currentAssistantRun: PickyAssistantRunMetadata?
    let piSessionFilePath: String?
    let notifyMainOnCompletion: Bool?
    let notifyMacOSOnCompletion: Bool?
    let muteCompletionUnread: Bool?

    init(metaStore: PickySessionMetaStore) {
        guard case .loaded(let metadata) = metaStore.metadataState else {
            preconditionFailure("Conversation header requires loaded metadata")
        }
        id = metadata.id
        title = metadata.shownTitle
        status = metadata.status
        lastSummary = metadata.lastSummary ?? ""
        contextUsage = metadata.contextUsage
        currentAssistantRun = metadata.currentAssistantRun
        piSessionFilePath = metadata.piSessionFilePath
        notifyMainOnCompletion = metadata.notifyMainOnCompletion
        notifyMacOSOnCompletion = metadata.notifyMacOSOnCompletion
        muteCompletionUnread = metadata.muteCompletionUnread
    }

    init(card: PickyConversationSessionCard) {
        id = card.id
        title = card.title
        status = card.status
        lastSummary = card.lastSummary
        contextUsage = card.contextUsage
        currentAssistantRun = card.currentAssistantRun
        piSessionFilePath = card.piSessionFilePath
        notifyMainOnCompletion = card.notifyMainOnCompletion
        notifyMacOSOnCompletion = card.notifyMacOSOnCompletion
        muteCompletionUnread = card.muteCompletionUnread
    }

    var canRequestDockCompaction: Bool {
        guard !(status == .running && lastSummary.localizedCaseInsensitiveContains("compacting")) else { return false }
        switch status {
        case .completed, .blocked, .failed, .cancelled: return true
        case .queued, .running, .waiting_for_input: return false
        }
    }
}

/// Composer-only projection. Membership/value reads stay limited to its own
/// metadata, journal, and queue owners; it never observes the session façade.
@MainActor
struct PickyConversationComposerProjection {
    let id: String
    let status: PickySessionStatus
    let agentPhase: PickyAgentCycle.Phase?
    let lastSummary: String
    let notifyMainOnCompletion: Bool?
    let notifyMacOSOnCompletion: Bool?
    let muteCompletionUnread: Bool?
    let currentAssistantRun: PickyAssistantRunMetadata?
    let fastMode: Bool
    let fastModeSupported: Bool
    let messageContext: PickyComposerMessageContext
    let queuedSteers: [PickyQueueItem]
    let queuedFollowUps: [PickyQueueItem]
    let scheduledMessages: [PickyScheduledMessage]
    let heldInputs: [PickyHeldInput]
    let steeringMode: PickyQueueMode
    let followUpMode: PickyQueueMode
    /// Matches session-scoped Cron runs to this Pickle.
    let piSessionFilePath: String?

    init(
        metaStore: PickySessionMetaStore,
        conversationStore: PickyConversationStore,
        queueStore: PickySessionQueueStore
    ) {
        guard case .loaded(let metadata) = metaStore.metadataState else {
            preconditionFailure("Conversation composer requires loaded metadata")
        }
        id = metadata.id
        status = metadata.status
        agentPhase = metadata.agentCycle?.phase
        lastSummary = metadata.lastSummary ?? ""
        notifyMainOnCompletion = metadata.notifyMainOnCompletion
        notifyMacOSOnCompletion = metadata.notifyMacOSOnCompletion
        muteCompletionUnread = metadata.muteCompletionUnread
        currentAssistantRun = metadata.currentAssistantRun
        fastMode = metadata.fastMode == true
        fastModeSupported = metadata.fastModeSupported == true
        piSessionFilePath = metadata.piSessionFilePath
        messageContext = conversationStore.composerMessageContext
        let queue = queueStore.queueState.loadedValue
        queuedSteers = queue?.steers ?? []
        queuedFollowUps = queue?.followUps ?? []
        scheduledMessages = queue?.scheduled ?? []
        heldInputs = queue?.held ?? []
        let modes = queueStore.queueModes
        steeringMode = modes.steeringMode
        followUpMode = modes.followUpMode
    }

    init(card: PickyConversationSessionCard) {
        id = card.id
        status = card.status
        agentPhase = card.agentCycle?.phase
        lastSummary = card.lastSummary
        notifyMainOnCompletion = card.notifyMainOnCompletion
        notifyMacOSOnCompletion = card.notifyMacOSOnCompletion
        muteCompletionUnread = card.muteCompletionUnread
        currentAssistantRun = card.currentAssistantRun
        fastMode = card.fastMode == true
        fastModeSupported = card.fastModeSupported == true
        messageContext = PickyComposerMessageContext(messages: card.messages)
        queuedSteers = card.queuedSteers
        queuedFollowUps = card.queuedFollowUps
        scheduledMessages = card.scheduledMessages
        heldInputs = card.heldInputs
        steeringMode = card.steeringMode
        followUpMode = card.followUpMode
        piSessionFilePath = card.piSessionFilePath
    }

    var visibleQueue: PickyVisibleQueue {
        PickyVisibleQueue(
            queuedSteers: queuedSteers,
            queuedFollowUps: queuedFollowUps,
            committedUserMessages: messageContext.submittedUserMessages
        )
    }

    var submitStatus: PickySessionStatus {
        if status == .running, agentPhase == .idle || agentPhase == .settled { return .completed }
        return status
    }

    var isCompacting: Bool {
        if let agentPhase { return agentPhase == .compacting }
        return status == .running && lastSummary.localizedCaseInsensitiveContains("compacting")
    }
}

/// Context-line-only projection. CWD/status metadata and artifact links have
/// separate owners; keeping them explicit prevents transcript changes from
/// invalidating this row.
@MainActor
struct PickyConversationContextProjection {
    let id: String
    let cwd: String?
    let status: PickySessionStatus
    let updatedAt: Date
    let artifacts: [PickyArtifact]

    init(metaStore: PickySessionMetaStore, artifactStore: PickySessionArtifactStore) {
        guard case .loaded(let metadata) = metaStore.metadataState else {
            preconditionFailure("Conversation context requires loaded metadata")
        }
        id = metadata.id
        cwd = metadata.cwd
        status = metadata.status
        updatedAt = metadata.updatedAt
        artifacts = artifactStore.artifactsState.loadedValue ?? []
    }

    init(card: PickyConversationSessionCard) {
        id = card.id
        cwd = card.cwd
        status = card.status
        updatedAt = card.updatedAt
        artifacts = card.artifacts
    }

    var compactCwdDescription: String? {
        let trimmed = cwd?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return nil }
        return PickyHomeRelativePath.abbreviate(trimmed)
    }

    var linkBadgeArtifacts: [PickyArtifact] {
        artifacts.filter(\.isHUDLinkBadge)
    }

    func linkBadgeArtifacts(suppressingPullRequest pullRequest: PickyGitHubPullRequestStatus?) -> [PickyArtifact] {
        guard let pullRequest else { return linkBadgeArtifacts }
        let prRepositoryPath = Self.githubRepositoryPath(of: pullRequest.url)
        let prNumber = String(pullRequest.number)
        return linkBadgeArtifacts.filter { artifact in
            guard artifact.linkBadgeKind == .github,
                  let url = artifact.url,
                  url.pathComponents.contains("pull"),
                  Self.githubRepositoryPath(of: url) == prRepositoryPath,
                  artifact.githubIssueOrPullRequestNumber == prNumber else {
                return true
            }
            return false
        }
    }

    func linkBadgeText(for artifact: PickyArtifact) -> String? {
        guard let kind = artifact.linkBadgeKind else { return artifact.title }
        switch kind {
        case .github: return artifact.githubIssueOrPullRequestNumber.map { "#\($0)" } ?? artifact.title
        case .jira: return artifact.jiraIssueKey ?? artifact.title
        case .linear: return artifact.linearIssueKey ?? artifact.title
        case .slack, .notion, .sentry, .figma, .googleDocs, .googleSheets, .googleSlides, .googleDrive:
            let matching = linkBadgeArtifacts.filter { $0.linkBadgeKind == kind }
            guard matching.count > 1, let index = matching.firstIndex(where: { $0.id == artifact.id }) else { return nil }
            return "#\(index + 1)"
        case .generic:
            guard let host = artifact.url?.host?.lowercased() else { return nil }
            let matching = linkBadgeArtifacts.filter { $0.linkBadgeKind == .generic && $0.url?.host?.lowercased() == host }
            guard matching.count > 1, let index = matching.firstIndex(where: { $0.id == artifact.id }) else { return nil }
            return "#\(index + 1)"
        }
    }

    private static func githubRepositoryPath(of url: URL) -> String? {
        guard url.host?.lowercased() == "github.com" else { return nil }
        let components = url.pathComponents.filter { $0 != "/" }
        guard components.count >= 2 else { return nil }
        return "\(components[0])/\(components[1])".lowercased()
    }
}

private extension PickyProjectionSectionState {
    var loadedValue: Value? {
        guard case .loaded(let value) = self else { return nil }
        return value
    }
}
