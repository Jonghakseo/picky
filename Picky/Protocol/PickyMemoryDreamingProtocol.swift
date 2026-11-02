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

struct PickyMemoryDreamChange: Codable, Equatable, Identifiable {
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

    var changeKind: PickyMemoryDreamChangeKind { PickyMemoryDreamChangeKind(rawValue: kind) ?? .update }
}

struct PickyMemoryDreamProposal: Codable, Equatable, Identifiable {
    let id: String
    let createdAt: String
    let sessionsReviewed: Int
    let memoriesReviewed: Int
    let changes: [PickyMemoryDreamChange]
}

struct PickyMemoryDreamLastRun: Codable, Equatable {
    let finishedAt: String
    /// `noChanges`, `proposed`, `autoApplied`, `failed`, or `cancelled`.
    let outcome: String
    let sessionsReviewed: Int
    let memoriesReviewed: Int
    let autoAppliedCount: Int
    let proposedCount: Int
    let errorMessage: String?
}

struct PickyMemoryDreamUndo: Codable, Equatable {
    let backupId: String
    let appliedAt: String
    let changeCount: Int
    /// `auto` or `review`.
    let source: String
    /// What the batch changed. A masked secret's original text is never included. Absent from older daemons.
    var changes: [PickyMemoryDreamChange]? = nil
}

struct PickyMemoryDreamUndoResult: Codable, Equatable {
    let at: String
    let restored: Int
    let skipped: Int
}

struct PickyMemoryDreamRunning: Codable, Equatable {
    let startedAt: String
    let sessionCount: Int
}

struct PickyMemoryDreamingState: Codable, Equatable {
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
    /// Automatic cleanup stopped after repeated failures; a manual run resumes it.
    var paused: Bool? = nil
}

nonisolated struct PickyMemoryDreamingStateEvent: Decodable, Equatable {
    /// Nil on a broadcast that no command asked for.
    let commandId: String?
    let ok: Bool
    let errorMessage: String?
    let state: PickyMemoryDreamingState
}
