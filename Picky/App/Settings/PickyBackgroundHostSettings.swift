//
//  PickyBackgroundHostSettings.swift
//  Picky
//
//  "Keep running after Picky quits" (`backgroundHost` in settings.json, docs/host-background-mode.md).
//  Off by default until the background Host ships on by default (decision D6). The file records the user's own
//  choice only, as `{ "enabled": Bool, "userChose": true }`: a user who never touched the switch follows the
//  build's default, and a user who turned it off stays off when that default changes.
//

import Foundation

struct PickyBackgroundHostSettings: Codable, Equatable {
    /// The user's own choice; nil until they flip the switch, and then the build decides.
    var choice: Bool?

    /// Whether the Host keeps running on its own. Setting it records the user's choice.
    var enabled: Bool {
        get { choice ?? Self.buildDefault }
        set { choice = newValue }
    }

    /// Off in every build for now (decision D6).
    static let buildDefault = false

    static let defaults = PickyBackgroundHostSettings()

    init(choice: Bool? = nil) {
        self.choice = choice
    }

    /// A user's explicit choice (tests and the switch).
    init(enabled: Bool) {
        self.choice = enabled
    }

    private enum CodingKeys: String, CodingKey { case enabled, userChose }

    /// `userChose` marks a value the user set. A `false` without the mark counts as no choice, so a later build
    /// whose default is on can tell it from a user who turned the switch off; a `true` was always a choice.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let stored = try? container.decodeIfPresent(Bool.self, forKey: .enabled)
        let userChose = (try? container.decodeIfPresent(Bool.self, forKey: .userChose)) ?? false
        if userChose {
            choice = stored
        } else {
            choice = stored == true ? true : nil
        }
    }

    /// Writes nothing until the user has chosen.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        guard let choice else { return }
        try container.encode(choice, forKey: .enabled)
        try container.encode(true, forKey: .userChose)
    }
}
