//
//  PickyBackgroundHostSettings.swift
//  Picky
//
//  Whether the Host keeps running on its own, apart from the app (`backgroundHost.enabled` in settings.json,
//  docs/host-background-mode.md). Off by default; `PICKY_BACKGROUND_HOST` overrides it for one launch.
//

import Foundation

struct PickyBackgroundHostSettings: Codable, Equatable {
    /// When on, the app attaches to a Host that is already running and leaves it running when it quits.
    var enabled: Bool

    static let defaults = PickyBackgroundHostSettings(enabled: false)

    init(enabled: Bool = false) {
        self.enabled = enabled
    }

    private enum CodingKeys: String, CodingKey { case enabled }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        enabled = (try? container.decodeIfPresent(Bool.self, forKey: .enabled)) ?? Self.defaults.enabled
    }
}
