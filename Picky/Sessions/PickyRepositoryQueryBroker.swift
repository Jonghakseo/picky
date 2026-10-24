//
//  PickyRepositoryQueryBroker.swift
//  Picky
//
//  The app's side of the Host's repository queries (docs/multi-platform-plan.md, section 7, step 3a-3).
//  A caller asks one question about a folder and waits; the broker sends `queryRepository` under its own
//  command id, gathers that id's `repositoryResult` parts, and resumes the caller with the whole answer
//  text (still in parts: joining and decoding tens of megabytes is the caller's work, off the main actor).
//
//  A query ends in exactly one of four ways: its final part arrives, the Host answers the command with an
//  `error`, the connection drops, or the caller's time limit passes. A cancelled caller sends
//  `cancelRepositoryQuery` and stops listening, so parts that arrive later are dropped. The Host never
//  answers a cancelled query or one whose client disconnected, so the broker fails its own requests then.
//
//  A push or pull (`runRepositoryRemote`, step 3a-4) is the one command of another kind: it ends in git's exit code and output
//  (`repositoryRemoteResult`), an `error` for its id, a dropped connection, or its time limit, and no caller ever cancels it. The
//  Host never ends a push or pull because a client went away (a push cut halfway is worse than a result nobody reads), so the
//  broker sends no cancel for it either, and a caller that stops waiting leaves it running.
//
//  Every command the broker sends carries an id with `commandIDPrefix`. The router keeps every `error` for such an
//  id to itself, also one that comes after the broker stopped waiting (its time limit, a cancel): the id says
//  whose it is, so nothing has to be remembered and nothing can leak. Left to travel on, a late refusal of a git
//  question would reach `CompanionManager`, which reads every error it does not own as a failed main turn.
//

import Foundation

/// The text of an answer as the Host sent it: the bodies in `part` order. Joined, they are the document.
nonisolated struct PickyRepositoryRawAnswer: Sendable, Equatable {
    let parts: [String]
    /// The sha256, in hex, of the joined text. Empty for a `fingerprintOnly` answer's body.
    let fingerprint: String?

    /// The number of UTF-8 bytes the Host sent.
    var byteCount: Int { parts.reduce(0) { $0 + $1.utf8.count } }

    /// The document text. Cheap next to decoding it, but not free for a large diff: call it off the main actor.
    func joined() -> String {
        parts.count == 1 ? parts[0] : parts.joined()
    }
}

nonisolated enum PickyRepositoryQueryError: Error, Equatable, Sendable {
    /// The Host refused or could not run the command (`repositoryNotRegistered`, `invalidCommand`, `repositoryUnavailable`).
    case hostRejected(code: String, message: String)
    /// The connection to the Host dropped before the answer was complete.
    case disconnected
    /// No complete answer within the time limit.
    case timedOut(seconds: Double)
    /// The parts did not make one answer (a missing part, or a final part without a fingerprint).
    case malformedAnswer(String)
    /// The command could not be written to the connection.
    case sendFailed(String)
}

/// What the review window's loader needs from the connection: one question, one answer.
nonisolated protocol PickyRepositoryQuerying: Sendable {
    func answer(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool, timeout: Duration) async throws -> PickyRepositoryRawAnswer
}

/// What the chip's push and pull buttons need from the connection: one run, one result.
nonisolated protocol PickyRepositoryRemoteRunning: Sendable {
    func runRemote(cwd: String, action: PickyRepositoryRemoteAction, timeout: Duration) async throws -> PickyRepositoryRemoteResultEvent
}

