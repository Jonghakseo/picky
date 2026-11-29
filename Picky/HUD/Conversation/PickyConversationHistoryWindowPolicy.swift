//
//  PickyConversationHistoryWindowPolicy.swift
//  Picky
//
//  Pure policy for how much conversation history the Pickle card renders.
//  The card shows the newest user turns, at most `baseTurnCount` of them and
//  at most `messageBudget` messages, taking whole turns; only a newest turn
//  that alone exceeds the budget is cut inside. The "load earlier" pill walks
//  backwards by the same rule, `loadMoreTurnStep` turns at a time, by pinning
//  an absolute anchor (the oldest visible message id, usually a `userText`).
//  Because the anchor is an absolute message id, newly streamed turns never
//  push already-expanded history back out of view.
//
//  The list pins the window it showed when the Pickle opened (see
//  `pinnedAnchorID`), so the base window only trims history on the next open.
//  Trimming while the card is open moved every turn up the moment a new
//  request crossed the base-window limit.
//
//  The message budget also bounds the rows the list builds: the list is an
//  eager `VStack`, and one dynamic-workflow request can carry 200 messages
//  (2026-11-29: 5 requests, 495 messages, none hidden by the turn count).
//  Across 599 Pickles the newest five requests held at most 135 messages for
//  99% of them, so the budget only trims runaway requests.
//

import Foundation

enum PickyConversationHistoryWindowPolicy {
    /// How many of the newest user turns a freshly opened card renders. The
    /// daemon no longer trims the journal for the app: a projection snapshot
    /// carries the whole message list, so this window is purely a render
    /// decision and "Load more" walks backwards through what already arrived.
    static let baseTurnCount = 5
    static let loadMoreTurnStep = 5
    /// Most messages one window (the default one or one load-more step) adds.
    static let messageBudget = 150

    /// What the load-earlier pill reveals next.
    enum LoadMore: Equatable {
        /// Whole earlier turns: `count` of them, `hidden` turns hidden in all.
        case turns(count: Int, hidden: Int)
        /// The rest of a turn the window cut inside, `count` messages of it.
        case messages(count: Int)
    }

    /// Index of the first message to render, or nil when every message is visible
    /// (the window reaches the first user turn, or no `userText` at all).
    /// An anchor that no longer resolves in `messages` (session switch,
    /// compaction rewrite) safely falls back to the base window.
    static func visibleStartIndex(
        messages: [PickySessionMessage],
        expandedAnchorID: String?
    ) -> Int? {
        let userIndices = userTextIndices(messages)
        guard let firstUserIndex = userIndices.first else { return nil }
        let baseStart = windowStart(userIndices: userIndices, end: messages.count, turnLimit: baseTurnCount)
        let start: Int
        if let anchorID = expandedAnchorID,
           let anchorIndex = messages.firstIndex(where: { $0.id == anchorID }),
           anchorIndex < baseStart {
            start = anchorIndex
        } else {
            start = baseStart
        }
        return start <= firstUserIndex ? nil : start
    }

    /// Number of user turns whose request is hidden above the current window,
    /// including a turn the window cut inside. Drives the top marker.
    static func hiddenTurnCount(
        messages: [PickySessionMessage],
        expandedAnchorID: String?
    ) -> Int {
        guard let start = visibleStartIndex(messages: messages, expandedAnchorID: expandedAnchorID) else {
            return 0
        }
        return messages[..<start].filter { $0.kind == .userText }.count
    }

    /// What the next tap on the load-earlier pill reveals, or nil when nothing
    /// is hidden.
    static func nextLoad(
        messages: [PickySessionMessage],
        expandedAnchorID: String?
    ) -> LoadMore? {
        guard let start = visibleStartIndex(messages: messages, expandedAnchorID: expandedAnchorID) else {
            return nil
        }
        let newStart = loadMoreStart(messages: messages, start: start)
        guard newStart < start else { return nil }
        if messages[start].kind != .userText || messages[newStart].kind != .userText {
            return .messages(count: start - newStart)
        }
        let hidden = messages[..<start].filter { $0.kind == .userText }.count
        let count = messages[newStart..<start].filter { $0.kind == .userText }.count
        return .turns(count: count, hidden: hidden)
    }

    /// Whether the top row (the load-earlier pill, or the beginning-of-conversation
    /// marker in its place) is shown. A short conversation starts right at its
    /// first message, so the marker would only repeat that. The row appears once
    /// the window holds `baseTurnCount` user turns: below that nothing can be
    /// hidden by the turn count, so the pill can never pop in above rows already
    /// on screen because of a snapshot, a reconnect, or load-more. A window the
    /// message budget trimmed has hidden turns from the moment it opens.
    static func showsTopMarker(hiddenTurns: Int, visibleMessages: [PickySessionMessage]) -> Bool {
        if hiddenTurns > 0 { return true }
        return visibleMessages.lazy.filter { $0.kind == .userText }.count >= baseTurnCount
    }

    /// Anchor that keeps the currently shown window in place while the Pickle
    /// stays open. A valid anchor (a message still present in `messages`) is
    /// kept; otherwise it pins to the first message of the default window,
    /// which is exactly what is rendered right now, so pinning never moves rows.
    /// Returns nil only when there is no `userText` to pin to yet.
    static func pinnedAnchorID(
        messages: [PickySessionMessage],
        currentAnchorID: String?
    ) -> String? {
        if let currentAnchorID,
           messages.contains(where: { $0.id == currentAnchorID }) {
            return currentAnchorID
        }
        let userIndices = userTextIndices(messages)
        guard !userIndices.isEmpty else { return nil }
        let start = windowStart(userIndices: userIndices, end: messages.count, turnLimit: baseTurnCount)
        return messages[start].id
    }

    /// Anchor id after expanding the window one step further into the past.
    /// Returns the existing anchor unchanged when nothing is hidden.
    static func anchorIDAfterLoadingMore(
        messages: [PickySessionMessage],
        expandedAnchorID: String?
    ) -> String? {
        guard let start = visibleStartIndex(messages: messages, expandedAnchorID: expandedAnchorID) else {
            return expandedAnchorID
        }
        let newStart = loadMoreStart(messages: messages, start: start)
        guard newStart < start else { return expandedAnchorID }
        return messages[newStart].id
    }

    private static func userTextIndices(_ messages: [PickySessionMessage]) -> [Int] {
        messages.indices.filter { messages[$0].kind == .userText }
    }

    /// Start of the window that ends right before `end`: whole turns, newest
    /// first, until `turnLimit` turns or `messageBudget` messages. When the
    /// first turn alone exceeds the budget, its newest `messageBudget`
    /// messages. `end` is a turn boundary (a `userText` index or the end).
    private static func windowStart(userIndices: [Int], end: Int, turnLimit: Int) -> Int {
        var start = end
        var turns = 0
        for userIndex in userIndices.reversed() where userIndex < end {
            guard turns < turnLimit else { break }
            if end - userIndex > messageBudget {
                return turns == 0 ? end - messageBudget : start
            }
            start = userIndex
            turns += 1
        }
        return start
    }

    /// Start after one load-more step from `start`. A window cut inside a
    /// turn first reveals the rest of that turn, `messageBudget` at a time.
    private static func loadMoreStart(messages: [PickySessionMessage], start: Int) -> Int {
        let userIndices = userTextIndices(messages)
        if messages[start].kind != .userText,
           let turnStart = userIndices.last(where: { $0 < start }) {
            return max(turnStart, start - messageBudget)
        }
        return windowStart(userIndices: userIndices, end: start, turnLimit: loadMoreTurnStep)
    }
}
