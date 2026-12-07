//
//  PickyAlarmProtocol.swift
//  Picky
//
//  Wire models for alarms, mirroring `agentd/src/features/alarms/schema.ts`.
//  The primary daemon keeps the list and fires each alarm on its own clock;
//  the app shows ringing and missed alarms and sends the two user controls at
//  the bottom. Setting an alarm is the CLI's job (`picky alarm-add`).
//

import Foundation

enum PickyAlarmState: String, Codable, Equatable {
    case scheduled
    /// Its time came while the daemon was running. Shown until dismissed or snoozed.
    case ringing
    /// Its time passed while the Mac slept or Picky was closed.
    case missed
    case unknown

    init(from decoder: Decoder) throws {
        let rawValue = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: rawValue) ?? .unknown
    }
}

struct PickyAlarm: Codable, nonisolated Equatable, Identifiable {
    let id: String
    let message: String
    let label: String?
    let fireAt: Date
    let state: PickyAlarmState
    let createdAt: Date
    let firedAt: Date?
}

/// Payload of `alarmsUpdated`: the whole list, soonest first. Broadcast on
/// every change and once right after a client connects.
nonisolated struct PickyAlarmsUpdatedPayload: Decodable {
    let alarms: [PickyAlarm]
}

/// Payload of `alarmCommandResult`, the daemon's answer to one alarm command.
nonisolated struct PickyAlarmCommandResultPayload: Decodable {
    let commandId: String
    let alarm: PickyAlarm?
    let alarms: [PickyAlarm]
}

extension PickyCommandEnvelope {
    /// Dismisses a ringing or missed alarm, or cancels a scheduled one.
    static func removeAlarm(id: String) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .removeAlarm)
        command.alarmId = id
        return command
    }

    /// Rings the alarm again `minutes` from now.
    static func snoozeAlarm(id: String, minutes: Int) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .snoozeAlarm)
        command.alarmId = id
        command.minutes = minutes
        return command
    }
}