@MainActor
final class PickyRepositoryQueryBroker: PickyRepositoryQuerying, PickyRepositoryRemoteRunning {
#if compiler(>=6.2)
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}
#endif

    private struct Pending {
        let continuation: CheckedContinuation<PickyRepositoryRawAnswer, Error>
        var parts: [Int: String] = [:]
        let timeout: Duration
        var timeoutTask: Task<Void, Never>?
        let started: ContinuousClock.Instant
        let kind: String
    }

    private struct PendingRemote {
        let continuation: CheckedContinuation<PickyRepositoryRemoteResultEvent, Error>
        let timeoutTask: Task<Void, Never>
    }

    /// Starts the id of every command the broker sends (queries, cancels, pushes and pulls).
    nonisolated static let commandIDPrefix = "repo-"

    nonisolated private static func newCommandID() -> String { commandIDPrefix + UUID().uuidString }

    private let send: (PickyCommandEnvelope) async throws -> Void
    private let log: (String) -> Void
    private var pending: [String: Pending] = [:]
    private var pendingRemote: [String: PendingRemote] = [:]
    /// Commands go out one after the other, so a cancel never overtakes the query it ends.
    private var sendTail: Task<Void, Never> = Task {}

    init(send: @escaping (PickyCommandEnvelope) async throws -> Void, log: @escaping (String) -> Void = { _ in }) {
        self.send = send
        self.log = log
    }

    var pendingCount: Int { pending.count + pendingRemote.count }

    // MARK: - Asking

    nonisolated func answer(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool, timeout: Duration) async throws -> PickyRepositoryRawAnswer {
        try await ask(cwd: cwd, query: query, fingerprintOnly: fingerprintOnly, timeout: timeout)
    }

    func ask(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool = false, timeout: Duration) async throws -> PickyRepositoryRawAnswer {
        let command = PickyCommandEnvelope.queryRepository(cwd: cwd, query: query, fingerprintOnly: fingerprintOnly, id: Self.newCommandID())
        let id = command.id
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<PickyRepositoryRawAnswer, Error>) in
                // Cancelled before this point: nothing was sent, so there is nothing to end.
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                var entry = Pending(continuation: continuation, timeout: timeout, started: .now, kind: query.kindName)
                entry.timeoutTask = Task { [weak self] in
                    try? await Task.sleep(for: timeout)
                    guard !Task.isCancelled else { return }
                    self?.timeOut(id: id)
                }
                pending[id] = entry
                enqueue(command, failing: id)
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.cancel(id: id) }
        }
    }

    /// Runs `git push` or `git pull` in `cwd` on the Host and waits for the end. `timeout` is a backstop above the Host's own
    /// 300 seconds. Task cancellation does not stop the run or the wait: nothing but the Host's shutdown ends a push or pull.
    nonisolated func runRemote(cwd: String, action: PickyRepositoryRemoteAction, timeout: Duration) async throws -> PickyRepositoryRemoteResultEvent {
        try await runRemoteOnMain(cwd: cwd, action: action, timeout: timeout)
    }

    func runRemoteOnMain(cwd: String, action: PickyRepositoryRemoteAction, timeout: Duration) async throws -> PickyRepositoryRemoteResultEvent {
        let command = PickyCommandEnvelope.runRepositoryRemote(cwd: cwd, action: action, id: Self.newCommandID())
        let id = command.id
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<PickyRepositoryRemoteResultEvent, Error>) in
            let timeoutTask = Task { [weak self] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                self?.timeOutRemote(id: id, timeout: timeout)
            }
            pendingRemote[id] = PendingRemote(continuation: continuation, timeoutTask: timeoutTask)
            enqueue(command, failing: id)
        }
    }

    // MARK: - Events from the Host

    func receive(_ event: PickyRepositoryRemoteResultEvent) {
        // The end of a push or pull nobody waits for (the time limit passed) has no listener.
        finishRemote(id: event.commandId, with: .success(event))
    }

    func receive(_ event: PickyRepositoryResultEvent) {
        // A part of a query that ended (cancelled, timed out, failed) has no listener.
        guard var entry = pending[event.commandId] else { return }
        entry.parts[event.part] = event.body
        guard event.final else {
            pending[event.commandId] = entry
            return
        }
        let count = event.part + 1
        guard (0..<count).allSatisfy({ entry.parts[$0] != nil }) else {
            finish(id: event.commandId, with: .failure(PickyRepositoryQueryError.malformedAnswer("the answer has a missing part")))
            return
        }
        let parts = (0..<count).map { entry.parts[$0] ?? "" }
        finish(id: event.commandId, with: .success(PickyRepositoryRawAnswer(parts: parts, fingerprint: event.fingerprint)))
    }

    /// An `error` event for one of this broker's commands ends that query when it is still waiting. Returns whether the command
    /// was one of its own (by its id's prefix), waiting or not, so the caller does not treat the error as a failure of something else.
    @discardableResult
    func rejected(commandID: String?, code: String, message: String) -> Bool {
        guard let commandID, commandID.hasPrefix(Self.commandIDPrefix) else { return false }
        if pending[commandID] != nil {
            finish(id: commandID, with: .failure(PickyRepositoryQueryError.hostRejected(code: code, message: message)))
        } else if pendingRemote[commandID] != nil {
            finishRemote(id: commandID, with: .failure(PickyRepositoryQueryError.hostRejected(code: code, message: message)))
        } else {
            // The query already ended (time limit, cancel) or this answers a cancel: nobody is waiting. Only the code is logged.
            log("repository error \(code) for a command that is no longer waiting")
        }
        return true
    }

    /// The Host answers neither a cancelled query nor one of a client that disconnected, so every waiting caller fails here.
    func connectionLost() {
        for id in Array(pending.keys) { finish(id: id, with: .failure(PickyRepositoryQueryError.disconnected)) }
        // The Host keeps running a push or pull whose client went away, so this ends the wait, not the run: the caller cannot know how it ended.
        for id in Array(pendingRemote.keys) { finishRemote(id: id, with: .failure(PickyRepositoryQueryError.disconnected)) }
    }

    // MARK: - Ending

    private func cancel(id: String) {
        guard pending[id] != nil else { return }
        finish(id: id, with: .failure(CancellationError()))
        enqueue(.cancelRepositoryQuery(commandId: id, id: Self.newCommandID()), failing: nil)
    }

    private func timeOut(id: String) {
        guard let entry = pending[id] else { return }
        let seconds = Double(entry.timeout.components.seconds) + Double(entry.timeout.components.attoseconds) / 1e18
        finish(id: id, with: .failure(PickyRepositoryQueryError.timedOut(seconds: seconds)))
        // The Host would end it at its own limit, but a stuck worker should not keep a git process for the user's window.
        enqueue(.cancelRepositoryQuery(commandId: id, id: Self.newCommandID()), failing: nil)
    }

    private func timeOutRemote(id: String, timeout: Duration) {
        guard pendingRemote[id] != nil else { return }
        let seconds = Double(timeout.components.seconds) + Double(timeout.components.attoseconds) / 1e18
        // No cancel goes out: the Host would not end a push or pull because of one.
        finishRemote(id: id, with: .failure(PickyRepositoryQueryError.timedOut(seconds: seconds)))
    }

    private func finishRemote(id: String, with result: Result<PickyRepositoryRemoteResultEvent, Error>) {
        guard let entry = pendingRemote.removeValue(forKey: id) else { return }
        entry.timeoutTask.cancel()
        entry.continuation.resume(with: result)
    }

    private func finish(id: String, with result: Result<PickyRepositoryRawAnswer, Error>) {
        guard let entry = pending.removeValue(forKey: id) else { return }
        entry.timeoutTask?.cancel()
        entry.continuation.resume(with: result)
    }

    private func enqueue(_ command: PickyCommandEnvelope, failing id: String?) {
        let previous = sendTail
        sendTail = Task { [send, log] in
            await previous.value
            do {
                try await send(command)
            } catch {
                log("repository \(command.type.rawValue) not sent: \(error.localizedDescription)")
                if let id { self.sendFailed(id: id, error: error) }
            }
        }
    }

    private func sendFailed(id: String, error: Error) {
        let failure = PickyRepositoryQueryError.sendFailed(error.localizedDescription)
        finish(id: id, with: .failure(failure))
        finishRemote(id: id, with: .failure(failure))
    }
}
