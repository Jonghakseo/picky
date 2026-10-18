//
//  PickyCoreSettingsProtocol.swift
//  Picky
//
//  Wire models for the settings the primary daemon owns
//  (docs/multi-platform-plan.md section 5.3). Values are keyed by
//  `PickyCoreSettingKey` raw values and use the same encoding as the
//  app's own settings.json, which seeds them.
//

import Foundation

/// The daemon's core settings. `settings` is nil until the app seeded them.
struct PickyCoreSettingsSnapshot: Decodable, Equatable {
    let revision: Int
    let settings: [String: JSONValue]?
}

extension PickyCommandEnvelope {
    static func getCoreSettings() -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .getCoreSettings)
    }

    /// Hands the app's current values to a daemon that has none yet; a later seed is ignored.
    static func seedCoreSettings(_ values: [String: JSONValue]) -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .seedCoreSettings, value: .object(values))
    }

    static func updateCoreSettings(_ patch: [String: JSONValue]) -> PickyCommandEnvelope {
        PickyCommandEnvelope(type: .updateCoreSettings, value: .object(patch))
    }
}
