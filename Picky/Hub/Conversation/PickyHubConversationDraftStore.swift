//
//  PickyHubConversationDraftStore.swift
//  Picky
//
//  The unsent message in the Hub conversation. It outlives the composer view
//  because setup can replace the whole page after a blocked send, and the text
//  the user wrote must still be there when they come back. It is transient on
//  purpose: never persisted, never written per keystroke to settings. Only the
//  composer observes it, so typing re-renders the composer and nothing above it.
//

import Combine
import Foundation

@MainActor
final class PickyHubConversationDraftStore: ObservableObject {
    @Published var text = ""

    /// Sends the draft through `send`. A refused send keeps the draft whole. A
    /// successful one clears it only if the user has not typed since, so words
    /// written while the reply was pending are not thrown away.
    /// - Returns: Whether the message was sent.
    @discardableResult
    func submit(using send: (String) async -> Bool) async -> Bool {
        let message = text
        guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        guard await send(message) else { return false }
        if text == message { text = "" }
        return true
    }
}
