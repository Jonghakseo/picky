//
//  PickyHostClient.swift
//  Picky
//
//  WebSocket client for the Host (agentd/src/host). The launcher publishes where the Host
//  listens; this client connects there with the shared bearer token, sends the Host commands, and
//  answers each by `commandId` with a bounded timeout. It reconnects while an endpoint is set:
//  when the endpoint changes (a new Host after a restart) and when the socket drops.
//

import Foundation

/// What a Host command can fail with, as far as the caller can tell. A Host `error` reply keeps
/// its code; everything else is the connection's doing.
enum PickyHostClientError: Error, Equatable {
    /// The Host answered the command with an error. `exitCode` and `timeoutSeconds` are the Host's
    /// structured details of a failed spawn, when it had them.
    case host(code: PickyHostErrorCode, message: String, exitCode: Int? = nil, timeoutSeconds: Double? = nil)
    /// No usable connection to the Host: none was set up in time, or the socket dropped before
    /// the answer arrived.
    case notConnected(String)
    /// The Host did not answer within the command's bound.
    case timedOut(command: String, seconds: TimeInterval)
    case malformedResponse(String)
}

@MainActor
final class PickyHostClient {
    struct Configuration {
        var token: String
        /// How long a command waits for the connection (the Host is still starting, or the socket
        /// is being re-established) before it fails with `.notConnected`.
        var connectionWait: TimeInterval = 10
        /// Longer than the Host's own 30 s spawn timeout, so a spawn the Host gives up on is
        /// answered by the Host, not by this client.
        var spawnTimeout: TimeInterval = 40
        /// A release answers once the process is really gone: the Host's SIGKILL escalation is 10 s.
        var releaseTimeout: TimeInterval = 20
        var releaseAllTimeout: TimeInterval = 20
        var listTimeout: TimeInterval = 10
        var statusTimeout: TimeInterval = 5
        var stopTimeout: TimeInterval = 5
        var reconnectDelay: TimeInterval = 0.25
        var maxReconnectDelay: TimeInterval = 2
    }

    private struct Pending {
        let command: String
        let continuation: CheckedContinuation<PickyHostEvent, Error>
        let timeoutTask: Task<Void, Never>
        /// `stopHost`: a Host that is exiting may close the socket before its answer arrives, which answers the command too.
        let answeredByDrop: Bool
    }

    /// What a command that `answeredByDrop` returns when the socket dropped under it.
    static let connectionClosedAnswer = PickyHostEvent.unknown(type: "connectionClosed")

    private let configuration: Configuration
    private let socketFactory: PickyWebSocketTaskMaking
    private let sleep: (TimeInterval) async -> Void
    private let encoder = JSONEncoder.pickyAgentProtocolEncoder()
    private let decoder = JSONDecoder.pickyAgentProtocolDecoder()

    private var endpoint: PickyHostEndpoint?
    private var socket: PickyWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    /// Bumped on every socket and every endpoint change; a callback from an older socket sees a
    /// different value and does nothing.
    private var connectionEpoch = 0
    private var isConnected = false
    private var consecutiveFailures = 0
    private var pending: [String: Pending] = [:]

    init(
        configuration: Configuration,
        socketFactory: PickyWebSocketTaskMaking = URLSessionPickyWebSocketTaskFactory(),
        sleep: @escaping (TimeInterval) async -> Void = { delay in
            try? await Task.sleep(nanoseconds: UInt64(max(delay, 0) * 1_000_000_000))
        }
    ) {
        self.configuration = configuration
        self.socketFactory = socketFactory
        self.sleep = sleep
    }

    var isConnectedToHost: Bool { isConnected }

    // MARK: Connection

    /// Points the client at a Host, or at none. A different endpoint replaces the connection; the
    /// same one keeps it. Commands that are waiting on the old connection fail.
    func setEndpoint(_ newEndpoint: PickyHostEndpoint?) {
        guard newEndpoint != endpoint else { return }
        endpoint = newEndpoint
        tearDownConnection(reason: newEndpoint == nil ? "the Host is gone" : "the Host changed")
        guard newEndpoint != nil else { return }
        consecutiveFailures = 0
        connect()
    }

    func stop() { setEndpoint(nil) }

