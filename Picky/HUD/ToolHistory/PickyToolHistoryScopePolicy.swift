//
//  PickyToolHistoryScopePolicy.swift
//  Picky
//

import Foundation

/// Which slice of a Pickle's tool history a conversation affordance opens.
enum PickyToolHistoryScopePolicy {
    /// Everything since the user's latest request.
    static func currentTurn(messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        .dateRange(start: messages.last(where: { $0.kind == .userText })?.createdAt, end: nil)
    }

    /// One activity block: the calls its summary counts. A summary counts the
    /// calls since the previous summary was written, so the block starts at the
    /// later of the request before it and the summary before it. A slash command
    /// sent mid-turn does not split the block. An unknown message id falls back
    /// to the whole session.
    static func agentActivity(messageID: String, messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        guard let index = messages.firstIndex(where: { $0.id == messageID && $0.kind == .agentActivity }) else { return .session }
        let start = messages.prefix(index).last(where: { $0.kind == .userText || $0.kind == .agentActivity })
        return .dateRange(start: start?.createdAt, end: messages[index].createdAt)
    }
}
