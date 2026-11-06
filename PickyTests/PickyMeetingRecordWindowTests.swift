//
//  PickyMeetingRecordWindowTests.swift
//  PickyTests
//
//  When a planned meeting can be recorded now: ten minutes before its start until its end, an hour after the start when it has no
//  end. The meetings page, the calendar, the meeting card, and the dock share this rule.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingRecordWindowTests {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private func minutes(_ value: Double) -> TimeInterval { value * 60 }

    @Test func theWindowOpensTenMinutesBeforeTheStartAndClosesAtTheEnd() {
        let end = start.addingTimeInterval(minutes(45))
        func open(_ offsetMinutes: Double) -> Bool {
            PickyMeetingRecordWindow.contains(start: start, end: end, now: start.addingTimeInterval(minutes(offsetMinutes)))
        }
        #expect(!open(-10.5))
        #expect(open(-10))
        #expect(open(-1))
        #expect(open(0))
        #expect(open(44.5))
        #expect(!open(45))
        #expect(!open(120))
    }

    @Test func anEventWithoutAnEndLastsAnHour() {
        func open(_ offsetMinutes: Double) -> Bool {
            PickyMeetingRecordWindow.contains(start: start, end: nil, now: start.addingTimeInterval(minutes(offsetMinutes)))
        }
        #expect(open(59))
        #expect(!open(60))
    }

    @Test func anAllDayEventIsNeverRecordableFromItsWindow() {
        #expect(!PickyMeetingRecordWindow.contains(start: start, end: start.addingTimeInterval(minutes(24 * 60)), allDay: true, now: start.addingTimeInterval(minutes(5))))
    }

    @Test func onlyAPlannedMeetingWithAnEventHasAWindow() {
        let event = PickyMeetingCalendarEvent(title: "Design review", start: start, end: start.addingTimeInterval(minutes(30)))
        let now = start.addingTimeInterval(minutes(-5))
        func meeting(_ status: PickyMeetingStatus, event: PickyMeetingCalendarEvent?) -> PickyMeetingSummary {
            PickyMeetingSummary(id: "m", title: "Design review", source: .planned, status: status, event: event, createdAt: start)
        }
        #expect(PickyMeetingRecordWindow.contains(meeting(.planned, event: event), now: now))
        #expect(!PickyMeetingRecordWindow.contains(meeting(.planned, event: nil), now: now))
        #expect(!PickyMeetingRecordWindow.contains(meeting(.recording, event: event), now: now))
        #expect(!PickyMeetingRecordWindow.contains(meeting(.ready, event: event), now: now))
    }
}
