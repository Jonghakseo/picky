//
//  PickyDeviceControlMainQuestionBroker.swift
//  Picky
//
//  Poses a question as the main agent's pending one, so a device control run started from the phone can
//  ask its approval where the user is: the daemon puts it on the main question surface, which the phone
//  and the Mac panel both draw, and takes the first answer. One `askMainQuestion` waits for one
//  `mainQuestionAnswered` with the same command id. Anything that is not an answer (no connection, a
//  refusal, a busy main question, a withdrawal) ends the wait as `{ "cancelled": true }`, which reads as no.
//

import Foundation

/// What the approval presenter needs from the connection when the caller's task came from the phone.
@MainActor
protocol PickyDeviceControlMainQuestionAsking: AnyObject {
    /// Waits for the answer to `request` (a main `askUserQuestion`), or `{ "cancelled": true }`. Never throws.
    func ask(_ request: PickyExtensionUiRequest) async -> JSONValue
    /// Takes the question back. A waiting `ask` ends as cancelled.
    func withdraw(requestID: String)
}

@MainActor
final class PickyDeviceControlMainQuestionBroker: PickyDeviceControlMainQuestionAsking {
#if compiler(>=6.2)
    /// See `PickyCoreSettingsMirror.deinit`.
    nonisolated deinit {}
#endif

    /// Starts the id of every command the broker sends. The router keeps the `error` events of such commands to itself:
    /// left to travel on, a refused question would reach `CompanionManager`, which reads it as a failed main turn.
    nonisolated static let commandIDPrefix = "devq-"
    nonisolated static let cancelled: JSONValue = .object(["cancelled": .bool(true)])

    private struct Pending {
        let requestID: String
        let continuation: CheckedContinuation<JSONValue, Never>
    }

    private let send: (PickyCommandEnvelope) async throws -> Void
    private let log: (String) -> Void
    private var pending: [String: Pending] = [:]
    /// Commands go out in order, so a withdraw never overtakes the ask it ends.
    private var sendTail: Task<Void, Never> = Task {}

    init(send: @escaping (PickyCommandEnvelope) async throws -> Void, log: @escaping (String) -> Void = { _ in }) {
        self.send = send
        self.log = log
    }

    var pendingCount: Int { pending.count }

    func ask(_ request: PickyExtensionUiRequest) async -> JSONValue {
        var command = PickyCommandEnvelope(id: Self.commandIDPrefix + UUID().uuidString, type: .askMainQuestion)
        command.request = request
        let id = command.id
        return await withCheckedContinuation { (continuation: CheckedContinuation<JSONValue, Never>) in
            pending[id] = Pending(requestID: request.id, continuation: continuation)
            enqueue(command, failing: id)
        }
    }

    func withdraw(requestID: String) {
        let ids = pending.filter { $0.value.requestID == requestID }.map(\.key)
        for id in ids { finish(id: id, with: Self.cancelled) }
        var command = PickyCommandEnvelope(id: Self.commandIDPrefix + UUID().uuidString, type: .withdrawMainQuestion)
        command.requestId = requestID
        enqueue(command, failing: nil)
    }

    // MARK: - Events from the daemon

    /// Takes the answer to one of the app's own questions, and the `error` of one of its commands, out of the event stream.
    /// Returns whether the event was the broker's, so the router does not forward it: left to travel on, a refused question
    /// would reach `CompanionManager`, which reads every error it does not own as a failed main turn.
    func consume(_ event: PickyEvent) -> Bool {
        switch event {
        case .mainQuestionAnswered(let answered):
            receive(answered)
            return true
        case .error(let error):
            return rejected(commandID: error.commandId, code: error.code)
        default:
            return false
        }
    }

    func receive(_ event: PickyMainQuestionAnsweredEvent) {
        // The answer to a question that was withdrawn has no listener.
        finish(id: event.commandId, with: event.value)
    }

    /// An `error` event for one of this broker's commands. Returns whether the command was its own, waiting or not.
    @discardableResult
    func rejected(commandID: String?, code: String) -> Bool {
        guard let commandID, commandID.hasPrefix(Self.commandIDPrefix) else { return false }
        if pending[commandID] != nil {
            log("main question refused: \(code)")
            finish(id: commandID, with: Self.cancelled)
        }
        return true
    }

    /// The daemon settles a question whose asking socket closed, and nothing comes back on a dead one.
    func connectionLost() {
        for id in Array(pending.keys) { finish(id: id, with: Self.cancelled) }
    }

    private func finish(id: String, with value: JSONValue) {
        guard let entry = pending.removeValue(forKey: id) else { return }
        entry.continuation.resume(returning: value)
    }

    private func enqueue(_ command: PickyCommandEnvelope, failing id: String?) {
        let previous = sendTail
        sendTail = Task { [send, log] in
            await previous.value
            do {
                try await send(command)
            } catch {
                log("main question \(command.type.rawValue) not sent: \(error.localizedDescription)")
                if let id { self.finish(id: id, with: Self.cancelled) }
            }
        }
    }
}
