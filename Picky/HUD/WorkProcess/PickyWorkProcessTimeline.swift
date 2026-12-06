//
//  PickyWorkProcessTimeline.swift
//  Picky
//
//  What the work process panel lists for the current request: the model's
//  thinking blocks and the tool calls between them, in the order they
//  happened. Pure so the order, the live block, and the folding rule can be
//  tested without a view. Design: references/thinking-panel in the
//  picky-swift-ui-mockup skill.
//

import Foundation

struct PickyWorkProcessThought: Equatable, Identifiable {
    let id: String
    let text: String
    let at: Date
    /// The block the model is still writing: the newest item of a running request
    /// while the Pickle is neither writing its reply nor preparing a tool call.
    var isLive = false
}

/// Consecutive tool calls with no thinking between them.
struct PickyWorkProcessToolRun: Equatable, Identifiable {
    let entries: [PickyToolHistoryEntry]
    var id: String { entries.first?.id ?? "" }
}

enum PickyWorkProcessItem: Equatable, Identifiable {
    case thought(PickyWorkProcessThought)
    case tools(PickyWorkProcessToolRun)

    var id: String {
        switch self {
        case .thought(let thought): "thought:\(thought.id)"
        case .tools(let run): "tools:\(run.id)"
        }
    }
}

struct PickyWorkProcessTimeline: Equatable {
    var items: [PickyWorkProcessItem] = []
    var thoughtCount: Int {
        items.reduce(0) { count, item in if case .thought = item { count + 1 } else { count } }
    }
    var toolCount: Int {
        items.reduce(0) { count, item in if case .tools(let run) = item { count + run.entries.count } else { count } }
    }
    var isEmpty: Bool { items.isEmpty }
}

enum PickyWorkProcessTimelinePolicy {
    /// What one pass reads of the Pickle.
    struct Input {
        var messages: [PickySessionMessage]
        var entries: [PickyToolHistoryEntry]
        var isRunning: Bool
        var isWritingReply: Bool
        var isPreparingToolCall: Bool
        /// Thinking blocks seen earlier in the same request. The daemon drops thinking
        /// messages when a request ends, so an open panel keeps what it already showed.
        var retainedThoughts: [PickyWorkProcessThought] = []
    }

    /// Where the current request starts; the same boundary the tool history uses for it.
    static func requestStart(messages: [PickySessionMessage]) -> Date? {
        messages.last(where: { $0.kind == .userText })?.createdAt
    }

    /// Thinking messages of the current request, with their text.
    static func thoughts(messages: [PickySessionMessage]) -> [PickyWorkProcessThought] {
        let start = requestStart(messages: messages)
        return messages.compactMap { message in
            guard message.kind == .agentThinking,
                  start.map({ message.createdAt >= $0 }) ?? true,
                  let text = message.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty
            else { return nil }
            return PickyWorkProcessThought(id: message.id, text: text, at: message.createdAt)
        }
    }

    /// `entries` must already be the current request's calls (`PickyToolHistoryScopePolicy.currentTurn`).
    static func timeline(_ input: Input) -> PickyWorkProcessTimeline {
        let current = thoughts(messages: input.messages)
        let currentIDs = Set(current.map(\.id))
        let thoughts = input.retainedThoughts.filter { !currentIDs.contains($0.id) } + current
        // A thinking block comes before the tool call it led to, so a tie puts the thought first.
        enum Event { case thought(PickyWorkProcessThought), tool(PickyToolHistoryEntry) }
        let events: [(at: Date, rank: Int, order: Int, event: Event)] =
            thoughts.enumerated().map { ($1.at, 0, $0, .thought($1)) }
            + input.entries.enumerated().map { ($1.startedAt ?? .distantFuture, 1, $0, .tool($1)) }
        let sorted = events.sorted { ($0.at, $0.rank, $0.order) < ($1.at, $1.rank, $1.order) }

        var items: [PickyWorkProcessItem] = []
        var run: [PickyToolHistoryEntry] = []
        for event in sorted.map(\.event) {
            switch event {
            case .tool(let entry):
                run.append(entry)
            case .thought(let thought):
                if !run.isEmpty { items.append(.tools(PickyWorkProcessToolRun(entries: run))) }
                run = []
                items.append(.thought(thought))
            }
        }
        if !run.isEmpty { items.append(.tools(PickyWorkProcessToolRun(entries: run))) }

        if input.isRunning, !input.isWritingReply, !input.isPreparingToolCall,
           case .thought(var last)? = items.last {
            last.isLive = true
            items[items.count - 1] = .thought(last)
        }
        return PickyWorkProcessTimeline(items: items)
    }

    /// How a run reads while folded: runs of more than three calls show their first two and
    /// a count. A running call is never folded away; it stays as the run's last line.
    struct FoldedRun: Equatable {
        let leading: [PickyToolHistoryEntry]
        let hiddenCount: Int
        let running: PickyToolHistoryEntry?
    }

    static func folded(_ run: PickyWorkProcessToolRun, expanded: Bool) -> FoldedRun {
        var body = run.entries
        let running = body.last?.status == .running ? body.removeLast() : nil
        guard !expanded, body.count > 3 else { return FoldedRun(leading: body, hiddenCount: 0, running: running) }
        return FoldedRun(leading: Array(body.prefix(2)), hiddenCount: body.count - 2, running: running)
    }
}
