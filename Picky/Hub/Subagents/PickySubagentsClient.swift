//
//  PickySubagentsClient.swift
//  Picky
//
//  Sends the subagent role commands to picky-agentd and waits for the matching
//  `subagentsResult`. The primary daemon owns the roles; every answer carries
//  the whole state, so the caller replaces what it shows instead of patching it.
//

import Foundation

enum PickySubagentsClient {
    enum Failure: Error, Equatable {
        /// The daemon refused the change. `code` says why when it is one this app knows.
        case refused(code: PickySubagentRoleErrorCode?, message: String)
        case timedOut
        case disconnected
        case failed(String)
    }

    static func load(client: any PickyAgentClient) async -> Result<PickySubagentsState, Failure> {
        await request(.getSubagents(), client: client)
    }

    static func setEnabled(_ enabled: Bool, client: any PickyAgentClient) async -> Result<PickySubagentsState, Failure> {
        await request(.setSubagentsEnabled(enabled), client: client)
    }

    static func save(_ draft: PickySubagentRoleDraft, client: any PickyAgentClient) async -> Result<PickySubagentsState, Failure> {
        await request(
            .saveSubagentRole(
                name: draft.name, originalName: draft.originalName, description: draft.sendsDescription ? draft.description : nil,
                tier: draft.tier, prompt: draft.prompt
            ),
            client: client
        )
    }

    static func delete(name: String, client: any PickyAgentClient) async -> Result<PickySubagentsState, Failure> {
        await request(.deleteSubagentRole(name: name), client: client)
    }

    static func restore(name: String, client: any PickyAgentClient) async -> Result<PickySubagentsState, Failure> {
        await request(.restoreSubagentRole(name: name), client: client)
    }

    /// Sends one command and waits for the `subagentsResult` that answers it.
    private static func request(
        _ command: PickyCommandEnvelope,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64 = 30_000_000_000
    ) async -> Result<PickySubagentsState, Failure> {
        // Subscribe before sending so a fast reply cannot be missed.
        let stream = client.events
        let commandID = command.id
        do {
            try await client.send(command)
            let state = try await withThrowingTaskGroup(of: PickySubagentsState.self) { group in
                defer { group.cancelAll() }
                group.addTask {
                    for await clientEvent in stream {
                        switch clientEvent {
                        case .protocolEvent(let envelope):
                            guard case .subagentsResult(let result) = envelope.event, result.commandId == commandID else { continue }
                            guard result.ok, let state = result.state else {
                                throw Failure.refused(code: result.errorCode, message: result.errorMessage ?? "Subagent roles could not be saved.")
                            }
                            return state
                        case .disconnected:
                            throw Failure.disconnected
                        case .connected, .sessionProjectionBootstrapCompletion, .recoverableError:
                            continue
                        }
                    }
                    throw Failure.disconnected
                }
                group.addTask {
                    try await Task.sleep(nanoseconds: timeoutNanoseconds)
                    try Task.checkCancellation()
                    throw Failure.timedOut
                }
                guard let state = try await group.next() else { throw Failure.disconnected }
                return state
            }
            return .success(state)
        } catch let error as Failure {
            return .failure(error)
        } catch {
            return .failure(.failed(error.localizedDescription))
        }
    }
}
