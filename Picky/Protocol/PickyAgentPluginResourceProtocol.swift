//
//  PickyAgentPluginResourceProtocol.swift
//  Picky
//
//  Installed extensions and skills as picky-agentd resolves them from Pi's
//  agent directory (packages and local folders), plus one project folder's
//  additions. agentd also turns them on or off in Pi's settings.
//

import Foundation

enum PickyPluginResourceKind: String, Codable, Equatable, CaseIterable, Sendable {
    case `extension`
    case skill
}

struct PickyPluginResource: Decodable, nonisolated Equatable, Identifiable, Sendable {
    enum Origin: String, Decodable, Equatable, Sendable {
        case package
        case local

        init(from decoder: Decoder) throws {
            self = Origin(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .local
        }
    }

    enum Scope: String, Decodable, Equatable, Sendable {
        case user
        case project

        /// Anything a newer daemon adds is shown read-only, like a project resource.
        init(from decoder: Decoder) throws {
            self = Scope(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .project
        }
    }

    enum Removal: String, Decodable, Equatable, Sendable {
        /// Uninstall through Pi's package manager.
        case package
        /// Move `trashPath` to the Trash.
        case trash
        case none

        init(from decoder: Decoder) throws {
            self = Removal(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .none
        }
    }

    struct Shadow: Decodable, nonisolated Equatable, Sendable {
        let name: String
        let path: String
    }

    let id: String
    /// Nil for a kind this app does not know; such rows are not shown.
    let kind: PickyPluginResourceKind?
    let origin: Origin
    let scope: Scope
    let source: String
    let name: String
    let packageName: String?
    let version: String?
    let description: String?
    /// Package root, extension folder or file, or skill folder.
    let path: String
    let baseDir: String?
    let enabled: Bool
    let skills: [String]
    let tools: [String]
    let commands: [String]
    let events: [String]
    let loadError: String?
    let shadowedBy: Shadow?
    let removal: Removal
    let trashPath: String?

    enum CodingKeys: String, CodingKey {
        case id, kind, origin, scope, source, name, packageName, version, description, path, baseDir, enabled
        case skills, tools, commands, events, loadError, shadowedBy, removal, trashPath
    }

    init(
        id: String,
        kind: PickyPluginResourceKind?,
        origin: Origin,
        scope: Scope = .user,
        source: String,
        name: String,
        packageName: String? = nil,
        version: String? = nil,
        description: String? = nil,
        path: String,
        baseDir: String? = nil,
        enabled: Bool = true,
        skills: [String] = [],
        tools: [String] = [],
        commands: [String] = [],
        events: [String] = [],
        loadError: String? = nil,
        shadowedBy: Shadow? = nil,
        removal: Removal = .none,
        trashPath: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.origin = origin
        self.scope = scope
        self.source = source
        self.name = name
        self.packageName = packageName
        self.version = version
        self.description = description
        self.path = path
        self.baseDir = baseDir
        self.enabled = enabled
        self.skills = skills
        self.tools = tools
        self.commands = commands
        self.events = events
        self.loadError = loadError
        self.shadowedBy = shadowedBy
        self.removal = removal
        self.trashPath = trashPath
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        kind = PickyPluginResourceKind(rawValue: try container.decode(String.self, forKey: .kind))
        origin = try container.decode(Origin.self, forKey: .origin)
        scope = try container.decode(Scope.self, forKey: .scope)
        source = try container.decode(String.self, forKey: .source)
        name = try container.decode(String.self, forKey: .name)
        packageName = try container.decodeIfPresent(String.self, forKey: .packageName)
        version = try container.decodeIfPresent(String.self, forKey: .version)
        description = try container.decodeIfPresent(String.self, forKey: .description)
        path = try container.decode(String.self, forKey: .path)
        baseDir = try container.decodeIfPresent(String.self, forKey: .baseDir)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        skills = try container.decodeIfPresent([String].self, forKey: .skills) ?? []
        tools = try container.decodeIfPresent([String].self, forKey: .tools) ?? []
        commands = try container.decodeIfPresent([String].self, forKey: .commands) ?? []
        events = try container.decodeIfPresent([String].self, forKey: .events) ?? []
        loadError = try container.decodeIfPresent(String.self, forKey: .loadError)
        shadowedBy = try container.decodeIfPresent(Shadow.self, forKey: .shadowedBy)
        removal = try container.decode(Removal.self, forKey: .removal)
        trashPath = try container.decodeIfPresent(String.self, forKey: .trashPath)
    }
}

nonisolated struct PickyPluginResourceListEvent: Decodable, Equatable, Sendable {
    struct Folder: Decodable, Equatable, Sendable {
        let path: String
        let resources: [PickyPluginResource]
    }

    let commandId: String
    let ok: Bool
    let agentDir: String?
    /// A live main-agent session supplied load errors and registrations.
    let live: Bool
    let resources: [PickyPluginResource]
    let folder: Folder?
    @PickyDaemonErrorText var errorMessage: String?
}

enum PickyPluginResourceErrorCode: String, Equatable, Sendable {
    /// The resource is no longer installed.
    case notFound
    /// Pi kept the previous state after the settings write.
    case unchanged
}

nonisolated struct PickyPluginResourceOperationCompletedEvent: Decodable, Equatable, Sendable {
    let requestId: String
    let resourceId: String
    let ok: Bool
    /// Raw string so a newer daemon's unknown code decodes as a generic failure.
    let errorCode: String?
    @PickyDaemonErrorText var errorMessage: String?

    var code: PickyPluginResourceErrorCode? { errorCode.flatMap(PickyPluginResourceErrorCode.init(rawValue:)) }
}
