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

    static func contains(start: Date, end: Date?, allDay: Bool = false, now: Date) -> Bool {
        guard !allDay else { return false }
        let over = end ?? start.addingTimeInterval(fallbackLength)
        return now >= start.addingTimeInterval(-leadTime) && now < over
    }

    /// A planned meeting is inside its window; a meeting without an event, or one that is not planned, never is.
    static func contains(_ meeting: PickyMeetingSummary, now: Date) -> Bool {
        guard meeting.status == .planned, let event = meeting.event else { return false }
        return contains(start: event.start, end: event.end, now: now)
    }
}
