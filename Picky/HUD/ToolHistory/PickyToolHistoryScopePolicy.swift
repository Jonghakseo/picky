//
//  PickyToolHistoryScopePolicy.swift
//  Picky
//

import Foundation

/// Which slice of a Pickle's tool history a conversation affordance opens.
enum PickyToolHistoryScopePolicy {
    /// Everything since the user's latest request.
    static func currentTurn(messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        .dateRange(start: messages.last(where: startsTurn)?.createdAt, end: nil)
    }

    /// One activity block: from the request before it up to the block itself.
    /// An unknown message id falls back to the whole session.
    static func agentActivity(messageID: String, messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        guard let index = messages.firstIndex(where: { $0.id == messageID && $0.kind == .agentActivity }) else { return .session }
        let priorRequest = messages.prefix(index).last(where: startsTurn)
        return .dateRange(start: priorRequest?.createdAt, end: messages[index].createdAt)
    }

    /// A turn starts at a typed request or a slash command, as the conversation card groups it.
    private static func startsTurn(_ message: PickySessionMessage) -> Bool {
        message.kind == .userText || message.kind == .commandReceipt
    }
}
