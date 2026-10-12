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

    /// One activity block: from the request before it up to the block itself.
    /// An unknown message id falls back to the whole session.
    static func agentActivity(messageID: String, messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        guard let index = messages.firstIndex(where: { $0.id == messageID && $0.kind == .agentActivity }) else { return .session }
        let priorUserText = messages.prefix(index).last(where: { $0.kind == .userText })
        return .dateRange(start: priorUserText?.createdAt, end: messages[index].createdAt)
    }
}
