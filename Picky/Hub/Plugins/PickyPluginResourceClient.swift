//
//  PickyPluginResourceClient.swift
//  Picky
//
//  Asks picky-agentd for the extensions and skills Pi loads, and turns one
//  on or off. agentd resolves them with Pi's own package manager and writes
//  the same overrides as `pi config`, so a Pi terminal sees the change too.
//

import Foundation

enum PickyPluginResourceClient {
    enum Failure: Error, Equatable {
        case rejected(code: PickyPluginResourceErrorCode?, detail: String)
        case timedOut
        case disconnected
        case failed(String)
    }

    struct Listing: Equatable {
        let agentDir: String?
        let live: Bool
        let resources: [PickyPluginResource]
        let folder: PickyPluginResourceListEvent.Folder?
    }

    /// `folder` adds the resources that one project folder loads on top of the user's.
    static func list(
        folder: String?,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64 = 30_000_000_000
    ) async -> Result<Listing, Failure> {
        await request(PickyCommandEnvelope(type: .listPluginResources, cwd: folder), client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .pluginResourceList(let result) = event, result.commandId == commandID else { return nil }
            guard result.ok else { throw Failure.failed(result.errorMessage ?? "Plugin list failed.") }
            return Listing(agentDir: result.agentDir, live: result.live, resources: result.resources, folder: result.folder)
        }
    }

    static func setEnabled(
        _ enabled: Bool,
        kind: PickyPluginResourceKind,
        resourceID: String,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64 = 30_000_000_000
    ) async -> Result<Void, Failure> {
        let command = PickyCommandEnvelope(type: .setPluginResourceEnabled, enabled: enabled, resourceKind: kind, resourceId: resourceID)
        return await request(command, client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .pluginResourceOperationCompleted(let result) = event, result.requestId == commandID else { return nil }
            guard result.ok else {
                throw Failure.rejected(code: result.code, detail: result.errorMessage ?? "Plugin change failed.")
            }
            return ()
        }
    }

    /// Sends one command and waits for the event whose `match` returns a value.
    private static func request<Value: Sendable>(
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
