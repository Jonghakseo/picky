//
//  PickyHubVirtualMeetingSettings.swift
//  Picky
//
//  What the virtual meeting start sheet remembers on this Mac, in settings.json as `virtualMeeting`: the other side and the way of
//  talking used last, so the next sheet opens on them (docs/virtual-meeting-implementation.md 6.4). Written when a conversation
//  starts, never while the sheet is edited.
//

import Foundation

struct PickyVirtualMeetingSettings: Codable, Equatable {
    /// The saved persona used last; nil for Picky as itself (and after a one-time persona).
    var personaID: String?
    var mode: PickyMeetingTalkMode

    static let defaults = PickyVirtualMeetingSettings(personaID: nil, mode: .pushToTalk)

    init(personaID: String? = nil, mode: PickyMeetingTalkMode = .pushToTalk) {
        self.personaID = personaID
        self.mode = mode
    }

    private enum CodingKeys: String, CodingKey { case personaID, mode }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        personaID = try? container.decodeIfPresent(String.self, forKey: .personaID)
        mode = (try? container.decodeIfPresent(PickyMeetingTalkMode.self, forKey: .mode)) ?? Self.defaults.mode
    }
}
