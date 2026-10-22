//
//  PickySessionExclusiveOperationGate.swift
//  Picky
//
//  Serializes the per-session operations the app itself starts that must never
//  interleave for one session id: deleting it and renaming a Pickle.
//
//  The Host and the daemon that holds a session's write lease order what reaches
//  the session's files (the Host also orders a new Pickle's creation against every
//  other command for it). This gate orders what the app sends. A delete that starts
//  while a rename is in flight could resurrect or revive state the rename was based
//  on, and a rename whose outcome is unknown (the owner never answered) must not be
//  followed by another operation on that session. The gate refuses the second
//  operation outright instead of queueing it: a rename that silently waits behind a
//  delete would report success against an owner that has changed underneath it.
//

import Foundation

@MainActor
final class PickySessionExclusiveOperationGate {
    enum Operation: String, Equatable {
        case delete
        case rename
    }

    private var active: [String: Operation] = [:]

    func current(for sessionID: String) -> Operation? { active[sessionID] }

    func begin(_ operation: Operation, sessionID: String) throws {
        if let current = active[sessionID] {
            throw PickyCliSessionError.sessionOperationBusy(sessionId: sessionID, operation: current.rawValue)
        }
        active[sessionID] = operation
    }

    /// Releases only an entry this caller still owns, so a late `end` from a
    /// superseded operation cannot unlock someone else's section.
    func end(_ operation: Operation, sessionID: String) {
        guard active[sessionID] == operation else { return }
        active[sessionID] = nil
    }

    func run<T>(_ operation: Operation, sessionID: String, body: () async throws -> T) async throws -> T {
        try begin(operation, sessionID: sessionID)
        defer { end(operation, sessionID: sessionID) }
        return try await body()
    }
}
