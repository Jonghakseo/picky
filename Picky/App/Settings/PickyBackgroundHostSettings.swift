//
//  PickyBackgroundHostSettings.swift
//  Picky
//
//  "Keep running after Picky quits" (`backgroundHost` in settings.json, docs/host-background-mode.md).
//  On by default (decision D6), including for every user whose settings were written before this default: the
//  file records the user's own choice only, as `{ "enabled": Bool, "userChose": true }`, so a user who never
//  touched the switch follows the default and a user who turned it off stays off. Only an installed release
//  build acts on it (`PickyBackgroundHostAvailability`); development builds, the unit test host, and the VM UI
//  gate stay in `appChild` whatever it says (`PickyHostLifetimeMode.resolve`).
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

    /// On (decision D6). Development builds never act on it: they are not `.available`.
    static let buildDefault = true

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
