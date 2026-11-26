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

    @Test func agentActivityScopeStartsAfterTheSummaryBeforeItAndIgnoresSlashCommands() {
        let afterSummary = [
            message("u1", .userText, at: 0), message("a1", .agentActivity, at: 0.9),
            message("c1", .commandReceipt, at: 1), message("a2", .agentActivity, at: 3),
        ]
        #expect(
            PickyToolHistoryScopePolicy.agentActivity(messageID: "a2", messages: afterSummary)
                == .dateRange(start: Date(timeIntervalSince1970: 0.9), end: Date(timeIntervalSince1970: 3))
        )
        let midTurnCommand = [message("u1", .userText, at: 0), message("c1", .commandReceipt, at: 2), message("a1", .agentActivity, at: 4)]
        #expect(
            PickyToolHistoryScopePolicy.agentActivity(messageID: "a1", messages: midTurnCommand)
                == .dateRange(start: Date(timeIntervalSince1970: 0), end: Date(timeIntervalSince1970: 4))
        )
        #expect(PickyToolHistoryScopePolicy.currentTurn(messages: midTurnCommand) == .dateRange(start: Date(timeIntervalSince1970: 0), end: nil),
                "A slash command does not narrow the current turn the history window opens")
    }

    @Test func unknownOrNonActivityMessageFallsBackToTheWholeSession() {
        let messages = [message("u1", .userText, at: 10), message("a1", .agentActivity, at: 20)]
        #expect(PickyToolHistoryScopePolicy.agentActivity(messageID: "missing", messages: messages) == .session)
        #expect(PickyToolHistoryScopePolicy.agentActivity(messageID: "u1", messages: messages) == .session)
    }
}
