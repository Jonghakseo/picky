//
//  PickySessionDisclosureState.swift
//  Picky
//
//  Owns the per-session TODO plan and subagent invocation expand/collapse choices.
//  The choices outlive Conversation Card teardown while the HUD is closed, so the
//  session view model holds one value of this type. Pure state: no effects.
//

import Foundation

struct PickySessionDisclosureState: Equatable {
    private(set) var todoProgressBySessionID: [String: Bool] = [:]
    private(set) var subagentInvocationsBySessionID: [String: [String: Bool]] = [:]

    func isTodoProgressExpanded(sessionID: String, isComplete: Bool) -> Bool {
        PickyTodoProgressExpansionPolicy.isExpanded(
            savedValue: todoProgressBySessionID[sessionID],
            isComplete: isComplete
        )
    }

    mutating func setTodoProgressExpanded(_ isExpanded: Bool, sessionID: String) {
        todoProgressBySessionID[sessionID] = isExpanded
    }

    func isSubagentInvocationExpanded(invocationID: String, sessionID: String, isComplete: Bool) -> Bool {
        PickySubagentInvocationExpansionPolicy.isExpanded(
            savedValue: subagentInvocationsBySessionID[sessionID]?[invocationID],
            isComplete: isComplete
        )
    }

    mutating func setSubagentInvocationExpanded(_ isExpanded: Bool, invocationID: String, sessionID: String) {
        subagentInvocationsBySessionID[sessionID, default: [:]][invocationID] = isExpanded
    }

    mutating func forget(sessionID: String) {
        todoProgressBySessionID.removeValue(forKey: sessionID)
        subagentInvocationsBySessionID.removeValue(forKey: sessionID)
    }

    mutating func prune(knownSessionIDs: Set<String>) {
        todoProgressBySessionID = todoProgressBySessionID.filter { knownSessionIDs.contains($0.key) }
        subagentInvocationsBySessionID = subagentInvocationsBySessionID.filter { knownSessionIDs.contains($0.key) }
    }

    /// Drops the saved choice when the TODO state disappears or restarts after
    /// completion, and collapses the plan once on the incomplete-to-complete edge.
    mutating func reconcileTodoProgress(
        sessionID: String,
        previousState: PickyTodoState?,
        currentState: PickyTodoState?
    ) {
        guard let currentPresentation = PickyTodoProgressPresentation(state: currentState) else {
            todoProgressBySessionID.removeValue(forKey: sessionID)
            return
        }

        let previousIsComplete = PickyTodoProgressPresentation(state: previousState)?.isComplete
        let isTransitioningToIncomplete = previousIsComplete == true && !currentPresentation.isComplete

        if isTransitioningToIncomplete {
            todoProgressBySessionID.removeValue(forKey: sessionID)
        }

        guard PickyTodoProgressExpansionPolicy.shouldCollapse(
            previousIsComplete: previousIsComplete,
            currentIsComplete: currentPresentation.isComplete
        ) else { return }
        setTodoProgressExpanded(false, sessionID: sessionID)
    }

    /// Same edge rules per invocation: forget the choice when a finished
    /// invocation runs again, and collapse it once when it finishes.
    mutating func reconcileSubagentInvocations(
        sessionID: String,
        messages: [PickySessionMessage],
        previousRuns: [PickySubagentRun],
        currentRuns: [PickySubagentRun]
    ) {
        let invocations = messages.compactMap { message -> (PickySubagentInvocation, Date)? in
            guard message.kind == .subagentInvocation, let invocation = message.subagentInvocation else { return nil }
            return (invocation, message.createdAt)
        }
        guard !invocations.isEmpty else {
            subagentInvocationsBySessionID.removeValue(forKey: sessionID)
            return
        }
        for (invocation, createdAt) in invocations {
            let previousIsComplete = PickySubagentInvocationPresentation(
                invocation: invocation,
                runs: previousRuns,
                createdAt: createdAt
            )?.isComplete
            guard let current = PickySubagentInvocationPresentation(
                invocation: invocation,
                runs: currentRuns,
                createdAt: createdAt
            ) else { continue }
            if previousIsComplete == true && !current.isComplete {
                subagentInvocationsBySessionID[sessionID]?[invocation.invocationId] = nil
            }
            if PickySubagentInvocationExpansionPolicy.shouldCollapse(
                previousIsComplete: previousIsComplete,
                currentIsComplete: current.isComplete
            ) {
                setSubagentInvocationExpanded(false, invocationID: invocation.invocationId, sessionID: sessionID)
            }
        }
    }
}
