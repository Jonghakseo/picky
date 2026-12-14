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
    /// The message the next send replies to: a message's Reply sets it, the composer shows it and sends it.
    @Published var replyTo: PickyReplyReference?
    /// Bumps when something outside the composer asks for the field to take focus, such as an example request.
    @Published private(set) var focusRequest = 0
    private var focusIsPending = false

    /// Puts an example request in the field for the user to send. Never sends it. Words the
    /// user already wrote stay: the example goes on its own line after them, and an example
    /// that is already in the draft is not added twice.
    func insertExample(_ example: String) {
        let example = example.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !example.isEmpty else { return }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            text = example
        } else if !text.contains(example) {
            text += text.hasSuffix("\n") ? example : "\n" + example
        }
        focusIsPending = true
        focusRequest &+= 1
    }

    /// Quotes `reply` above the field and asks for focus, so the person writes the reply next.
    func reply(to reply: PickyReplyReference) {
        replyTo = reply
        focusIsPending = true
        focusRequest &+= 1
    }

    /// True once per request. A composer that mounts after the request still sees it.
    func consumeFocusRequest() -> Bool {
        defer { focusIsPending = false }
        return focusIsPending
    }

    /// Sends the draft through `send`. A refused send keeps the draft whole. A
    /// successful one clears it only if the user has not typed since, so words
    /// written while the reply was pending are not thrown away.
    /// - Returns: Whether the message was sent.
    @discardableResult
    func submit(using send: (String) async -> Bool) async -> Bool {
        await submit(replying: { message, _ in await send(message) })
    }

    /// `submit(using:)` that also hands over the reply; a sent message clears the reply it carried.
    @discardableResult
    func submit(replying send: (String, PickyReplyReference?) async -> Bool) async -> Bool {
        let message = text
        let reply = replyTo
        guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        guard await send(message, reply) else { return false }
        if text == message { text = "" }
        if replyTo == reply { replyTo = nil }
        return true
    }
}
