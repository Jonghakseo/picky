//
//  PickyConnectorClient.swift
//  Picky
//
//  Sends service connection commands (Notion, Google Workspace) to the primary
//  daemon and waits for the matching reply. `connectConnector` is a long
//  command: it answers when the browser sign-in ends, 5 minutes at most.
//

import Foundation

enum PickyConnectorClient {
    enum Failure: Error, Equatable {
        /// agentd answered `ok: false`. `detail` is its message and may be empty.
        case rejected(code: PickyConnectorErrorCode?, detail: String)
        case timedOut
        case disconnected
        case failed(String)
    }

    /// agentd waits 5 minutes for the browser; leave room for the answer.
    static let signInTimeoutNanoseconds: UInt64 = 330_000_000_000

    static func list(client: any PickyAgentClient, timeoutNanoseconds: UInt64 = 60_000_000_000) async -> Result<[PickyConnectorStatus], Failure> {
        await request(PickyCommandEnvelope(type: .listConnectors), client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .connectorList(let result) = event, result.commandId == commandID else { return nil }
            guard result.ok else { throw Failure.failed(result.errorMessage ?? "") }
            return result.connectors
        }
    }

    /// Returns the connector's new status when agentd could read it. `googleServices` nil lets agentd use its default.
    static func connect(
        _ id: PickyConnectorID,
        googleServices: [PickyGoogleService]? = nil,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64 = signInTimeoutNanoseconds
    ) async -> Result<PickyConnectorStatus?, Failure> {
        await perform(
            PickyCommandEnvelope(type: .connectConnector, connectorId: id, googleServices: googleServices),
            client: client,
            timeoutNanoseconds: timeoutNanoseconds
        )
    }

    static func disconnect(_ id: PickyConnectorID, client: any PickyAgentClient) async -> Result<PickyConnectorStatus?, Failure> {
        await perform(PickyCommandEnvelope(type: .disconnectConnector, connectorId: id), client: client, timeoutNanoseconds: 60_000_000_000)
    }

    /// Saves the user's own Gmail OAuth client from the text of its `client_secret_….json`. Answers with Gmail's new status;
    /// a file agentd refuses fails with `invalidClientFile` or `wrongClientType`.
    static func setGmailClient(fileText: String, client: any PickyAgentClient) async -> Result<PickyConnectorStatus?, Failure> {
        await perform(PickyCommandEnvelope(type: .setGmailClient, clientJson: fileText), client: client, timeoutNanoseconds: 60_000_000_000)
    }

    /// Saves whether Picky asks before each Gmail action. Answers with the list after the change.
    static func setGmailConfirmation(_ isOn: Bool, client: any PickyAgentClient, timeoutNanoseconds: UInt64 = 60_000_000_000) async -> Result<[PickyConnectorStatus], Failure> {
        await request(PickyCommandEnvelope(type: .updateConnectorSettings, connectorId: .gmail, confirmGmail: isOn), client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .connectorList(let result) = event, result.commandId == commandID else { return nil }
            guard result.ok else { throw Failure.failed(result.errorMessage ?? "") }
            return result.connectors
        }
    }

    /// Ends the wait of a pending `connect`, which then answers with `cancelled`. agentd sends no reply to this command.
    static func cancelSignIn(_ id: PickyConnectorID, client: any PickyAgentClient) async {
        try? await client.send(PickyCommandEnvelope(type: .cancelConnectorSignIn, connectorId: id))
    }

    private static func perform(
        _ command: PickyCommandEnvelope,
        client: any PickyAgentClient,
        timeoutNanoseconds: UInt64
    ) async -> Result<PickyConnectorStatus?, Failure> {
        await request(command, client: client, timeoutNanoseconds: timeoutNanoseconds) { event, commandID in
            guard case .connectorOperationCompleted(let result) = event, result.requestId == commandID else { return nil }
            guard result.ok else { throw Failure.rejected(code: result.code, detail: result.errorMessage ?? "") }
            // `Optional` so a success without a status still ends the wait.
            return Optional(result.connector)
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
