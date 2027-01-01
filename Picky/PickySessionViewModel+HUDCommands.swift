//
//  PickySessionViewModel+HUDCommands.swift
//  Picky
//

import Combine
import Foundation

extension PickySessionListViewModel: PickySessionCommands, PickyHUDSessionLifecycle {
    func unreadFocusShortcutTargetSessionID() -> String? {
        PickyUnreadFocusTargetPolicy.targetSessionID(
            layout: dockLayout,
            activeSessionIDs: Array(sessions.reversed().map(\.id)),
            unreadSessionIDs: unreadSessionIDs,
            lastActualConversationCardOpenedID: lastActualConversationCardOpenedID
        )
    }

    func sessionCard(sessionID: String) -> PickyConversationSessionCard? {
        activeSessionCard(sessionID: sessionID)
    }

    func composerReply(for sessionID: String) -> PickyReplyReference? { composerDraftController.reply(for: sessionID) }
    func composerReplyPublisher(for sessionID: String) -> AnyPublisher<PickyReplyReference?, Never> { composerDraftController.replyPublisher(for: sessionID) }
    func setComposerReply(_ reply: PickyReplyReference?, sessionID: String) {
        composerDraftController.setReply(reply, sessionID: sessionID)
        if reply != nil { select(sessionID: sessionID) }
    }
    func composerScheduledEdit(for sessionID: String) -> PickyScheduledMessageEdit? { composerDraftController.scheduledEditsBySessionID[sessionID] }
    func composerScheduledEditPublisher(for sessionID: String) -> AnyPublisher<PickyScheduledMessageEdit?, Never> { composerDraftController.scheduledEditPublisher(for: sessionID) }
    func setComposerScheduledEdit(_ edit: PickyScheduledMessageEdit?, sessionID: String) { composerDraftController.setScheduledEdit(edit, sessionID: sessionID) }
    func storeComposerContent(_ content: PickyComposerContent, sessionID: String) { composerDraftController.store(content, sessionID: sessionID) }
    func replaceComposerContent(_ content: PickyComposerContent?, notice: String, sessionID: String) { composerDraftController.replaceContent(content, notice: notice, sessionID: sessionID) }

    func copyMessageText(_ text: String) {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        clipboardWriter.copy(text)
        lastError = nil
    }

    func conversationLastReadMessageID(sessionID: String) -> String? {
        conversationReadPositionStore.lastReadMessageID(for: sessionID)
    }

    func markConversationRead(throughMessageID messageID: String, sessionID: String) {
        conversationReadPositionStore.setLastReadMessageID(messageID, for: sessionID)
    }

    func otherPickleFolders(excluding sessionID: String) -> [PickyReviewPickleFolder] {
        sessions.compactMap { card in
            guard card.id != sessionID, let cwd = card.cwd else { return nil }
            return PickyReviewPickleFolder(title: card.title, cwd: cwd)
        }
    }

    func setNotifyMainOnCompletion(sessionID: String, enabled: Bool) async throws {
        pickySessionLog("set notify main on completion session=\(sessionID) enabled=\(enabled)")
        try await client.send(PickyCommandEnvelope(type: .setNotifyMainOnCompletion, sessionId: sessionID, enabled: enabled))
        updateCompletionNotificationProjection(sessionID: sessionID, notifyMain: enabled)
    }

    func setNotifyMacOSOnCompletion(sessionID: String, enabled: Bool) async throws {
        pickySessionLog("set notify macOS on completion session=\(sessionID) enabled=\(enabled)")
        try await client.send(PickyCommandEnvelope(type: .setNotifyMacOSOnCompletion, sessionId: sessionID, enabled: enabled))
        updateCompletionNotificationProjection(sessionID: sessionID, notifyMacOS: enabled)
    }

    func setMuteCompletionUnread(sessionID: String, muted: Bool) async throws {
        pickySessionLog("set mute completion unread session=\(sessionID) muted=\(muted)")
        try await client.send(PickyCommandEnvelope(type: .setMuteCompletionUnread, sessionId: sessionID, enabled: muted))
        updateCompletionNotificationProjection(sessionID: sessionID, muteCompletionUnread: muted)
    }

    func shellTerminalSession(sessionID: String) -> PickyShellTerminalSession {
        guard let session = card(sessionID: sessionID) else {
            preconditionFailure("Extended terminal requires an active session")
        }
        return shellTerminalSession(for: session)
    }

    /// CLI bridge summaries remain a registry read model, avoiding a second
    /// v2 transaction reducer in `PickyAgentClientRouter`.
    func pickleSessionSummariesForCLI() -> [PickyAgentSession] {
        guard let storage = sessionProjectionStorage as? PickyRegistrySessionProjectionStorage else {
            return []
        }
        return storage.sessionSummariesForCLI()
    }

    /// Projection revision the app has applied for a session. The router
    /// compares a daemon's committed revision against this to decide whether a
    /// rename it just made has reached the HUD.
    func projectedSessionRevisionForCLI(sessionID: String) -> Int? {
        sessionStore(sessionID: sessionID)?.projectedRevision
    }

    /// Stable registry identity for scoped HUD subtrees. Consumers observe this
    /// store's child sections instead of the façade's global card arrays.
    func sessionStore(sessionID: String) -> PickySessionStore? {
        (sessionProjectionStorage as? PickyRegistrySessionProjectionStorage)?
            .registry.existingSessionStore(sessionID: sessionID)
    }

    var archivedSessionAccess: PickyHUDArchivedSessionAccess? {
        .init(membership: sessionRegistry, commands: self)
    }

    /// Registry-owned archive membership for settings consumers.
    /// Production always uses the registry backend, so these UI surfaces never
    /// fall back to a parallel array-backed projection.
    var sessionRegistry: PickySessionRegistry {
        guard let registry = (sessionProjectionStorage as? PickyRegistrySessionProjectionStorage)?.registry else {
            preconditionFailure("Archive membership requires registry projection storage")
        }
        return registry
    }
}
