//
//  PickyMemoryClient.swift
//  Picky
//
//  Asks picky-agentd for the persistent memories and edits them. Every
//  conversation reads the same files, so it sees a change on its next turn.
//

import Foundation

enum PickyMemoryClient {
    enum Failure: Error, Equatable {
        /// agentd refused the change, for example a duplicate title or an entry changed elsewhere.
        case rejected(code: PickyMemoryErrorCode?, detail: String)
        case timedOut
        case disconnected
        case failed(String)
    }

    static func list(client: any PickyAgentClient, timeoutNanoseconds: UInt64 = 30_000_000_000) async -> Result<PickyMemorySnapshot, Failure> {
        await request(PickyCommandEnvelope(type: .listMemories), client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .memoryList(let result) = event, result.commandId == commandID else { return nil }
            guard result.ok, let snapshot = result.snapshot else { throw Failure.failed(result.errorMessage ?? "Memory list failed.") }
            return snapshot
        }
    }

    /// Adds `draft`, or replaces `replacing` with it.
    static func save(_ draft: PickyMemoryDraft, replacing memoryID: String?, client: any PickyAgentClient) async -> Result<PickyMemoryEntry?, Failure> {
        await perform(PickyCommandEnvelope(type: .saveMemory, memoryDraft: draft, memoryId: memoryID), client: client)
    }

    static func delete(memoryID: String, client: any PickyAgentClient) async -> Result<Void, Failure> {
        await perform(PickyCommandEnvelope(type: .deleteMemory, memoryId: memoryID), client: client).map { _ in () }
    }

    /// Replaces the memory's cleanup locks.
    static func setLocks(_ locks: PickyMemoryLocks, memoryID: String, client: any PickyAgentClient) async -> Result<PickyMemoryEntry?, Failure> {
        var command = PickyCommandEnvelope(type: .setMemoryLocks, memoryId: memoryID)
        command.locks = locks
        return await perform(command, client: client)
    }

    private static func perform(
        _ command: PickyCommandEnvelope,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64 = 30_000_000_000
    ) async -> Result<PickyMemoryEntry?, Failure> {
        await request(command, client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .memoryOperationCompleted(let result) = event, result.commandId == commandID else { return nil }
            guard result.ok else {
                throw Failure.rejected(code: result.code, detail: result.errorMessage ?? "Memory change failed.")
            }
            return result.memory
        }
    }

    /// Sends one command and waits for the event whose `match` returns a value.
    static func request<Value: Sendable>(
        _ command: PickyCommandEnvelope,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64,
        match: @escaping @Sendable (PickyEvent, String) throws -> Value?
    ) async -> Result<Value, Failure> {
        // Subscribe before sending so a fast reply cannot be missed.
        let stream = await client.events
        let commandID = command.id
        do {
            try await client.send(command)
            let value = try await withThrowingTaskGroup(of: Value.self) { group in
                defer { group.cancelAll() }
                group.addTask {
                    for await clientEvent in stream {
                        switch clientEvent {
                        case .protocolEvent(let envelope):
                            if let value = try match(envelope.event, commandID) { return value }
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
                guard let value = try await group.next() else { throw Failure.disconnected }
                return value
            }
            return .success(value)
        } catch let error as Failure {
            return .failure(error)
        } catch {
            return .failure(.failed(error.localizedDescription))
        }
    }
}
