//
//  PickySubagentRolesProtocol.swift
//  Picky
//
//  Wire models for subagent roles and the subagent switch (Hub > Plugins),
//  mirroring `agentd/src/features/subagents/schema.ts`. The primary daemon
//  keeps the roles and writes the files a Pickle's subagent runs read; every
//  command is answered with `subagentsResult` carrying the whole state.
//

import Foundation

/// One role a Pickle can hand work to.
nonisolated struct PickySubagentRole: Codable, Equatable, Identifiable, Sendable {
    let name: String
    /// What the role is for. English for a built-in role; the Hub shows its own wording for those.
    let description: String
    let tier: PickyMainTaskTier
    let prompt: String
    let builtin: Bool
    /// A built-in role whose tier or prompt differs from the shipped one.
    let modified: Bool
    /// Skills installed with subagents that delegate to this role.
    let usedBySkills: [String]

    var id: String { name }
}

/// A built-in role the user deleted, which `restoreSubagentRole` brings back.
nonisolated struct PickyDeletedSubagentRole: Codable, Equatable, Identifiable, Sendable {
    let name: String
    let description: String
    let usedBySkills: [String]

    var id: String { name }
}

nonisolated struct PickySubagentsState: Codable, Equatable, Sendable {
    /// Off: Pickles get no subagent tool.
    let enabled: Bool
    let roles: [PickySubagentRole]
    let deletedBuiltins: [PickyDeletedSubagentRole]
}

/// Why the daemon refused to save or delete a role.
nonisolated enum PickySubagentRoleErrorCode: String, Codable, Equatable, Sendable {
    case invalidName = "invalid_name"
    case nameTaken = "name_taken"
    case missingDescription = "missing_description"
    case missingPrompt = "missing_prompt"
    case tooLong = "too_long"
    case notFound = "not_found"
    case builtinName = "builtin_name"
    case notBuiltin = "not_builtin"
    case unknown

    init(from decoder: Decoder) throws {
        let rawValue = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: rawValue) ?? .unknown
    }
}

/// Payload of `subagentsResult`, the answer to every subagent command.
nonisolated struct PickySubagentsResultEvent: Decodable, Equatable, Sendable {
    let commandId: String
    let ok: Bool
    let errorCode: PickySubagentRoleErrorCode?
    @PickyDaemonErrorText var errorMessage: String?
    let state: PickySubagentsState?
}

extension PickyCommandEnvelope {
    static func getSubagents() -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .getSubagents)
    }

    static func setSubagentsEnabled(_ enabled: Bool) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .setSubagentsEnabled)
        command.enabled = enabled
        return command
    }

    /// Saves a role. A built-in name edits that built-in's tier and prompt; any other name creates or replaces a role the
    /// user wrote, and `originalName` renames one.
    static func saveSubagentRole(name: String, originalName: String? = nil, description: String? = nil, tier: PickyMainTaskTier, prompt: String) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .saveSubagentRole)
        command.name = name
        command.originalName = originalName
        command.description = description
        command.tier = tier
        command.prompt = prompt
        return command
    }

    static func deleteSubagentRole(name: String) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .deleteSubagentRole)
        command.name = name
        return command
    }

    /// Puts a built-in role back as shipped: undeletes it and drops the user's edits.
    static func restoreSubagentRole(name: String) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .restoreSubagentRole)
        command.name = name
        return command
    }
}
