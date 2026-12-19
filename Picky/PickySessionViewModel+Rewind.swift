//
//  PickySessionViewModel+Rewind.swift
//  Picky
//
//  Message-rewind (pi /tree) entry points, split out of PickySessionViewModel.swift.
//

import Combine
import Foundation

extension PickySessionListViewModel {
    /// How long a refusal can take to arrive. The daemon answers a refused rewind or undo before it does any work.
    private static let rewindRejectionWindow: TimeInterval = 3

    func slashCommandsIncludingRewindTreeCommand(_ commands: [PickySlashCommand], sessionID: String) -> [PickySlashCommand] {
        guard sessions.contains(where: { $0.id == sessionID && $0.piSessionFilePath != nil }) else { return commands }
        guard !commands.contains(where: { $0.name == "tree" }) else { return commands }
        return [PickySlashCommand(name: "tree", description: "Rewind to an earlier message", source: .builtin)] + commands
    }

    func loadRewindTargets(sessionID: String) async throws -> [PickyRewindTarget] {
        pickySessionLog("rewind targets requested session=\(sessionID)")
        do {
            let targets = try await client.listRewindTargets(sessionId: sessionID)
            lastError = nil
            return targets
        } catch {
            lastError = error.localizedDescription
            throw error
        }
    }

    func rewind(sessionID: String, toEntry entryId: String) async {
        pickySessionLog("rewind session=\(sessionID) entry=\(entryId)")
        do {
            if let rejection = try await client.sendAwaitingError(
                PickyCommandEnvelope(type: .rewindSession, sessionId: sessionID, entryId: entryId),
                timeout: Self.rewindRejectionWindow,
                requireAcknowledgement: false
            ) {
                throw PickyCommandRejection(event: rejection)
            }
            lastError = nil
        } catch {
            // Applied from the HUD rewind picker after it has closed, so nothing else shows this.
            reportActionFailure(.rewind, error: error)
        }
    }

    func undoRewind(sessionID: String) async {
        pickySessionLog("undo rewind session=\(sessionID)")
        do {
            if let rejection = try await client.sendAwaitingError(
                PickyCommandEnvelope(type: .undoRewind, sessionId: sessionID),
                timeout: Self.rewindRejectionWindow,
                requireAcknowledgement: false
            ) {
                throw PickyCommandRejection(event: rejection)
            }
            lastError = nil
        } catch {
            // The daemon refuses once something was added after the rewind: the row has nothing left to offer.
            rewindUndo.dismiss(sessionID: sessionID)
            reportActionFailure(.undoRewind, error: error)
        }
    }

    func rewindUndoNoticePublisher(for sessionID: String) -> AnyPublisher<PickyRewindUndoNotice?, Never> {
        rewindUndo.noticePublisher(for: sessionID)
    }

    func applySessionRewound(sessionID sessionId: String, editorText: String?, removedIDs: [String], removedMessageCount: Int?, undoAvailable: Bool) {
        PickyPerf.event("vm_event_session_rewound")
        pickySessionLog("session rewound session=\(sessionId) editorTextChars=\(editorText?.count ?? 0) removedMessages=\(removedMessageCount ?? -1) undo=\(undoAvailable)")
        let returnedText = editorText?.trimmingCharacters(in: .whitespacesAndNewlines)
        // A message that goes back to the input box joins what the user was already writing instead of replacing it.
        if let returnedText, !returnedText.isEmpty {
            appendComposerDraftText(returnedText, sessionID: sessionId)
        }
        guard undoAvailable else {
            rewindUndo.dismiss(sessionID: sessionId)
            return
        }
        let notice = PickyRewindUndoNotice(removedMessageCount: max(removedMessageCount ?? removedIDs.count, 1), insertedEditorText: returnedText?.isEmpty == false ? returnedText : nil)
        let messages = sessionProjectionStorage.session(id: sessionId)?.messages ?? []
        rewindUndo.show(notice, sessionID: sessionId, messages: messages, removedMessageIDs: removedIDs)
    }

    func applySessionRewindUndone(sessionID sessionId: String) {
        pickySessionLog("session rewind undone session=\(sessionId)")
        // The message that came back to the conversation leaves the input box again.
        if let inserted = rewindUndo.notice(for: sessionId)?.insertedEditorText {
            composerDraftController.removeTrailingText(inserted, sessionID: sessionId)
        }
        rewindUndo.dismiss(sessionID: sessionId)
    }
}
