//
//  PickyHubConversationReplyTarget.swift
//  Picky
//
//  Finds the reply a navigation request points at. A reply is identified by
//  when it was written, because `PickyMainAgentMessage.id` embeds a per-process
//  hash and cannot be kept across launches. The timestamp survives a JSON round
//  trip only to the millisecond, so matching allows that much slack.
//

import Foundation

enum PickyHubConversationReplyTarget {
    static let timestampTolerance: TimeInterval = 0.001

    /// What the transcript should do about a pending navigation request.
    enum Resolution: Equatable {
        /// No request.
        case none
        /// The transcript has not loaded yet, so the reply may still arrive.
        case waiting
        /// Scroll to this timeline entry.
        case scroll(to: String)
        /// The transcript loaded without that reply (a new session, or it was
        /// trimmed). Show the latest message instead of waiting for ever.
        case showLatest
    }

    static func resolution(
        for date: Date?,
        in items: [PickyMainConversationTimelineItem],
        hasLoadedMessages: Bool
    ) -> Resolution {
        guard let date else { return .none }
        if let id = itemID(for: date, in: items) { return .scroll(to: id) }
        return hasLoadedMessages ? .showLatest : .waiting
    }

    /// The timeline entry of the newest assistant message written at `date`.
    /// Nil while the transcript has not loaded that message yet.
    static func itemID(for date: Date, in items: [PickyMainConversationTimelineItem]) -> String? {
        for item in items.reversed() {
            guard case .message(let message) = item, message.role == .assistant else { continue }
            if abs(message.createdAt.timeIntervalSince(date)) < timestampTolerance { return item.id }
        }
        return nil
    }
}
