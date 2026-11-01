//
//  PickyAgentMemoryProtocol.swift
//  Picky
//
//  Memory Layer payloads shared by the app and picky-agentd. agentd reads and
//  edits the extension's `user` and `project` memory files; see
//  agentd/src/features/memory/PROVENANCE.md.
//

import Foundation

enum PickyMemoryScope: String, Codable, Equatable, CaseIterable {
    /// Every project.
    case user
    /// One project, identified by `projectId`.
    case project
}

/// Recall priority. The extension consults `profile`, then `log`, then `note`.
enum PickyMemoryTier: String, Codable, Equatable, CaseIterable, Identifiable {
    case profile
    case log
    case note

    var id: String { rawValue }
}

struct PickyMemoryEntry: Codable, Equatable, Identifiable {
    /// The 12-character ID `memory_recall` reports for the same entry.
    let memoryId: String
    let scope: PickyMemoryScope
    let projectId: String?
    let topic: String
    let title: String
    let content: String
    let tier: PickyMemoryTier

    var id: String { memoryId }
}

struct PickyMemoryProject: Codable, Equatable, Identifiable {
    let projectId: String
    let displayName: String

    var id: String { projectId }
}

struct PickyMemorySnapshot: Codable, Equatable {
    let baseDir: String
    let entries: [PickyMemoryEntry]
    let projects: [PickyMemoryProject]
    /// Paths relative to `baseDir` that exist but could not be read.
    let readErrors: [String]
}

/// `saveMemory` payload. With the command's `memoryId` it replaces that entry.
struct PickyMemoryDraft: Codable, Equatable {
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
    let errorMessage: String?
    let snapshot: PickyMemorySnapshot?
}

enum PickyMemoryOperation: String, Decodable, Equatable {
    case save
    case delete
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
    let errorMessage: String?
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
