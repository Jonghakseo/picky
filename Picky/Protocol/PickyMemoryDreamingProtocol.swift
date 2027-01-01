//
//  PickyMemoryDreamingProtocol.swift
//  Picky
//
//  Memory cleanup ("dreaming") payloads shared by the app and picky-agentd.
//  The primary daemon runs cleanup and owns its state; the Hub's Memory page
//  shows the state, toggles it, and applies, discards, or undoes changes.
//  See agentd/src/features/memory-dreaming/ and docs/memory-dreaming.md.
//

import Foundation

enum PickyMemoryDreamChangeKind: String, Codable, Equatable {
    case merge, update, add, move, delete, redact
}

struct PickyMemoryDreamChange: Codable, nonisolated Equatable, Identifiable {
    let id: String
    /// Raw string so a newer daemon's kind still decodes; unknown kinds show as an update.
    let kind: String
    let principle: String
    let title: String
    let reason: String
    let evidence: String
    let removes: [PickyMemoryEntry]
    let adds: [PickyMemoryDraft]
    /// A memory it replaces changed or disappeared since it was proposed.
    let stale: Bool
    /// The lock that keeps it from being applied (`move`, `edit`, or `delete`): the user locked one of its memories
    /// after it was proposed. Absent otherwise, and from older daemons.
    var locked: String? = nil

    var lockedKind: PickyMemoryLockKind? { locked.flatMap(PickyMemoryLockKind.init(rawValue:)) }
    /// Neither changed since nor locked: it can be selected and applied.
    var isApplicable: Bool { !stale && locked == nil }
    /// The lock that would keep cleanup from proposing this again, for the review's lock button. Nil for a change
    /// with no existing memory to lock (a new memory) and for a masked secret, which no lock holds back.
    var lockToOffer: PickyMemoryLockKind? {
        guard !removes.isEmpty else { return nil }
        switch changeKind {
        case .move: return .move
        case .delete: return .delete
        case .update, .merge: return .edit
        case .add, .redact: return nil
        }
    }

    var changeKind: PickyMemoryDreamChangeKind { PickyMemoryDreamChangeKind(rawValue: kind) ?? .update }
}

struct PickyMemoryDreamProposal: Codable, nonisolated Equatable, Identifiable {
    let id: String
    let createdAt: String
    let sessionsReviewed: Int
    let memoriesReviewed: Int
    let changes: [PickyMemoryDreamChange]
}

struct PickyMemoryDreamLastRun: Codable, nonisolated Equatable {
    let finishedAt: String
    /// `noChanges`, `proposed`, `autoApplied`, `failed`, or `cancelled`.
    let outcome: String
    let sessionsReviewed: Int
    let memoriesReviewed: Int
    let autoAppliedCount: Int
    let proposedCount: Int
    @PickyDaemonErrorText var errorMessage: String?
    /// Suggestions the model made that a memory's lock forbade; they were dropped. Absent from older daemons.
    var lockedOutCount: Int? = nil
}

/// Conversation summaries that left a full queue before any cleanup read them.
struct PickyMemoryDreamDropped: Codable, nonisolated Equatable {
    let compactions: Int
    let archives: Int

    var total: Int { compactions + archives }
}

/// One finished cleanup in the history.
struct PickyMemoryDreamRun: Codable, nonisolated Equatable {
    let finishedAt: String
    let outcome: String
    let sessionsReviewed: Int
    let memoriesReviewed: Int
    let autoAppliedCount: Int
    let proposedCount: Int
    @PickyDaemonErrorText var errorMessage: String?
    /// Why it started: `quiet`, `deadline`, `queueFull`, or `manual`.
    let trigger: String
    /// Dropped between the end of the run before this one and the end of this one.
    let dropped: PickyMemoryDreamDropped
}

/// What automatic cleanup is waiting for.
struct PickyMemoryDreamSchedule: Codable, nonisolated Equatable {
    /// `quiet`, `interval` (until `notBefore`), `review`, `retry` (once a day after repeated failures),
    /// `conversations` (nothing to clean up after), or `nextCheck`.
    let waitingFor: String
    let notBefore: String?
    /// The next cleanup starts by this time, whatever it is waiting for. Nil with nothing queued.
    let runBy: String?
}

/// The user's feedback on what cleanup suggests, in their words. Every cleanup reads all rules as instructions.
struct PickyMemoryDreamRule: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let createdAt: String
    /// The suggestion it was written on; nil for a rule written by itself.
    let origin: String?
}

struct PickyMemoryDreamUndo: Codable, nonisolated Equatable {
    let backupId: String
    let appliedAt: String
    let changeCount: Int
    /// `auto` or `review`.
    let source: String
    /// What the batch changed. A masked secret's original text is never included. Absent from older daemons.
    var changes: [PickyMemoryDreamChange]? = nil
}

struct PickyMemoryDreamUndoResult: Codable, nonisolated Equatable {
    let at: String
    let restored: Int
    let skipped: Int
}

struct PickyMemoryDreamRunning: Codable, nonisolated Equatable {
    let startedAt: String
    let sessionCount: Int
}

struct PickyMemoryDreamingState: Codable, nonisolated Equatable {
    /// Memory Layer is installed.
    let available: Bool
    let enabled: Bool
    let running: PickyMemoryDreamRunning?
    let lastRun: PickyMemoryDreamLastRun?
    let proposal: PickyMemoryDreamProposal?
    let undo: PickyMemoryDreamUndo?
    let lastUndo: PickyMemoryDreamUndoResult?
    /// Conversations waiting for the next cleanup: compactions and archived Pickles. Absent from older daemons.
    var pendingCompactions: Int? = nil
    /// Automatic cleanup failed repeatedly and tries again only once a day, until a run succeeds.
    var paused: Bool? = nil
    /// The user's cleanup rules, oldest first. Absent from older daemons.
    var rules: [PickyMemoryDreamRule]? = nil
    /// Finished runs, newest first. Absent from older daemons, like the two below.
    var runs: [PickyMemoryDreamRun]? = nil
    var droppedSinceLastRun: PickyMemoryDreamDropped? = nil
    /// Nil while cleanup is off or running.
    var schedule: PickyMemoryDreamSchedule? = nil
}

nonisolated struct PickyMemoryDreamingStateEvent: Decodable, Equatable {
    /// Nil on a broadcast that no command asked for.
    let commandId: String?
    let ok: Bool
    @PickyDaemonErrorText var errorMessage: String?
    let state: PickyMemoryDreamingState
}
