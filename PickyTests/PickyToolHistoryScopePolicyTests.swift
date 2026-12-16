//
//  PickyToolHistoryScopePolicyTests.swift
//  PickyTests
//
//  Which slice of tool history the conversation card's "open history" affordances show.
//

import Foundation
import Testing
@testable import Picky

struct PickyToolHistoryScopePolicyTests {
    private func message(_ id: String, _ kind: PickySessionMessageKind, at seconds: TimeInterval) -> PickySessionMessage {
        PickySessionMessage(
            id: id, kind: kind, createdAt: Date(timeIntervalSince1970: seconds), originatedBy: nil,
            text: nil, question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil
        )
    }

    private func range(_ start: TimeInterval, _ end: TimeInterval) -> PickyToolHistoryScope {
        .dateRange(start: Date(timeIntervalSince1970: start), end: Date(timeIntervalSince1970: end))
    }

    @Test func currentTurnStartsAtTheLatestUserRequest() {
        let messages = [message("u1", .userText, at: 10), message("a1", .agentActivity, at: 20), message("u2", .userText, at: 30)]
        #expect(PickyToolHistoryScopePolicy.currentTurn(messages: messages) == .dateRange(start: Date(timeIntervalSince1970: 30), end: nil))
    }

    @Test func agentActivityScopeSpansFromThePrecedingRequestToTheActivityBlock() {
        let messages = [
            message("u1", .userText, at: 10), message("a1", .agentActivity, at: 20),
            message("u2", .userText, at: 30), message("a2", .agentActivity, at: 40),
        ]
        #expect(
            PickyToolHistoryScopePolicy.agentActivity(messageID: "a1", messages: messages)
                == .dateRange(start: Date(timeIntervalSince1970: 10), end: Date(timeIntervalSince1970: 20))
        )
        #expect(
            PickyToolHistoryScopePolicy.agentActivity(messageID: "a2", messages: messages)
                == .dateRange(start: Date(timeIntervalSince1970: 30), end: Date(timeIntervalSince1970: 40))
        )
    }

    /// A question, a finished background job, or a subagent result wakes the Pickle
    /// for another block inside the same turn. Each block's id opens the whole turn,
    /// from its request to its last block, the range the chip times and counts.
    @Test func agentActivityScopeCoversEveryBlockOfItsTurn() {
        let messages = [
            message("u0", .userText, at: 0), message("a0", .agentActivity, at: 5),
            message("u1", .userText, at: 100), message("a1", .agentActivity, at: 714),
            message("q1", .agentQuestion, at: 714), message("a2", .agentActivity, at: 1_378),
            message("s1", .system, at: 1_872), message("a3", .agentActivity, at: 1_932),
            message("u2", .userText, at: 2_000),
        ]
        let turn = range(100, 1_932)
        for id in ["a1", "a2", "a3"] {
            #expect(PickyToolHistoryScopePolicy.agentActivity(messageID: id, messages: messages) == turn, "\(id)")
        }
        #expect(PickyToolHistoryScopePolicy.agentActivity(messageID: "a0", messages: messages) == range(0, 5))
        #expect(PickyToolHistoryScopePolicy.activityTurns(messages: messages).map(\.elapsedSeconds) == [5, 1_832])
    }

    @Test func agentActivityScopeStartsAtACommandAfterASummaryAndIgnoresSlashCommandsMidRequest() {
        let afterSummary = [
            message("u1", .userText, at: 0), message("a1", .agentActivity, at: 0.9),
            message("c1", .commandReceipt, at: 1), message("a2", .agentActivity, at: 3),
        ]
        #expect(
            PickyToolHistoryScopePolicy.agentActivity(messageID: "a2", messages: afterSummary)
                == .dateRange(start: Date(timeIntervalSince1970: 1), end: Date(timeIntervalSince1970: 3))
        )
        let midTurnCommand = [message("u1", .userText, at: 0), message("c1", .commandReceipt, at: 2), message("a1", .agentActivity, at: 4)]
        #expect(
            PickyToolHistoryScopePolicy.agentActivity(messageID: "a1", messages: midTurnCommand)
                == .dateRange(start: Date(timeIntervalSince1970: 0), end: Date(timeIntervalSince1970: 4))
        )
        #expect(PickyToolHistoryScopePolicy.currentTurn(messages: midTurnCommand) == .dateRange(start: Date(timeIntervalSince1970: 0), end: nil),
                "A slash command does not narrow the current turn the history window opens")
    }

    @Test func activityBeforeTheFirstRequestHasNoStart() {
        let messages = [message("a0", .agentActivity, at: 3), message("u1", .userText, at: 10)]
        let turns = PickyToolHistoryScopePolicy.activityTurns(messages: messages)
        #expect(turns.map(\.scope) == [.dateRange(start: nil, end: Date(timeIntervalSince1970: 3))])
        #expect(turns.first?.elapsedSeconds == nil)
    }

    @Test func unknownOrNonActivityMessageFallsBackToTheWholeSession() {
        let messages = [message("u1", .userText, at: 10), message("a1", .agentActivity, at: 20)]
        #expect(PickyToolHistoryScopePolicy.agentActivity(messageID: "missing", messages: messages) == .session)
        #expect(PickyToolHistoryScopePolicy.agentActivity(messageID: "u1", messages: messages) == .session)
    }
}
