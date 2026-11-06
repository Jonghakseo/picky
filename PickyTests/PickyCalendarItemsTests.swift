import Foundation
import Testing
@testable import Picky

/// What the Hub calendar draws besides jobs: every Google event, and the meetings Picky keeps, each once.
struct PickyCalendarItemsTests {
    private let monday = Date(timeIntervalSince1970: 1_793_664_000) // 2026-11-02T00:00:00Z
    private var week: DateInterval { DateInterval(start: monday, duration: 7 * 86_400) }
    private func at(_ day: Int, _ hour: Double) -> Date { monday.addingTimeInterval(TimeInterval(day) * 86_400 + hour * 3600) }

    private func event(_ ref: String, day: Int, hour: Double, guests: [String] = [], allDay: Bool = false) -> PickyCalendarEvent {
        PickyCalendarEvent(
            ref: "google:\(ref)", title: ref, start: allDay ? at(day, 0) : at(day, hour), end: allDay ? at(day + 1, 0) : at(day, hour + 1), allDay: allDay,
            attendees: [.init(name: "나", isSelf: true)] + guests.map { .init(name: $0) }
        )
    }

    private func meeting(_ id: String, status: PickyMeetingStatus, ref: String? = nil, eventStart: Date? = nil, startedAt: Date? = nil, durationMs: Int? = nil) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: id, source: status == .planned ? .planned : .recorded, status: status, startedAt: startedAt, durationMs: durationMs,
            event: eventStart.map { PickyMeetingCalendarEvent(title: id, start: $0, origin: ref == nil ? .manual : .google, ref: ref) },
            createdAt: monday, updatedAt: monday
        )
    }

    @Test func everyEventIsShownAndAMeetingStandsForItsOwnEventOnce() {
        let events = [
            event("pricing", day: 3, hour: 11, guests: ["마야"]),
            event("dentist", day: 5, hour: 13),
            event("design", day: 2, hour: 13, guests: ["하르샤"]),
        ]
        let meetings = [
            meeting("planned-pricing", status: .planned, ref: "google:pricing", eventStart: at(3, 11)),
            // Recorded a little late: it sits where the recording started, not at the event's start.
            meeting("recorded-design", status: .ready, ref: "google:design", eventStart: at(2, 13), startedAt: at(2, 13.1), durationMs: 55 * 60_000),
            meeting("manual-plan", status: .planned, eventStart: at(4, 9)),
        ]

        let items = PickyCalendarItems.make(meetings: meetings, events: events, interval: week)

        #expect(items.map(\.id) == ["meeting:recorded-design", "meeting:planned-pricing", "meeting:manual-plan", "event:google:dentist"])
        // The planned meeting keeps its Google event for the video link and the place.
        #expect(items[1].googleEvent?.ref == "google:pricing")
        #expect(items[0].start == at(2, 13.1) && items[0].end == at(2, 13.1).addingTimeInterval(55 * 60))
        if case .event(let dentist) = items[3].kind { #expect(dentist.guests.isEmpty) } else { Issue.record("the dentist is an event") }
    }

    @Test func itemsOutsideTheShownPeriodAndMeetingsWithNoTimeAreLeftOut() {
        let events = [event("last-week", day: -2, hour: 9), event("holiday", day: -1, hour: 0, allDay: true), event("next-week", day: 7, hour: 9)]
        let meetings = [
            meeting("no-time", status: .planned),
            meeting("imported-last-week", status: .ready, startedAt: at(-3, 10)),
        ]

        let items = PickyCalendarItems.make(meetings: meetings, events: events, interval: week)

        #expect(items.isEmpty)
    }

    @Test func anAllDayEventCoversEveryDayItSpansInTheGrid() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let trip = PickyCalendarEvent(ref: "google:trip", title: "출장", start: at(1, 0), end: at(4, 0), allDay: true)
        let items = PickyCalendarItems.make(meetings: [], events: [trip], interval: week)
        let days = (0..<7).map { at($0, 0) }

        let byDay = PickyCalendarDayItems(items: items, days: days, calendar: calendar)

        #expect(days.filter { byDay.allDay[$0]?.isEmpty == false } == [at(1, 0), at(2, 0), at(3, 0)])
        #expect(byDay.timed.isEmpty)
    }

    @Test func aDayListIsInTimeOrderWithAllDayItemsFirst() {
        struct Job: Identifiable { let id: String; let date: Date }
        let items = PickyCalendarItems.make(
            meetings: [], events: [event("standup", day: 1, hour: 11), event("holiday", day: 1, hour: 0, allDay: true)], interval: week
        )
        let jobs = [Job(id: "backup", date: at(1, 10)), Job(id: "digest", date: at(1, 12))]

        let order = PickyCalendarDayEntry.merge(items: items, jobs: jobs, date: \.date).map(\.id)

        #expect(order == ["event:google:holiday", "job:backup", "event:google:standup", "job:digest"])
    }

    @Test func aGuestKnownOnlyByAddressReadsAsTheAddressName() {
        #expect(PickyCalendarItems.guestName("maya.kim@example.com") == "maya.kim")
        #expect(PickyCalendarItems.guestName("마야") == "마야")
        #expect(PickyCalendarItems.guestName("Maya Kim <maya@example.com>") == "Maya Kim <maya@example.com>")
    }

    /// 2026-11-05: with Google not connected the toolbar said "connect Google Calendar" where "Next 10:30 Daily stand-up" belongs, even
    /// when the week held meetings. The next item leads whenever there is one; connecting is a separate quiet button, and a sentence in
    /// the body appears only when there is nothing else to look at.
    @Test func theToolbarAlwaysLeadsWithTheNextItemAndKeepsConnectingApart() throws {
        let standup = PickyCalendarItems.make(meetings: [], events: [event("standup", day: 4, hour: 10)], interval: week)
        let now = at(4, 9)
        let next = try #require(standup.first)

        for status in [PickyCalendarGoogleStatus.notConnected, .listed, nil] {
            #expect(PickyCalendarToolbar.headline(status: status, items: standup, after: now) == .next(next))
        }
        #expect(PickyCalendarToolbar.headline(status: .loading, items: standup, after: now) == .next(next), "meetings already read stay in view while Google loads")
        #expect(PickyCalendarToolbar.headline(status: .failed, items: standup, after: now) == .failed, "a failed read is said where it always was")

        #expect(PickyCalendarToolbar.headline(status: .notConnected, items: [], after: now) == .none)
        #expect(PickyCalendarToolbar.headline(status: .listed, items: [], after: now) == .none)
        #expect(PickyCalendarToolbar.headline(status: .loading, items: [], after: now) == .loading)
        #expect(PickyCalendarToolbar.headline(status: .notConnected, items: standup, after: at(4, 12)) == .none, "nothing is left today")

        #expect(PickyCalendarToolbar.offersConnect(status: .notConnected))
        for status in [PickyCalendarGoogleStatus.listed, .loading, .failed, nil] { #expect(!PickyCalendarToolbar.offersConnect(status: status)) }

        #expect(PickyCalendarToolbar.showsConnectSentence(status: .notConnected, hasItems: false, hasJobRuns: false))
        #expect(!PickyCalendarToolbar.showsConnectSentence(status: .notConnected, hasItems: true, hasJobRuns: false))
        #expect(!PickyCalendarToolbar.showsConnectSentence(status: .notConnected, hasItems: false, hasJobRuns: true))
        #expect(!PickyCalendarToolbar.showsConnectSentence(status: .listed, hasItems: false, hasJobRuns: false))
    }
}
