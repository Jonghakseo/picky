//
//  PickySessionWarmHintController.swift
//  Picky
//

import Foundation

/// Tells the Host that someone is about to talk to a Pickle, so a sleeping
/// child starts before the first message instead of with it (about 1.2 s).
/// The hint is fire-and-forget: it never waits for the Host, a failure is only
/// logged (an older Host answers "Unknown command"), and nothing in the UI
/// observes it. At most one goes out per session per `interval`.
@MainActor
final class PickySessionWarmHintController {
#if compiler(>=6.2)
    /// See `PickySessionDockLayoutController.deinit` for why every `@MainActor`
    /// class an XCTest suite releases inline opts out of the synthesized
    /// isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}
#endif

    static let interval: TimeInterval = 30

    private let sendCommand: (PickyCommandEnvelope) async throws -> Void
    private let now: () -> Date
    private var lastHintAtBySessionID: [String: Date] = [:]

    init(
        sendCommand: @escaping (PickyCommandEnvelope) async throws -> Void,
        now: @escaping () -> Date = Date.init
    ) {
        self.sendCommand = sendCommand
        self.now = now
    }

    func hint(sessionID: String) {
        guard Self.isPickleSessionID(sessionID) else { return }
        let current = now()
        if let last = lastHintAtBySessionID[sessionID], current.timeIntervalSince(last) < Self.interval { return }
        lastHintAtBySessionID[sessionID] = current
        Task { @MainActor [sendCommand] in
            do {
                try await sendCommand(PickyCommandEnvelope(type: .warmSession, sessionId: sessionID))
            } catch {
                pickySessionLog("warm session hint failed session=\(sessionID) error=\(error)")
            }
        }
    }

    /// The main agent is not a Pickle and has no child to wake.
    private static func isPickleSessionID(_ sessionID: String) -> Bool {
        let trimmed = sessionID.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed != PickyCliCallerContext.mainAgentSessionID && trimmed != "main"
    }
}
