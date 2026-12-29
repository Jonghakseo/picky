//
//  PickyLocalCalendarProtocol.swift
//  Picky
//
//  Wire models for the calendar events the user keeps in Picky itself, on this Mac. The Host stores them and answers the commands
//  itself; nothing about them goes to Google or meeting mode. A client that names `localCalendar` in `registerAppCapabilities` is told
//  `localCalendarChanged` when it registers and after every change. Every command is answered with `localCalendarCommandResult` and an
//  `ack`, or with an `error`.
//
//  The TypeScript side is agentd/src/host/local-calendar-protocol.ts and agentd/src/domain/local-calendar.ts. Fixtures:
//  contracts/local-calendar/*.json.
//

import Foundation

/// A day without a time zone, `YYYY-MM-DD` in the Gregorian calendar whatever calendar the Mac shows.
nonisolated struct PickyCalendarDay: Codable, Equatable, Hashable, Comparable, Sendable {
    let text: String

    init(text: String) { self.text = text }

    /// The day `date` falls on in `calendar`'s time zone.
    init(_ date: Date, calendar: Calendar = .current) {
        let parts = Self.gregorian(calendar).dateComponents([.year, .month, .day], from: date)
        text = String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }

    init(from decoder: Decoder) throws { text = try decoder.singleValueContainer().decode(String.self) }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(text)
    }

    /// When the day, moved by `offset` days, starts in `calendar`'s time zone.
    func start(offset: Int = 0, calendar: Calendar = .current) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let gregorian = Self.gregorian(calendar)
        return gregorian.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2] + offset)).map(gregorian.startOfDay(for:))
    }

    static func < (lhs: Self, rhs: Self) -> Bool { lhs.text < rhs.text }

    private static func gregorian(_ calendar: Calendar) -> Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = calendar.timeZone
        return value
    }
}

/// Two instants, or the first and last day (both included) of an all-day event.
nonisolated enum PickyLocalCalendarTime: Codable, Equatable, Hashable, Sendable {
    case timed(start: Date, end: Date)
    case allDay(firstDay: PickyCalendarDay, lastDay: PickyCalendarDay)

    private enum CodingKeys: String, CodingKey { case allDay, start, end, firstDay, lastDay }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if try container.decode(Bool.self, forKey: .allDay) {
            self = .allDay(firstDay: try container.decode(PickyCalendarDay.self, forKey: .firstDay), lastDay: try container.decode(PickyCalendarDay.self, forKey: .lastDay))
        } else {
            self = .timed(start: try container.decode(Date.self, forKey: .start), end: try container.decode(Date.self, forKey: .end))
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .timed(let start, let end):
            try container.encode(false, forKey: .allDay)
            try container.encode(start, forKey: .start)
            try container.encode(end, forKey: .end)
        case .allDay(let firstDay, let lastDay):
            try container.encode(true, forKey: .allDay)
            try container.encode(firstDay, forKey: .firstDay)
            try container.encode(lastDay, forKey: .lastDay)
        }
    }
}

nonisolated struct PickyLocalCalendarEvent: Decodable, Equatable, Hashable, Sendable, Identifiable {
    /// `picky:<id>`.
    let id: String

    static func makeID() -> String { "picky:\(UUID().uuidString.lowercased())" }

    let title: String
    let time: PickyLocalCalendarTime
    let location: String?
    let notes: String?

    init(id: String, title: String, time: PickyLocalCalendarTime, location: String? = nil, notes: String? = nil) {
        self.id = id
        self.title = title
        self.time = time
        self.location = location
        self.notes = notes
    }
}

/// What the editor saves: every field, with an empty place or note for none.
nonisolated struct PickyLocalCalendarDraft: Codable, Equatable, Sendable {
    var title: String
    var time: PickyLocalCalendarTime
    var location: String
    var notes: String
}

nonisolated struct PickyLocalCalendarCommandResult: Decodable, Equatable, Sendable {
    let commandId: String
    let event: PickyLocalCalendarEvent?
    let events: [PickyLocalCalendarEvent]?
}

nonisolated enum PickyLocalCalendarMessage: Equatable, Sendable {
    /// Something about the events changed, here or from the CLI or an agent: read the shown days again.
    case changed
    case commandResult(PickyLocalCalendarCommandResult)
}

nonisolated enum PickyLocalCalendarEventDecoding {
    static func decodeIfLocalCalendar(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "localCalendarChanged": return .localCalendar(.changed)
        case "localCalendarCommandResult": return .localCalendar(.commandResult(try PickyLocalCalendarCommandResult(from: decoder)))
        default: return nil
        }
    }
}

/// The ids of these commands. Their failures concern only the calendar, so nothing else in the app reacts to the `error` of one.
nonisolated enum PickyLocalCalendarCommandID {
    private static let prefix = "localcal-cmd-"
    static func make() -> String { "\(prefix)\(UUID().uuidString)" }
    static func owns(_ commandID: String?) -> Bool { commandID?.hasPrefix(prefix) == true }
}

extension PickyCommandEnvelope {
    /// The events in `interval`: by instant for timed ones, and by the days it covers here for all-day ones.
    static func listLocalCalendarEvents(in interval: DateInterval, calendar: Calendar = .current, id: String = PickyLocalCalendarCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .listLocalCalendarEvents)
        command.from = interval.start
        command.to = interval.end
        command.firstDay = PickyCalendarDay(interval.start, calendar: calendar)
        command.lastDay = PickyCalendarDay(max(interval.start, interval.end.addingTimeInterval(-1)), calendar: calendar)
        return command
    }

    /// `eventId` stays the same when the same event is sent again, so a save whose answer was lost does not make a second event.
    static func addLocalCalendarEvent(_ eventId: String, _ draft: PickyLocalCalendarDraft, id: String = PickyLocalCalendarCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .addLocalCalendarEvent)
        command.eventId = eventId
        command.draft = draft
        return command
    }

    static func updateLocalCalendarEvent(_ eventId: String, to draft: PickyLocalCalendarDraft, id: String = PickyLocalCalendarCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .updateLocalCalendarEvent)
        command.eventId = eventId
        command.changes = draft
        return command
    }

    static func removeLocalCalendarEvent(_ eventId: String, id: String = PickyLocalCalendarCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .removeLocalCalendarEvent)
        command.eventId = eventId
        return command
    }
}
