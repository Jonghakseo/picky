//
//  PickyMeetingRecordWindow.swift
//  Picky
//
//  When a planned meeting can be recorded now: from ten minutes before its start until it is over (one hour after the start when
//  the event has no end). Earlier, "start recording" would attach whatever is recorded now to a meeting that has not begun; the
//  meetings page, the calendar, the meeting card, and the dock all ask this one rule.
//

import Foundation

enum PickyMeetingRecordWindow {
    /// How long before its start a meeting can be recorded.
    static let leadTime: TimeInterval = 10 * 60
    /// How long an event without an end is taken to last.
    static let fallbackLength: TimeInterval = 60 * 60

    /// Where "now" sits against a planned meeting's record window. The meetings page, the calendar popover, and the dock all
    /// offer one thing per phase: the switch that records it by itself before the window, "start recording" inside it, and
    /// neither once it is over.
    enum Phase: Equatable {
        case notYet
        case open
        case over
    }

    /// An all-day event has no start to record at, so it is over for every purpose here.
    static func phase(start: Date, end: Date?, allDay: Bool = false, now: Date) -> Phase {
        guard !allDay else { return .over }
        let over = end ?? start.addingTimeInterval(fallbackLength)
        if now >= over { return .over }
        return now >= start.addingTimeInterval(-leadTime) ? .open : .notYet
    }

    static func contains(start: Date, end: Date?, allDay: Bool = false, now: Date) -> Bool {
        phase(start: start, end: end, allDay: allDay, now: now) == .open
    }

    /// A planned meeting's phase. One without an event has no time to wait for, so it stays `notYet` and keeps its switch; a
    /// meeting that is not planned has nothing left to start and is `over`.
    static func phase(_ meeting: PickyMeetingSummary, now: Date) -> Phase {
        guard meeting.status == .planned else { return .over }
        guard let event = meeting.event else { return .notYet }
        return phase(start: event.start, end: event.end, now: now)
    }

    /// A planned meeting is inside its window; a meeting without an event, or one that is not planned, never is.
    static func contains(_ meeting: PickyMeetingSummary, now: Date) -> Bool {
        phase(meeting, now: now) == .open
    }
}
