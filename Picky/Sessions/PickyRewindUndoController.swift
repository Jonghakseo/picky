//
//  PickyRewindUndoController.swift
//  Picky
//
//  The "N messages rewound · Undo rewind" row above a card's input box. It exists from the daemon's
//  `sessionRewound` (when it says an undo is possible) until the user undoes, sends something, or rewinds
//  again. The daemon is the authority: it refuses an undo that is no longer possible, and the row then goes away.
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

    func notice(for sessionID: String) -> PickyRewindUndoNotice? {
        noticesBySessionID[sessionID]
    }

    func noticePublisher(for sessionID: String) -> AnyPublisher<PickyRewindUndoNotice?, Never> {
        $noticesBySessionID
            .map { $0[sessionID] }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    func show(_ notice: PickyRewindUndoNotice, sessionID: String) {
        noticesBySessionID[sessionID] = notice
    }

    func dismiss(sessionID: String) {
        guard noticesBySessionID[sessionID] != nil else { return }
        noticesBySessionID[sessionID] = nil
    }
}
