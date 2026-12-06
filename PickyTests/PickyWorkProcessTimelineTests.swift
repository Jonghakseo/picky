//
//  PickyWorkProcessTimelineTests.swift
//  PickyTests
//
//  What the work process panel lists: which thinking block reads as live, and
//  how a long run of tool calls folds without hiding the one that is running.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyWorkProcessTimelineTests {
    private static let start = Date(timeIntervalSince1970: 1_800_000_000)

    private func message(_ id: String, _ kind: PickySessionMessageKind, at seconds: TimeInterval, _ text: String) -> PickySessionMessage {
        PickySessionMessage(id: id, kind: kind, createdAt: Self.start.addingTimeInterval(seconds), originatedBy: nil, text: text,
                            question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil)
    }

    private func entry(_ id: String, at seconds: TimeInterval, status: PickyToolHistoryStatus = .succeeded) -> PickyToolHistoryEntry {
        PickyToolHistoryEntry(id: id, index: 0, name: "bash", category: .bash, status: status, durationMs: nil,
                              startedAt: Self.start.addingTimeInterval(seconds), detail: .bash(command: "ls", title: nil))
    }

    private func timeline(running: Bool = true, writing: Bool = false, preparing: Bool = false,
                          entries: [PickyToolHistoryEntry]) -> PickyWorkProcessTimeline {
        PickyWorkProcessTimelinePolicy.timeline(.init(
            messages: [message("u", .userText, at: 0, "Go"), message("t1", .agentThinking, at: 1, "First"),
                       message("t2", .agentThinking, at: 5, "Second")],
            entries: entries, isRunning: running, isWritingReply: writing, isPreparingToolCall: preparing
        ))
    }

    private func liveThoughts(_ timeline: PickyWorkProcessTimeline) -> [String] {
        timeline.items.compactMap { item in
            if case .thought(let thought) = item, thought.isLive { thought.id } else { nil }
        }
    }

    @Test func onlyTheNewestThoughtOfARequestStillThinkingReadsAsLive() {
        #expect(liveThoughts(timeline(entries: [entry("a", at: 2)])) == ["t2"])
        #expect(liveThoughts(timeline(entries: [entry("a", at: 6, status: .running)])).isEmpty, "A call ran after it")
        #expect(liveThoughts(timeline(writing: true, entries: [])).isEmpty, "The reply is being written")
        #expect(liveThoughts(timeline(preparing: true, entries: [])).isEmpty, "A call is being prepared")
        #expect(liveThoughts(timeline(running: false, entries: [])).isEmpty, "The request ended")
    }

    @Test func aLongRunFoldsToTwoCallsAndACountButKeepsTheRunningCall() {
        let run = PickyWorkProcessToolRun(entries: (1...5).map { entry("c\($0)", at: Double($0)) }
            + [entry("live", at: 6, status: .running)])

        let folded = PickyWorkProcessTimelinePolicy.folded(run, expanded: false)
        #expect(folded.leading.map(\.id) == ["c1", "c2"])
        #expect(folded.hiddenCount == 3)
        #expect(folded.running?.id == "live")

        let expanded = PickyWorkProcessTimelinePolicy.folded(run, expanded: true)
        #expect(expanded.leading.map(\.id) == ["c1", "c2", "c3", "c4", "c5"])
        #expect(expanded.hiddenCount == 0)

        let short = PickyWorkProcessToolRun(entries: (1...3).map { entry("s\($0)", at: Double($0)) })
        #expect(PickyWorkProcessTimelinePolicy.folded(short, expanded: false).hiddenCount == 0, "Three calls stay as they are")
    }
}
