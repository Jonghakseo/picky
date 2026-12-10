//
//  PickyReviewSending.swift
//  Picky
//
//  What the review window's send bar shows, and the overall note the send sheet edits.
//

import Combine
import Foundation

/// The one row under the viewer: what will be sent, or how to start, and the one action.
struct PickyReviewSendBarPresentation: Equatable {
    enum Status: Equatable {
        /// Nothing to send yet: how to comment on a line.
        case hint
        /// What a send would deliver, such as "2 comments + overall comment".
        case summary(String)
        /// The last send failed and something is still pending. Stays after the sheet is closed, until the next send or
        /// until nothing is left to send.
        case failed(String)
    }

    enum Action: Equatable {
        /// The send control, which opens the send sheet. Off while a send is on its way.
        case send(isEnabled: Bool)
        /// A quiet text button that opens the send sheet to write an overall comment.
        case writeOverallComment
    }

    let status: Status
    let action: Action

    static func make(pendingCount: Int, hasOverallComment: Bool, sendState: PickyReviewStore.SendState) -> Self {
        let hasContent = pendingCount > 0 || hasOverallComment
        guard hasContent else { return Self(status: .hint, action: .writeOverallComment) }
        let status: Status = if case .failed(let message) = sendState {
            .failed(message)
        } else {
            .summary(PickyReviewPromptBuilder.summary(pendingCount: pendingCount, hasOverallComment: hasOverallComment))
        }
        return Self(status: status, action: .send(isEnabled: sendState != .sending))
    }
}

extension PickyReviewStore {
    /// Whether a send would go out with this overall note, for the send sheet whose note reaches the store a moment later.
    func canSend(overallComment note: String) -> Bool {
        (pendingCommentCount > 0 || !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) && sendState != .sending
    }

    /// The message a send would deliver; `overallComment` is the note the send sheet holds before the store has it.
    func pendingMessage(overallComment note: String? = nil) -> String? {
        PickyReviewPromptBuilder.message(
            scopeDescription: scopeDescription(scope),
            scope: scope,
            comments: comments,
            overallComment: note ?? overallComment,
            shortHash: shortHash
        )
    }
}

/// The overall note while the send sheet is open. Keystrokes stay here, so only the sheet redraws; the store, which the
/// whole review window observes and which saves the draft, gets the text once typing pauses, when the sheet closes, and
/// before a send. A note the store changes by itself (cleared after delivery) comes back here unless newer typing is still
/// on its way to the store, which then keeps it pending as the store does for a note reworded during a send.
@MainActor
final class PickyReviewOverallNoteEditor: ObservableObject {
    @Published var text: String {
        didSet { if text != oldValue { schedulePush() } }
    }

    static let pushDelay: Duration = .milliseconds(300)

    private let store: PickyReviewStore
    /// The note both sides last agreed on.
    private var synced: String
    private var pushTask: Task<Void, Never>?
    private var storeChanges: AnyCancellable?

    init(store: PickyReviewStore) {
        self.store = store
        text = store.overallComment
        synced = store.overallComment
        storeChanges = store.$overallComment
            .dropFirst()
            .sink { [weak self] value in self?.storeChanged(to: value) }
        // Quitting or closing the window saves the draft; typing still waiting on the push goes with it.
        store.flushOverallNoteEditor = { [weak self] in self?.push() }
    }

    var canSend: Bool { store.canSend(overallComment: text) }

    /// The message the Pickle receives, with the note as written now.
    var message: String? { store.pendingMessage(overallComment: text) }

    /// Hands the note to the store now. Called when the sheet closes.
    func push() {
        pushTask?.cancel()
        pushTask = nil
        guard text != synced else { return }
        synced = text
        if store.overallComment != text { store.overallComment = text }
    }

    func send() async {
        push()
        await store.send()
    }

    private func schedulePush() {
        pushTask?.cancel()
        pushTask = Task { [weak self] in
            try? await Task.sleep(for: Self.pushDelay)
            guard !Task.isCancelled else { return }
            self?.push()
        }
    }

    private func storeChanged(to value: String) {
        guard value != synced else { return }
        let hasUnpushedTyping = text != synced
        synced = value
        // Typing the store has not seen yet wins; the pending push writes it.
        guard !hasUnpushedTyping else { return }
        text = value
        // Setting the text scheduled a push of what the store already holds.
        pushTask?.cancel()
        pushTask = nil
    }
}
