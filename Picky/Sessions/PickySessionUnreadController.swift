//
//  PickySessionUnreadController.swift
//  Picky
//
//  The unread dots this Mac shows. The daemon that owns a session decides its
//  `unread` field (agentd `domain/session-unread.ts`), so the phone and the CLI
//  see the same mark. A read made here hides the dot at once and keeps it hidden
//  until the daemon's clear arrives, so reading a session never makes the dot
//  flicker back while the command is in flight.
//

import Foundation

/// Pure visibility rules for unread dots; `PickySessionUnreadController` owns the effects.
struct PickySessionUnreadMarks: Equatable {
    /// Sessions whose dot is visible now.
    private(set) var shown: Set<String> = []
    /// Reads sent from this Mac whose daemon-side clear has not been projected yet.
    private var pendingReads: Set<String> = []

    /// Applies the daemon's mark for one session. An archived session never
    /// shows a dot. Returns true when `shown` changed.
    mutating func apply(sessionID: String, daemonUnread: Bool, archived: Bool) -> Bool {
        let unread = daemonUnread && !archived
        // A projected clear settles the read this Mac sent, and a later mark is
        // a new episode the user has not seen yet.
        if !unread { pendingReads.remove(sessionID) }
        return setShown(sessionID, unread && !pendingReads.contains(sessionID))
    }

    /// Hides the dot of a session the user just looked at. Returns false when no
    /// dot was shown, so the caller sends no read command.
    mutating func beginRead(sessionID: String) -> Bool {
        guard shown.contains(sessionID) else { return false }
        pendingReads.insert(sessionID)
        shown.remove(sessionID)
        return true
    }

    /// The read never reached the daemon: show its current mark again.
    mutating func failRead(sessionID: String, daemonUnread: Bool, archived: Bool) -> Bool {
        pendingReads.remove(sessionID)
        return apply(sessionID: sessionID, daemonUnread: daemonUnread, archived: archived)
    }

    /// Drops sessions that no longer exist. Returns true when `shown` changed.
    mutating func forget(sessionIDs: some Sequence<String>) -> Bool {
        var changed = false
        for sessionID in sessionIDs {
            pendingReads.remove(sessionID)
            changed = setShown(sessionID, false) || changed
        }
        return changed
    }

    /// Keeps only sessions in `knownSessionIDs`. Returns true when `shown` changed.
    mutating func retain(knownSessionIDs: Set<String>) -> Bool {
        forget(sessionIDs: shown.union(pendingReads).subtracting(knownSessionIDs))
    }

    private mutating func setShown(_ sessionID: String, _ visible: Bool) -> Bool {
        if visible { return shown.insert(sessionID).inserted }
        return shown.remove(sessionID) != nil
    }
}

/// Owns the unread marks for the session list facade and sends reads to the
/// session's owning daemon. The facade keeps publishing `unreadSessionIDs`;
/// `publish` runs only when the visible set actually changes.
@MainActor
final class PickySessionUnreadController {
#if compiler(>=6.2)
    /// See `PickySessionDockLayoutController.deinit` for why every `@MainActor`
    /// class an XCTest suite releases inline opts out of the synthesized
    /// isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}
#endif

    /// The daemon's current mark for a session, read again after a failed read.
    typealias CurrentMark = (_ sessionID: String) -> (unread: Bool, archived: Bool)

    private var marks = PickySessionUnreadMarks()
    private let sendCommand: (PickyCommandEnvelope) async throws -> Void
    private let currentMark: CurrentMark
    private let publish: (Set<String>) -> Void

    init(
        sendCommand: @escaping (PickyCommandEnvelope) async throws -> Void,
        currentMark: @escaping CurrentMark,
        publish: @escaping (Set<String>) -> Void
    ) {
        self.sendCommand = sendCommand
        self.currentMark = currentMark
        self.publish = publish
    }

    func apply(sessionID: String, daemonUnread: Bool, archived: Bool) {
        publishIfChanged(marks.apply(sessionID: sessionID, daemonUnread: daemonUnread, archived: archived))
    }

    func forget(sessionIDs: some Sequence<String>) {
        publishIfChanged(marks.forget(sessionIDs: sessionIDs))
    }

    func retain(knownSessionIDs: Set<String>) {
        publishIfChanged(marks.retain(knownSessionIDs: knownSessionIDs))
    }

    /// Hides the dot now and tells the owning daemon. A failed send shows the
    /// daemon's current mark again instead of leaving the dot hidden for good.
    func markRead(sessionID: String) {
        guard marks.beginRead(sessionID: sessionID) else { return }
        publish(marks.shown)
        Task { @MainActor [weak self] in
            do {
                try await self?.sendCommand(PickyCommandEnvelope(type: .markSessionRead, sessionId: sessionID))
            } catch {
                pickySessionLog("mark session read failed session=\(sessionID) error=\(error)")
                guard let self else { return }
                let mark = currentMark(sessionID)
                publishIfChanged(marks.failRead(sessionID: sessionID, daemonUnread: mark.unread, archived: mark.archived))
            }
        }
    }

    private func publishIfChanged(_ changed: Bool) {
        guard changed else { return }
        publish(marks.shown)
    }
}
