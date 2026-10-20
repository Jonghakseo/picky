//
//  PickyHostChildSpawner.swift
//  Picky
//
//  The production `PickyChildDaemonSpawning`: Pickle child daemons are started and released by the
//  Host, and this adapts the Host client's commands and error replies to what the pool expects.
//

import Foundation

@MainActor
final class PickyHostChildSpawner: PickyChildDaemonSpawning {
    private let client: PickyHostClient

    var onChildExited: ((PickyChildDaemonExit) -> Void)?
    var onHostConnected: (() -> Void)?

    init(client: PickyHostClient) {
        self.client = client
        client.onChildExited = { [weak self] event in
            self?.onChildExited?(PickyChildDaemonExit(
                sessionId: event.sessionId,
                generation: event.generation,
                exitCode: event.exitCode.map(Int32.init(clamping:)),
                signal: event.signal,
                requested: event.requested
            ))
        }
        client.onConnected = { [weak self] in self?.onHostConnected?() }
    }

    func spawnChild(sessionId: String, cwd: String, launch: PickyChildDaemonLaunch) async throws -> PickyChildDaemonSpawnResult {
        do {
            let spawned = try await client.spawnPickleDaemon(sessionId: sessionId, cwd: cwd, launch: launch)
            return PickyChildDaemonSpawnResult(generation: spawned.generation, port: spawned.port)
        } catch let error as PickyHostClientError {
            throw Self.spawnFailure(for: error)
        }
    }

    func releaseChild(sessionId: String, generation: Int) async throws {
        do {
            try await client.releasePickleDaemon(sessionId: sessionId, generation: generation)
        } catch PickyHostClientError.host(let code, let message, _, _) {
            switch code {
            case .pickleDaemonNotRunning, .pickleDaemonGenerationMismatch:
                // Already gone, or already replaced by a newer daemon: this generation is not alive.
                return
            default:
                throw PickyHostClientError.host(code: code, message: message)
            }
        }
    }

    func listChildren() async throws -> [PickyChildDaemonListing] {
        try await client.listPickleDaemons().children.map {
            PickyChildDaemonListing(sessionId: $0.sessionId, generation: $0.generation, port: $0.port)
        }
    }

    /// Maps from the Host's structured fields only; the wording of its messages is never parsed.
    static func spawnFailure(for error: PickyHostClientError) -> PickyChildDaemonSpawnFailure {
        switch error {
        case .host(let code, let message, let exitCode, let timeoutSeconds):
            switch code {
            case .pickleDaemonAlreadyRunning:
                return .alreadyRunning
            case .pickleDaemonSpawnTimeout:
                if let timeoutSeconds { return .timedOut(seconds: timeoutSeconds) }
                return .failed(message)
            case .pickleDaemonSpawnFailed:
                if let exitCode { return .exitedBeforeReady(exitCode: Int32(clamping: exitCode)) }
                return .failed(message)
            default:
                return .failed(message)
            }
        case .notConnected(let message), .malformedResponse(let message):
            return .hostUnavailable(message)
        case .timedOut(let command, let seconds):
            return .hostUnavailable("The Host did not answer \(command) within \(Int(seconds))s.")
        }
    }
}
