//
//  PickyCoreSettingsProtocol.swift
//  Picky
//
//  Wire models for the settings the primary daemon owns
//  (docs/multi-platform-plan.md section 5.3). Values are keyed by
//  `PickyCoreSettingKey` raw values and use the same encoding as the
//  app's own settings.json, whose copy the app hands over once.
//

import Foundation

/// The daemon's core settings. `settings` holds every key. `unsetKeys` lists
/// the keys no client has set yet; they hold the daemon's default until the
/// app hands over its copy. `commandId` names the seed or update command whose
/// result this is, also when it changed nothing.
nonisolated struct PickyCoreSettingsSnapshot: Decodable, Equatable {
    let revision: Int
    let settings: [String: JSONValue]
    let unsetKeys: [String]
    let commandId: String?

    init(revision: Int, settings: [String: JSONValue], unsetKeys: [String] = [], commandId: String? = nil) {
        self.revision = revision
        self.settings = settings
        self.unsetKeys = unsetKeys
        self.commandId = commandId
    }

    private enum CodingKeys: String, CodingKey {
        case revision, settings, unsetKeys, commandId
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        revision = try container.decode(Int.self, forKey: .revision)
        settings = try container.decode([String: JSONValue].self, forKey: .settings)
        unsetKeys = try container.decodeIfPresent([String].self, forKey: .unsetKeys) ?? []
        commandId = try container.decodeIfPresent(String.self, forKey: .commandId)
    }
}

extension PickyCommandEnvelope {
    static func getCoreSettings() -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .getCoreSettings)
    }

    /// Hands the app's copy over once. The daemon takes only the keys no client
    /// has set, and keeps its default for a value it cannot use.
    static func seedCoreSettings(_ values: [String: JSONValue]) -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .seedCoreSettings, value: .object(values))
    }

    static func updateCoreSettings(_ patch: [String: JSONValue]) -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .updateCoreSettings, value: .object(patch))
    }
}