    private func connect() {
        guard let endpoint, socket == nil else { return }
        connectionEpoch += 1
        let epoch = connectionEpoch
        let socket = socketFactory.makeWebSocketTask(url: endpoint.controlURL, token: configuration.token)
        self.socket = socket
        socket.resume()
        receiveTask = Task { [weak self, weak socket] in
            while !Task.isCancelled {
                guard let socket else { return }
                do {
                    let message = try await socket.receive()
                    guard let self, !Task.isCancelled else { return }
                    self.handle(message, epoch: epoch)
                } catch {
                    guard let self, !Task.isCancelled else { return }
                    self.socketDropped(epoch: epoch, error: error)
                    return
                }
            }
        }
    }

    private func tearDownConnection(reason: String) {
        connectionEpoch += 1
        reconnectTask?.cancel()
        reconnectTask = nil
        receiveTask?.cancel()
        receiveTask = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        isConnected = false
        failAllPending(.notConnected("The connection to the Host ended: \(reason)."))
    }

    private func socketDropped(epoch: Int, error: Error) {
        guard epoch == connectionEpoch else { return }
        pickyHostClientLog("socket dropped error=\(error.localizedDescription)")
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        receiveTask = nil
        isConnected = false
        connectionEpoch += 1
        failAllPending(.notConnected("The connection to the Host dropped."), droppedUnderCommands: true)
        guard endpoint != nil else { return }
        let delay = min(configuration.reconnectDelay * pow(2, Double(min(consecutiveFailures, 16))), max(configuration.maxReconnectDelay, configuration.reconnectDelay))
        consecutiveFailures += 1
        let sleep = sleep
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            await sleep(delay)
            guard !Task.isCancelled else { return }
            self?.reconnectTask = nil
            self?.connect()
        }
    }

    private func handle(_ message: URLSessionWebSocketTask.Message, epoch: Int) {
        guard epoch == connectionEpoch else { return }
        let data: Data
        switch message {
        case .string(let text): data = Data(text.utf8)
        case .data(let bytes): data = bytes
        @unknown default: return
        }
        let envelope: PickyHostEventEnvelope
        do {
            envelope = try decoder.decode(PickyHostEventEnvelope.self, from: data)
        } catch {
            pickyHostClientLog("undecodable frame error=\(error.localizedDescription) bytes=\(data.count)")
            return
        }
        switch envelope.event {
        case .hello:
            isConnected = true
            consecutiveFailures = 0
            pickyHostClientLog("connected")
        case .unknown(let type):
            // A newer Host may answer a lifecycle command with a type this app does not know; it still answers that command.
            guard let commandId = envelope.commandId, let waiting = pending.removeValue(forKey: commandId) else {
                pickyHostClientLog("ignoring event type=\(type)")
                return
            }
            waiting.timeoutTask.cancel()
            waiting.continuation.resume(returning: envelope.event)
        default:
            guard let commandId = envelope.event.commandId, let waiting = pending.removeValue(forKey: commandId) else { return }
            waiting.timeoutTask.cancel()
            if case .error(let error) = envelope.event {
                waiting.continuation.resume(throwing: PickyHostClientError.host(
                    code: error.code, message: error.message, exitCode: error.exitCode, timeoutSeconds: error.timeoutSeconds
                ))
            } else {
                waiting.continuation.resume(returning: envelope.event)
            }
        }
    }

    // MARK: Commands

    func spawnPickleDaemon(sessionId: String, cwd: String) async throws -> PickyHostSpawnedEvent {
        let event = try await request(.spawnPickleDaemon(sessionId: sessionId, cwd: cwd), timeout: configuration.spawnTimeout)
        guard case .pickleDaemonSpawned(let spawned) = event else { throw PickyHostClientError.malformedResponse("spawn was answered with \(event)") }
        return spawned
    }

    func releasePickleDaemon(sessionId: String, generation: Int) async throws {
        let event = try await request(.releasePickleDaemon(sessionId: sessionId, generation: generation), timeout: configuration.releaseTimeout)
        guard case .pickleDaemonReleased = event else { throw PickyHostClientError.malformedResponse("release was answered with \(event)") }
    }

    func releaseAllPickleDaemons() async throws -> [PickyHostReleasedDaemon] {
        let event = try await request(.releaseAllPickleDaemons, timeout: configuration.releaseAllTimeout)
        guard case .allPickleDaemonsReleased(let released) = event else { throw PickyHostClientError.malformedResponse("release-all was answered with \(event)") }
        return released.released
    }

    func listPickleDaemons() async throws -> PickyHostDaemonListEvent {
        let event = try await request(.listPickleDaemons, timeout: configuration.listTimeout)
        guard case .pickleDaemonList(let list) = event else { throw PickyHostClientError.malformedResponse("list was answered with \(event)") }
        return list
    }

    /// Which build the Host runs, how it was started, and what work it still has (docs/host-background-mode.md).
    func hostStatus() async throws -> PickyHostStatusEvent {
        let event = try await request(.hostStatus, timeout: configuration.statusTimeout)
        guard case .hostStatus(let status) = event else { throw PickyHostClientError.malformedResponse("hostStatus was answered with \(event)") }
        return status
    }

    /// Asks the Host to stop every daemon and exit. Returns once the Host acknowledged it, or once the connection dropped
    /// after the command went out (a Host that is exiting may close the socket before its answer arrives); the caller
    /// confirms the exit from the Host's process.
    func stopHost(runId: String? = nil) async throws {
        _ = try await request(.stopHost(runId: runId), timeout: configuration.stopTimeout, answeredByDrop: true)
    }

    /// Asks the Host to make way for this build: once its work is done (`idle`), or at once (`now`); it exits 75 afterwards.
    /// `runId` (from `hostStatus`) makes the next Host, started on the same port meanwhile, refuse it with `hostRunMismatch`.
    /// A Host built before the version handover answers `idle` with `notSupported`, which throws.
    func retireHost(when: PickyHostRetireWhen, runId: String?) async throws {
        _ = try await request(.retireHost(when: when, runId: runId), timeout: configuration.stopTimeout, answeredByDrop: when == .now)
    }

    private func request(_ command: PickyHostCommand, timeout: TimeInterval, answeredByDrop: Bool = false) async throws -> PickyHostEvent {
        let name = Self.name(of: command)
        try await waitUntilConnected(command: name)
        guard let socket else { throw PickyHostClientError.notConnected("No connection to the Host.") }
        let envelope = PickyHostCommandEnvelope(command: command)
        let text = String(decoding: try encoder.encode(envelope), as: UTF8.self)
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<PickyHostEvent, Error>) in
            // Registered before the send: the answer can be handled as soon as the frame is out.
            let timeoutTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(timeout, 0) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                self?.expire(commandId: envelope.id, command: name, seconds: timeout)
            }
            pending[envelope.id] = Pending(command: name, continuation: continuation, timeoutTask: timeoutTask, answeredByDrop: answeredByDrop)
            Task { [weak self] in
                do {
                    try await socket.send(.string(text))
                } catch {
                    // A no-op when the command was already answered or failed with the connection.
                    self?.fail(commandId: envelope.id, .notConnected("Could not send \(name) to the Host: \(error.localizedDescription)"))
                }
            }
        }
    }

    private func waitUntilConnected(command: String) async throws {
        let deadline = Date().addingTimeInterval(max(configuration.connectionWait, 0))
        while !isConnected {
            if Date() >= deadline {
                throw PickyHostClientError.notConnected("The Host did not accept a connection for \(command) within \(Int(configuration.connectionWait))s.")
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func expire(commandId: String, command: String, seconds: TimeInterval) {
        guard let waiting = pending.removeValue(forKey: commandId) else { return }
        pickyHostClientLog("command timed out command=\(command) seconds=\(seconds)")
        waiting.continuation.resume(throwing: PickyHostClientError.timedOut(command: command, seconds: seconds))
    }

    private func fail(commandId: String, _ error: PickyHostClientError) {
        guard let waiting = pending.removeValue(forKey: commandId) else { return }
        waiting.timeoutTask.cancel()
        waiting.continuation.resume(throwing: error)
    }

    private func failAllPending(_ error: PickyHostClientError, droppedUnderCommands: Bool = false) {
        let waiting = pending
        pending.removeAll()
        for entry in waiting.values {
            entry.timeoutTask.cancel()
            if droppedUnderCommands && entry.answeredByDrop {
                entry.continuation.resume(returning: Self.connectionClosedAnswer)
            } else {
                entry.continuation.resume(throwing: error)
            }
        }
    }

    private static func name(of command: PickyHostCommand) -> String {
        switch command {
        case .spawnPickleDaemon: "spawnPickleDaemon"
        case .releasePickleDaemon: "releasePickleDaemon"
        case .releaseAllPickleDaemons: "releaseAllPickleDaemons"
        case .listPickleDaemons: "listPickleDaemons"
        case .hostStatus: "hostStatus"
        case .stopHost: "stopHost"
        case .retireHost: "retireHost"
        }
    }
}

private func pickyHostClientLog(_ message: String) {
    PickyLog.notice(.daemonLauncher, prefix: "🛠️ Picky host client —", message: message)
}
