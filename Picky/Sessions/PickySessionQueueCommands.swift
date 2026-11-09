//
//  PickySessionQueueCommands.swift
//  Picky
//
//  Commands that change one queued input or one scheduled message of a Pickle, and the delayed-action plugin that backs
//  scheduled sends. The composer's queue rows, its send-timing menu, and the pending steer bubble reach them through
//  `PickySessionCommands.queueCommands`.
//

import Foundation

@MainActor
final class PickySessionQueueCommands {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    private let client: any PickyAgentClient
    /// Invoked after the composer installs the delayed-action plugin so the app
    /// can trigger the same daemon reload the plugin manager does.
    var onScheduledSendPluginInstalled: (() -> Void)?

    init(client: any PickyAgentClient) {
        self.client = client
    }

    func removeQueuedInput(sessionID: String, itemID: String) async throws {
        pickySessionLog("remove queued input session=\(sessionID) item=\(itemID)")
        try await send(PickyCommandEnvelope(type: .removeQueuedInput, sessionId: sessionID, itemId: itemID))
    }

    func editQueuedFollowUp(sessionID: String, itemID: String, text: String) async throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw PickySessionListViewModelError.emptyFollowUp }
        pickySessionLog("edit queued follow-up session=\(sessionID) item=\(itemID) textChars=\(trimmed.count)")
        try await send(PickyCommandEnvelope(type: .editQueuedFollowUp, sessionId: sessionID, text: trimmed, itemId: itemID))
    }

    func sendQueuedFollowUpNow(sessionID: String, itemID: String) async throws {
        pickySessionLog("send queued follow-up now session=\(sessionID) item=\(itemID)")
        try await send(PickyCommandEnvelope(type: .sendQueuedFollowUpNow, sessionId: sessionID, itemId: itemID))
    }

    func scheduleMessage(sessionID: String, text: String, delayMs: Int) async throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw PickySessionListViewModelError.emptyFollowUp }
        guard delayMs > 0 else { throw PickySessionListViewModelError.emptyFollowUp }
        pickySessionLog("schedule message session=\(sessionID) delayMs=\(delayMs) textChars=\(trimmed.count)")
        try await send(PickyCommandEnvelope(type: .scheduleMessage, sessionId: sessionID, text: trimmed, delayMs: delayMs))
    }

    func cancelScheduledMessage(sessionID: String, scheduledID: String) async throws {
        pickySessionLog("cancel scheduled message session=\(sessionID) scheduled=\(scheduledID)")
        try await send(PickyCommandEnvelope(type: .cancelScheduledMessage, sessionId: sessionID, scheduledId: scheduledID))
    }

    func editScheduledMessage(sessionID: String, scheduledID: String, text: String) async throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw PickySessionListViewModelError.emptyFollowUp }
        pickySessionLog("edit scheduled message session=\(sessionID) scheduled=\(scheduledID) textChars=\(trimmed.count)")
        try await send(PickyCommandEnvelope(type: .editScheduledMessage, sessionId: sessionID, text: trimmed, scheduledId: scheduledID))
    }

    func sendScheduledMessageNow(sessionID: String, scheduledID: String) async throws {
        pickySessionLog("send scheduled message now session=\(sessionID) scheduled=\(scheduledID)")
        try await send(PickyCommandEnvelope(type: .sendScheduledMessageNow, sessionId: sessionID, scheduledId: scheduledID))
    }

    /// Whether the delayed-action curated plugin that backs timed sends is
    /// installed. Reads Pi's package layout, so callers must not poll it.
    func isScheduledSendPluginInstalled() -> Bool {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }
        return PickyCuratedPluginInstaller.status(source: PickyCuratedPlugin.delayedAction.source).isInstalled
    }

    func installScheduledSendPlugin() async throws {
        let source = PickyCuratedPlugin.delayedAction.source
        pickySessionLog("install scheduled-send plugin source=\(source)")
        switch await PickyCuratedPluginInstaller.install(source: source, client: client) {
        case .success:
            // Mirrors the Hub/Companion install path so the daemon reloads the
            // new extension without the user visiting the plugin manager.
            onScheduledSendPluginInstalled?()
        case .failure(let error):
            throw error
        }
    }

    /// These wait for the daemon's positive acknowledgement, not just for the
    /// absence of a rejection: each one edits a message the user can still see,
    /// so "no answer yet" must not clear the composer or the row as if it had
    /// landed. The window covers attaching a detached runtime and waiting for the
    /// delayed-action store to settle, which is seconds rather than milliseconds.
    private func send(_ command: PickyCommandEnvelope) async throws {
        if let rejection = try await client.sendAwaitingError(
            command,
            timeout: Self.acknowledgementTimeout,
            requireAcknowledgement: true
        ) {
            throw PickyCommandRejection(event: rejection)
        }
    }

    private static let acknowledgementTimeout: TimeInterval = 15
}
