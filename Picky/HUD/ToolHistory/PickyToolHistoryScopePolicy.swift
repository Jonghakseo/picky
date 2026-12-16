//
//  PickyToolHistoryScopePolicy.swift
//  Picky
//

import Foundation

/// The work one turn's activity chip reports: every activity block the turn
/// committed, cut over one range. The chip's duration, its call count, its
/// call list, the panel a call opens in, and the tool history window all read
/// this range, so they cannot cover different slices of the turn.
struct PickyActivityTurn: Equatable {
    /// The turn's `agentActivity` messages, oldest first. The chip sits at the last one
    /// (`PickyTurnGrouper.mergeActivitySnapshots`).
    let activityIDs: [String]
    /// Nil before the session's first request; the calls then start with the session.
    let start: Date?
    /// When the turn's last block was committed.
    let end: Date

    var scope: PickyToolHistoryScope { .dateRange(start: start, end: end) }

    /// The chip's "completed in" duration; nil when the range has no start.
    var elapsedSeconds: Int? {
        start.map { max(0, Int(end.timeIntervalSince($0))) }
    }
}

/// Which slice of a Pickle's tool history a conversation affordance opens.
enum PickyToolHistoryScopePolicy {
    /// Everything since the user's latest request.
    static func currentTurn(messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        .dateRange(start: messages.last(where: { $0.kind == .userText })?.createdAt, end: nil)
    }

    /// The calls of the turn holding `messageID`, the slice its activity chip counts.
    /// An unknown or non-activity message id falls back to the whole session.
    static func agentActivity(messageID: String, messages: [PickySessionMessage]) -> PickyToolHistoryScope {
        activityTurns(messages: messages).first { $0.activityIDs.contains(messageID) }?.scope ?? .session
    }

    /// One entry per turn that committed activity, in one pass over `messages`.
    ///
    /// A turn starts at a typed request or a slash command, as the conversation
    /// card groups it, and holds every block committed before the next one: a
    /// question waiting for an answer, a finished background job, or a subagent
    /// result each wake the Pickle for another block without a new request. The
    /// range runs from the turn's start to its last block.
    ///
    /// agentd counts a block from the block before it, not from the turn's start,
    /// so a slash command sent while a request is still running (no block between
    /// the request and the command) leaves the first block counting calls made
    /// before the command. The range then starts at that request, keeping the
    /// count, the list, and the duration on the same calls.
    static func activityTurns(messages: [PickySessionMessage]) -> [PickyActivityTurn] {
        var turns: [PickyActivityTurn] = []
        var boundary: PickySessionMessage?
        // The later of the last request and the last block: where agentd started counting.
        var countingFrom: PickySessionMessage?
        var open: (start: Date?, ids: [String], end: Date)?

        func close() {
            if let open { turns.append(PickyActivityTurn(activityIDs: open.ids, start: open.start, end: open.end)) }
            open = nil
        }

        for message in messages {
            switch message.kind {
            case .userText, .commandReceipt:
                close()
                boundary = message
                if message.kind == .userText { countingFrom = message }
            case .agentActivity:
                if var current = open {
                    current.ids.append(message.id)
                    current.end = message.createdAt
                    open = current
                } else {
                    let start = countingFrom?.kind == .userText ? countingFrom?.createdAt : boundary?.createdAt
                    open = (start, [message.id], message.createdAt)
                }
                countingFrom = message
            default:
                break
            }
        }
        close()
        return turns
    }
}
