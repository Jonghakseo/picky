//
//  PickyAgentMemoryProtocol.swift
//  Picky
//
//  Memory payloads shared by the app and picky-agentd. agentd owns the `user`
//  and `project` memory files and the record of how each memory is used; see
//  agentd/src/features/memory/PROVENANCE.md.
//

import Foundation

enum PickyMemoryScope: String, Codable, Equatable, CaseIterable {
    /// Every project.
    case user
    /// One project, identified by `projectId`.
    case project
}

/// Recall priority. Agents consult `profile`, then `log`, then `note`.
enum PickyMemoryTier: String, Codable, Equatable, CaseIterable, Identifiable {
    case profile
    case log
    case note

    var id: String { rawValue }
}

struct PickyMemoryEntry: Codable, nonisolated Equatable, Identifiable {
    /// The 12-character ID `memory_recall` reports for the same entry.
    let memoryId: String
    let scope: PickyMemoryScope
    let projectId: String?
    let topic: String
    let title: String
    let content: String
    let tier: PickyMemoryTier
    /// Absent from an older daemon and from entries inside a stored cleanup proposal made before usage existed.
    var usage: PickyMemoryUsage? = nil
    /// Set by the daemon when the memory went unread long enough that memory cleanup is told about it.
    var cleanup: PickyMemoryCleanupSuggestion? = nil
    /// Changes the user forbade memory cleanup to make to it. Absent when none is on.
    var locks: PickyMemoryLocks? = nil

    var id: String { memoryId }
}

/// One change memory cleanup may be kept from making to a memory.
enum PickyMemoryLockKind: String, Codable, Equatable, CaseIterable, Identifiable {
    /// Its scope, project, and topic stay.
    case move
    /// Its title, content, and importance stay, and it is not merged.
    case edit
    /// It is not deleted and not merged into another memory.
    case delete

    var id: String { rawValue }
}

/// Cleanup locks of one memory. They bind memory cleanup only: the user and the agents' memory tools still change it.
struct PickyMemoryLocks: Codable, nonisolated Equatable {
    var move = false
    var edit = false
    var delete = false

    var isEmpty: Bool { !move && !edit && !delete }
    var kinds: [PickyMemoryLockKind] { PickyMemoryLockKind.allCases.filter { self[$0] } }

    subscript(kind: PickyMemoryLockKind) -> Bool {
        get {
            switch kind {
            case .move: move
            case .edit: edit
            case .delete: delete
            }
        }
        set {
            switch kind {
            case .move: move = newValue
            case .edit: edit = newValue
            case .delete: delete = newValue
            }
        }
    }
}

/// How one memory has been used. Times are ISO 8601. Counting starts at `trackedSince`.
struct PickyMemoryUsage: Codable, nonisolated Equatable {
    let savedAt: String?
    /// `savedAt` is the latest the memory can have been saved; it may be older.
    let savedAtApprox: Bool
    /// Last time an agent read the whole memory.
    let lastRecalledAt: String?
    let recallCount: Int
    let trackedSince: String?
    let lastIndexedAt: String?
    /// Conversations whose memory index listed it.
    let indexedSessionCount: Int
    let indexedSinceUseCount: Int
    let usedAfterIndexCount: Int
    let keptAt: String?
}

struct PickyMemoryCleanupSuggestion: Codable, nonisolated Equatable {
    /// Raw string so a newer daemon's reason still decodes.
    let reason: String
    let idleDays: Int
    let indexedSessions: Int
}

struct PickyMemoryProject: Codable, nonisolated Equatable, Identifiable {
    let projectId: String
    let displayName: String

    var id: String { projectId }
}

struct PickyMemorySnapshot: Codable, nonisolated Equatable {
    let baseDir: String
    let entries: [PickyMemoryEntry]
    let projects: [PickyMemoryProject]
    /// Paths relative to `baseDir` that exist but could not be read.
    let readErrors: [String]
}

/// `saveMemory` payload. With the command's `memoryId` it replaces that entry.
struct PickyMemoryDraft: Codable, nonisolated Equatable {
    var scope: PickyMemoryScope
    var projectId: String?
    var topic: String
    var title: String
    var content: String
    var tier: PickyMemoryTier
}

nonisolated struct PickyMemoryListEvent: Decodable, Equatable {
    let commandId: String
    let ok: Bool
    @PickyDaemonErrorText var errorMessage: String?
    let snapshot: PickyMemorySnapshot?
}

enum PickyMemoryOperation: String, Decodable, Equatable {
    case save
    case delete
    case lock
}

enum PickyMemoryErrorCode: String, Equatable {
    case notFound
    case duplicateTitle
    case invalid
    case busy
}

nonisolated struct PickyMemoryOperationCompletedEvent: Decodable, Equatable {
    let commandId: String
    let operation: PickyMemoryOperation
    let ok: Bool
    /// Raw string so a newer daemon's unknown code decodes as a generic failure.
    let errorCode: String?
    @PickyDaemonErrorText var errorMessage: String?
    let memory: PickyMemoryEntry?

    var code: PickyMemoryErrorCode? { errorCode.flatMap(PickyMemoryErrorCode.init(rawValue:)) }
}

nonisolated extension PickyEvent {
    static func decodeMemoryEvent(type: String, decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "memoryList": .memoryList(try PickyMemoryListEvent(from: decoder))
        case "memoryOperationCompleted": .memoryOperationCompleted(try PickyMemoryOperationCompletedEvent(from: decoder))
        case "memoryDreamingState": .memoryDreamingState(try PickyMemoryDreamingStateEvent(from: decoder))
        default: nil
        }
    }
}
