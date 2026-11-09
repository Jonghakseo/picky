//
//  PickyInboxSettings.swift
//  Picky
//
//  The inbox (수신함) choices this Mac keeps in settings.json, as `inbox` (`reminders` in files 0.20.7 and 0.20.8-beta.1 wrote).
//

import Foundation

struct PickyInboxSettings: Codable, Equatable {
    /// Whether an item reaching the inbox shows in the dock for a moment, or as a macOS banner while the dock is hidden
    /// or minimized. The menu bar count and the inbox list do not depend on it.
    var arrivalNotices: Bool

    static let defaults = PickyInboxSettings(arrivalNotices: true)

    init(arrivalNotices: Bool = true) {
        self.arrivalNotices = arrivalNotices
    }

    private enum CodingKeys: String, CodingKey { case arrivalNotices }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        arrivalNotices = (try? container.decodeIfPresent(Bool.self, forKey: .arrivalNotices)) ?? Self.defaults.arrivalNotices
    }
}
