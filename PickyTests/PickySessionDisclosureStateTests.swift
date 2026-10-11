//
//  PickySessionDisclosureStateTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickySessionDisclosureStateTests {
    @Test func subagentInvocationCollapsesOnceWhenItFinishesAndKeepsALaterReopen() throws {
        var state = PickySessionDisclosureState()
        let messages = [try invocationMessage(id: "call-1")]
        let running = [run(1, status: .running)]
        let done = [run(1, status: .done)]

        #expect(state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s1", isComplete: false))
        state.reconcileSubagentInvocations(sessionID: "s1", messages: messages, previousRuns: running, currentRuns: done)
        #expect(!state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s1", isComplete: true))

        state.setSubagentInvocationExpanded(true, invocationID: "call-1", sessionID: "s1")
        state.reconcileSubagentInvocations(sessionID: "s1", messages: messages, previousRuns: done, currentRuns: done)
        #expect(state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s1", isComplete: true))
    }

    @Test func subagentInvocationForgetsItsChoiceWhenAFinishedInvocationRunsAgain() throws {
        var state = PickySessionDisclosureState()
        let messages = [try invocationMessage(id: "call-1")]
        state.setSubagentInvocationExpanded(false, invocationID: "call-1", sessionID: "s1")

        state.reconcileSubagentInvocations(
            sessionID: "s1",
            messages: messages,
            previousRuns: [run(1, status: .done)],
            currentRuns: [run(1, status: .running)]
        )

        #expect(state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s1", isComplete: false))
    }

    @Test func subagentChoicesClearWhenTheSessionNoLongerHasInvocations() {
        var state = PickySessionDisclosureState()
        state.setSubagentInvocationExpanded(false, invocationID: "call-1", sessionID: "s1")
        state.setSubagentInvocationExpanded(false, invocationID: "call-1", sessionID: "s2")

        state.reconcileSubagentInvocations(sessionID: "s1", messages: [], previousRuns: [], currentRuns: [])

        #expect(state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s1", isComplete: false))
        #expect(!state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s2", isComplete: false))
    }

    @Test func forgetAndPruneDropChoicesOnlyForTheTargetedSessions() {
        var state = PickySessionDisclosureState()
        for id in ["s1", "s2", "s3"] {
            state.setTodoProgressExpanded(true, sessionID: id)
            state.setSubagentInvocationExpanded(false, invocationID: "call-1", sessionID: id)
        }

        state.forget(sessionID: "s1")
        state.prune(knownSessionIDs: ["s2"])

        #expect(state.isTodoProgressExpanded(sessionID: "s2", isComplete: false))
        #expect(!state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: "s2", isComplete: false))
        for dropped in ["s1", "s3"] {
            #expect(!state.isTodoProgressExpanded(sessionID: dropped, isComplete: false))
            #expect(state.isSubagentInvocationExpanded(invocationID: "call-1", sessionID: dropped, isComplete: false))
        }
    }

    private func invocationMessage(id: String) throws -> PickySessionMessage {
        let json = """
        {"id":"m-\(id)","kind":"subagent_invocation","createdAt":"2026-07-14T01:00:00.000Z",
         "subagentInvocation":{"invocationId":"\(id)","action":"run","planned":[{"agent":"worker","task":"Implement"}]}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
        #expect(message.subagentInvocation?.invocationId == id)
        return message
    }

    private func run(_ id: Int, status: PickySubagentRunStatus) -> PickySubagentRun {
        PickySubagentRun(
            runId: id, agent: "worker", task: "Implement", displayTask: nil, status: status, errorClass: nil,
            startedAt: Date(timeIntervalSince1970: 1_700_000_000), elapsedMs: 1_000, batchId: nil, pipelineId: nil,
            pipelineStepIndex: nil, resultPreview: nil, resultText: nil, model: nil, invocationId: "call-1", lastActivity: nil
        )
    }
}
