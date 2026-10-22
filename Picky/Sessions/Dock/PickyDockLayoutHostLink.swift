//
//  PickyDockLayoutHostLink.swift
//  Picky
//
//  The app's side of the dock layout the Host keeps (docs/multi-platform-plan.md
//  step 2e). It holds the latest snapshot of the current connection and tracks
//  the commands waiting for their echo: the snapshot that carries the command's
//  id, a correlated error, the end of the connection, or a timeout.
//
//  The Host is the only writer of the layout. The app sends an intent and shows
//  what the Host answers, so a change is never visible here before the Host
//  has it, and never lost without a way to tell.
//

import Foundation

/// How a command sent to the Host ended.
enum PickyDockEchoOutcome: Equatable {
    /// The Host's snapshot carrying the command's id arrived.
    case echoed
    /// The Host refused the command.
    case rejected(code: String, message: String)
    /// The command never reached the Host, or the connection ended before the answer.
    case unavailable
    case timedOut
}

@MainActor
final class PickyDockLayoutHostLink {
#if compiler(>=6.2)
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}
#endif

    private final class Waiter {
        let continuation: CheckedContinuation<PickyDockEchoOutcome, Never>
        var timeout: Task<Void, Never>?
        init(continuation: CheckedContinuation<PickyDockEchoOutcome, Never>) { self.continuation = continuation }
    }

    /// The latest snapshot of the current connection; the last one of the previous connection until a new one arrives.
    private(set) var snapshot: PickyDockLayoutSnapshot?
    /// A snapshot has arrived on the current connection: the Host can be asked to change the layout.
    private(set) var isLinked = false
    private var lastRevision = -1
    private var waiters: [String: Waiter] = [:]

    /// Whether a mutation can be sent now: the connection is up, and the Host holds the app's layout.
    var canMutate: Bool { isLinked && snapshot?.seeded == true }

    /// A new connection starts: ordering starts over (a restarted Host keeps its file, but a client must not compare
    /// revisions across connections), and nothing can be sent until its first snapshot.
    func connectionStarted() {
        isLinked = false
        lastRevision = -1
    }

    /// The connection ended: commands still waiting will not be answered.
    func connectionLost() {
        isLinked = false
        lastRevision = -1
        for id in Array(waiters.keys) { finish(id, .unavailable) }
    }

    /// Records a snapshot. Returns false for one older than what this connection already has.
    func receive(_ next: PickyDockLayoutSnapshot) -> Bool {
        guard next.revision >= lastRevision else { return false }
        lastRevision = next.revision
        snapshot = next
        isLinked = true
        return true
    }

    /// The Host's snapshot carrying this command's id arrived and was applied.
    func echoed(commandID: String) {
        finish(commandID, .echoed)
    }

    /// Returns whether the error answered a dock command (and so is not one for the rest of the app).
    @discardableResult
    func rejected(commandID: String?, code: String, message: String) -> Bool {
        guard let commandID, waiters[commandID] != nil else { return false }
        finish(commandID, .rejected(code: code, message: message))
        return true
    }

    /// Sends a command and waits for its echo. The wait is registered before `send` runs, so an answer cannot be missed.
    func perform(
        commandID: String,
        timeout: TimeInterval,
        send: @escaping @MainActor () async throws -> Void
    ) async -> PickyDockEchoOutcome {
        await withCheckedContinuation { continuation in
            let waiter = Waiter(continuation: continuation)
            waiters[commandID] = waiter
            waiter.timeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                self?.finish(commandID, .timedOut)
            }
            Task { @MainActor [weak self] in
                do {
                    try await send()
                } catch {
                    self?.finish(commandID, .unavailable)
                }
            }
        }
    }

    private func finish(_ commandID: String, _ outcome: PickyDockEchoOutcome) {
        guard let waiter = waiters.removeValue(forKey: commandID) else { return }
        waiter.timeout?.cancel()
        waiter.continuation.resume(returning: outcome)
    }
}
