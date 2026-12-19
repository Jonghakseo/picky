//
//  PickyRewindUndoController.swift
//  Picky
//
//  The "N messages rewound · Undo rewind" row above a card's input box. It exists from the daemon's
//  `sessionRewound` (when it says an undo is possible) until the user undoes, the conversation moves on, or they
//  rewind again. The daemon is the authority: it refuses an undo once the conversation's last message changed, so
//  the row follows the same rule from the projection instead of trusting every input path (the card's box, voice,
//  the CLI, the phone, Telegram) to say it sent something. A refused undo also closes the row.
//

import Combine
import Foundation

struct PickyRewindUndoNotice: Equatable {
    /// Messages the user sent that left the conversation.
    let removedMessageCount: Int
    /// What the rewind put into the input box, so an undo can take it out again.
    let insertedEditorText: String?
}

@MainActor
final class PickyRewindUndoController: ObservableObject {
    /// See `PickySessionComposerDraftController`: class instances an XCTest suite releases inline opt out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    @Published private(set) var noticesBySessionID: [String: PickyRewindUndoNotice] = [:]
    private var anchorsBySessionID: [String: Anchor] = [:]

    /// Where the conversation ended right after the rewind. What the rewind removed does not count: its removal may
    /// reach the card after `sessionRewound`, and an undo brings those same messages back before it is confirmed.
    /// Thinking does not count either: a rewind ends the turn first, so the daemon's last message is never thinking,
    /// and the update that drops a stopped turn's thinking can arrive after `sessionRewound`.
    private struct Anchor {
        let removedMessageIDs: Set<String>
        let tailMessageID: String?

        init(messages: [PickySessionMessage], removedMessageIDs: Set<String>) {
            self.removedMessageIDs = removedMessageIDs
            tailMessageID = Self.tail(of: messages, ignoring: removedMessageIDs)
        }

        func stillHolds(for messages: [PickySessionMessage]) -> Bool {
            Self.tail(of: messages, ignoring: removedMessageIDs) == tailMessageID
        }

        private static func tail(of messages: [PickySessionMessage], ignoring removed: Set<String>) -> String? {
            messages.last { $0.kind != .agentThinking && !removed.contains($0.id) }?.id
        }
    }

    func notice(for sessionID: String) -> PickyRewindUndoNotice? {
        noticesBySessionID[sessionID]
    }

    func noticePublisher(for sessionID: String) -> AnyPublisher<PickyRewindUndoNotice?, Never> {
        $noticesBySessionID
            .map { $0[sessionID] }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    /// `messages` is the conversation as the card has it now and `removedMessageIDs` what the rewind removed;
    /// together they fix the last message an undo still expects.
    func show(_ notice: PickyRewindUndoNotice, sessionID: String, messages: [PickySessionMessage] = [], removedMessageIDs: [String] = []) {
        anchorsBySessionID[sessionID] = Anchor(messages: messages, removedMessageIDs: Set(removedMessageIDs))
        noticesBySessionID[sessionID] = notice
    }

    /// The card's conversation changed. A new last message (a voice follow-up, a phone or CLI message, an answer)
    /// means the daemon would refuse the undo, so the row goes.
    func conversationChanged(sessionID: String, messages: [PickySessionMessage]) {
        guard let anchor = anchorsBySessionID[sessionID], !anchor.stillHolds(for: messages) else { return }
        dismiss(sessionID: sessionID)
    }

    func dismiss(sessionID: String) {
        anchorsBySessionID[sessionID] = nil
        guard noticesBySessionID[sessionID] != nil else { return }
        noticesBySessionID[sessionID] = nil
    }
}
