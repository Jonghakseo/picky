//
//  PickyHubInboxReminderMenuTests.swift
//  PickyTests
//
//  "Remind me again" and "change time" in the inbox use the composer's send-timing menu; these pin what differs:
//  no "after this reply" row, the picked row's arrival time, and the Host's 90-day limit in "Custom time".
//

import Foundation
import Testing
@testable import Picky

struct PickyHubInboxReminderMenuTests {
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        return calendar
    }()
    private static let locale = Locale(identifier: "ko_KR")
    /// Monday 2026-11-02 21:20.
    private static let now = calendar.date(from: DateComponents(year: 2026, month: 11, day: 2, hour: 21, minute: 20))!

    @Test func offersTheComposerPresetsWithoutTheAfterThisReplyRow() {
        let timings = PickyHubInboxPresentation.reminderOptions(now: Self.now, calendar: Self.calendar, locale: Self.locale).map(\.timing)
        let tomorrow = Self.calendar.date(from: DateComponents(year: 2026, month: 11, day: 3, hour: 10))!
        #expect(timings == [.delay(seconds: 15 * 60), .delay(seconds: 60 * 60), .at(tomorrow), .custom])
    }

    @Test func aPickedRowArrivesAtTheTimeItShows() {
        #expect(PickyHubInboxPresentation.reminderDate(for: .delay(seconds: 3600), now: Self.now) == Self.now.addingTimeInterval(3600))
        let tomorrow = Self.calendar.date(from: DateComponents(year: 2026, month: 11, day: 3, hour: 10))!
        #expect(PickyHubInboxPresentation.reminderDate(for: .at(tomorrow), now: Self.now) == tomorrow)
        #expect(PickyHubInboxPresentation.reminderDate(for: .custom, now: Self.now) == nil)
    }

    @Test func customTimeStartsAtTheScheduledArrivalAndStopsAtNinetyDays() {
        let scheduled = Self.calendar.date(from: DateComponents(year: 2026, month: 11, day: 4, hour: 15, minute: 30))!
        let draft = PickyHubInboxPresentation.customReminderDraft(initial: scheduled, now: Self.now, calendar: Self.calendar, locale: Self.locale)
        #expect(PickyCustomSendTimePolicy.resolve(draft, now: Self.now, calendar: Self.calendar) == .valid(scheduled))

        let day90 = Self.calendar.date(byAdding: .day, value: 90, to: Self.calendar.startOfDay(for: Self.now))!
        let day91 = Self.calendar.date(byAdding: .day, value: 91, to: Self.calendar.startOfDay(for: Self.now))!
        #expect(PickyCustomSendTimePolicy.isSelectable(day90, now: Self.now, calendar: Self.calendar, maxDaysAhead: draft.maxDaysAhead))
        #expect(!PickyCustomSendTimePolicy.isSelectable(day91, now: Self.now, calendar: Self.calendar, maxDaysAhead: draft.maxDaysAhead))
    }

    @Test func aPastArrivalOpensCustomTimeOnTheNextHour() {
        let past = Self.now.addingTimeInterval(-3600)
        let draft = PickyHubInboxPresentation.customReminderDraft(initial: past, now: Self.now, calendar: Self.calendar, locale: Self.locale)
        let nextHour = Self.calendar.date(from: DateComponents(year: 2026, month: 11, day: 2, hour: 22))!
        #expect(PickyCustomSendTimePolicy.resolve(draft, now: Self.now, calendar: Self.calendar) == .valid(nextHour))
    }
}
