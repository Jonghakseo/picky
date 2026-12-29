//
//  PickyLocalCalendarStore.swift
//  Picky
//
//  The app's side of the calendar events kept in Picky. The Host stores them; this store asks for a range, sends the user's changes, and
//  counts the Host's change notices so the Hub calendar reads again. Each function returns the Host's answer or throws why there is none.
//

import Combine
import Foundation

nonisolated enum PickyLocalCalendarError: Error, Equatable, Sendable {
    case refused(code: String)
    /// The command did not go out, the connection ended, or the Host did not answer in time.
    case unreachable

    static func message(for error: Error) -> String {
        switch error as? PickyLocalCalendarError {
        case .refused(code: "localCalendarNotFound"): L10n.t("hub.calendar.local.error.gone")
        default: L10n.t("hub.calendar.local.error.save")
        }
    }
}

@MainActor
final class PickyLocalCalendarStore: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var commandTimeout: Duration = .seconds(20)

        /// Has no Host: every command fails at once (unit tests, renders).
        static let inert = Environment(send: { _ in throw PickyLocalCalendarError.unreachable })
    }

    /// Goes up each time the Host says the events changed, which it also says when the app connects.
    @Published private(set) var changeCount = 0

    private struct Waiting {
        let continuation: CheckedContinuation<PickyLocalCalendarCommandResult, Error>
        let timeout: Task<Void, Never>
    }

    private let environment: Environment
    private var waiting: [String: Waiting] = [:]
    private var sendTail: Task<Void, Never> = Task { @MainActor in }
    private var observation: Task<Void, Never>?

    init(environment: Environment) { self.environment = environment }

    convenience init(client: any PickyAgentClient) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }))
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .disconnected: self.failAll()
                // A command made while the connection was away goes out just before this event, so it is still to be answered.
                case .connected: break
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .localCalendar(let message): self.apply(message)
                    case .error(let error): self.handleError(commandID: error.commandId, code: error.code)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
    }

    func apply(_ message: PickyLocalCalendarMessage) {
        switch message {
        case .changed: changeCount += 1
        case .commandResult(let result): resolve(result.commandId, .success(result))
        }
    }

    func handleError(commandID: String?, code: String) {
        guard let commandID, PickyLocalCalendarCommandID.owns(commandID) else { return }
        resolve(commandID, .failure(PickyLocalCalendarError.refused(code: code)))
    }

    // MARK: - Commands

    func events(in interval: DateInterval) async throws -> [PickyLocalCalendarEvent] {
        try await perform(.listLocalCalendarEvents(in: interval)).events ?? []
    }

    /// `eventID` (`PickyLocalCalendarEvent.makeID`) names the new event. Sending it again after a failure changes that event instead of adding
    /// another: a command that seemed to fail may still have reached the Host.
    func add(_ eventID: String, _ draft: PickyLocalCalendarDraft) async throws { _ = try await perform(.addLocalCalendarEvent(eventID, draft)) }

    func update(_ eventID: String, to draft: PickyLocalCalendarDraft) async throws { _ = try await perform(.updateLocalCalendarEvent(eventID, to: draft)) }

    func remove(_ eventID: String) async throws { _ = try await perform(.removeLocalCalendarEvent(eventID)) }

    private func perform(_ command: PickyCommandEnvelope) async throws -> PickyLocalCalendarCommandResult {
        let timeout = environment.commandTimeout
        return try await withCheckedThrowingContinuation { continuation in
            let timer = Task { @MainActor [weak self] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                self?.resolve(command.id, .failure(PickyLocalCalendarError.unreachable))
            }
            waiting[command.id] = Waiting(continuation: continuation, timeout: timer)
            // One after the other: of two saves of one event, the later must be the last to arrive.
            let previous = sendTail
            sendTail = Task { @MainActor [weak self, send = environment.send] in
                await previous.value
                do { try await send(command) } catch { self?.resolve(command.id, .failure(PickyLocalCalendarError.unreachable)) }
            }
        }
    }

    private func resolve(_ commandID: String, _ result: Result<PickyLocalCalendarCommandResult, Error>) {
        guard let entry = waiting.removeValue(forKey: commandID) else { return }
        entry.timeout.cancel()
        entry.continuation.resume(with: result)
    }

    private func failAll() {
        for commandID in Array(waiting.keys) { resolve(commandID, .failure(PickyLocalCalendarError.unreachable)) }
    }
}
