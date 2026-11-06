import Foundation
import Testing
@testable import Picky

/// How the week and day grids draw meetings and events: titles of a back-to-back series, overlaps, the user's answer, and the
/// recordings that may belong to an event.
struct PickyCalendarTimelineTests {
    private let monday = Date(timeIntervalSince1970: 1_793_577_600) // 2026-11-02T00:00:00Z, a Monday
    private var calendar: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = TimeZone(identifier: "UTC")!
        return value
    }
    private func at(_ day: Int, _ hour: Double) -> Date { monday.addingTimeInterval(TimeInterval(day) * 86_400 + hour * 3600) }

    private func event(_ title: String, day: Int = 1, from: Double, to: Double, response: String? = nil) -> PickyCalendarItem {
        let attendees = response.map { [PickyCalendarEvent.Attendee(name: "me", isSelf: true, response: $0), .init(name: "Minji")] } ?? []
        let event = PickyCalendarEvent(ref: "google:\(title)-\(from)", title: title, start: at(day, from), end: at(day, to), attendees: attendees)
        return PickyCalendarItem(kind: .event(event), start: event.start, end: event.end, allDay: false, title: title, googleEvent: event)
    }

    private func recording(_ title: String, day: Int = 1, from: Double, minutes: Int) -> PickyCalendarItem {
        let meeting = PickyMeetingSummary(id: title, title: title, source: .recorded, status: .ready, startedAt: at(day, from),
                                          durationMs: minutes * 60_000, createdAt: monday, updatedAt: monday)
        return PickyCalendarItem(kind: .meeting(meeting), start: at(day, from), end: at(day, from).addingTimeInterval(TimeInterval(minutes * 60)),
                                 allDay: false, title: title, googleEvent: nil)
    }

    /// 2026-11-03: five 30-minute 1:1s whose titles differ only after "CTO 1:1 - ". Cut to two lines they all read the same.
    @Test func backToBackSeriesLeadsWithThePartThatDiffers() {
        let names = ["Seo", "Lee", "Kang", "Jeong", "Kim"]
        let series = names.enumerated().map { index, name in
            event("MyRealTrip CTO 1:1 - \(name)", from: 9.5 + Double(index) * 0.5, to: 10 + Double(index) * 0.5)
        }
        let lunch = event("Lunch", from: 12, to: 13)

        let titles = PickyCalendarTimeline.distinguishedTitles(series + [lunch], now: monday, calendar: calendar)

        #expect(series.map { titles[$0.id] } == names.map { "\($0) · MyRealTrip CTO 1:1" })
        #expect(titles[lunch.id] == nil, "A title that is not part of a series keeps its own text")
    }

    @Test func seriesNeedTouchingTimesAndASharedPrefixBeforeASeparator() {
        // A gap between them: not a series.
        let apart = [event("Review: API", from: 10, to: 11), event("Review: Web", from: 14, to: 15)]
        #expect(PickyCalendarTimeline.distinguishedTitles(apart, now: monday, calendar: calendar).isEmpty)
        // Back to back but the shared start is not a whole part of the title.
        let words = [event("Design sync", from: 10, to: 11), event("Design review", from: 11, to: 12)]
        #expect(PickyCalendarTimeline.distinguishedTitles(words, now: monday, calendar: calendar).isEmpty)
        // A parenthesised name is the differing part, without its parentheses.
        let parens = [event("Engineer 1:1 (Sam)", from: 15, to: 16), event("Engineer 1:1 (Ana)", from: 16, to: 17)]
        let titles = PickyCalendarTimeline.distinguishedTitles(parens, now: monday, calendar: calendar)
        #expect(titles[parens[0].id] == "Sam · Engineer 1:1")
        #expect(titles[parens[1].id] == "Ana · Engineer 1:1")
    }

    @Test func overlappingItemsShareTheirClusterColumnsAndOthersTakeTheWholeDay() {
        let long = event("Planning", from: 10, to: 12)
        let inside = event("Call", from: 10.5, to: 11)
        let after = event("Review", from: 11, to: 11.5)
        let alone = event("Retro", from: 14, to: 15)

        let columns = PickyCalendarTimeline.columns([long, inside, after, alone], now: monday)

        #expect(columns[long.id]?.column == 0 && columns[long.id]?.count == 2)
        #expect(columns[inside.id]?.column == 1 && columns[inside.id]?.count == 2)
        #expect(columns[after.id]?.column == 1, "Review starts when Call ends, so it reuses Call's column")
        #expect(columns[alone.id]?.column == 0 && columns[alone.id]?.count == 1)
    }

    @Test func theUsersAnswerComesFromTheirOwnGuestEntry() {
        #expect(event("a", from: 9, to: 10, response: "declined").response == .declined)
        #expect(event("b", from: 9, to: 10, response: "needsAction").response?.isUndecided == true)
        #expect(event("c", from: 9, to: 10, response: "tentative").response?.isUndecided == true)
        #expect(event("d", from: 9, to: 10, response: "accepted").response == .accepted)
        #expect(event("e", from: 9, to: 10).response == nil, "An event without guests is the user's own")
    }

    /// 2026-11-05: a meeting recorded at 10:29 was linked to no event, so the 10:30 "Engineer sync" event was drawn beside it.
    @Test func aRecordingWithoutAnEventIsOfferedTheEventsItOverlaps() {
        let recorded = recording("Onboarding sync", from: 10.48, minutes: 59)
        let sync = event("Engineer sync", from: 10.5, to: 11.5)
        let later = event("Lunch", from: 12, to: 13)
        let otherDay = event("Engineer sync", day: 2, from: 10.5, to: 11.5)
        let items = [recorded, sync, later, otherDay]

        #expect(PickyCalendarTimeline.linkCandidates(for: recorded, in: items, now: monday).map(\.id) == [sync.id])
        #expect(PickyCalendarTimeline.linkCandidates(for: sync, in: items, now: monday).map(\.id) == [recorded.id])
        #expect(PickyCalendarTimeline.linkCandidates(for: later, in: items, now: monday).isEmpty)
    }

    /// 2026-11-05: with a meeting recording, an event popover's "start recording" failed with "you are already recording another
    /// meeting". The popover now picks what can succeed: link the recording that overlaps the event, or start the event's recording
    /// and end the other, or nothing when the event is not in its record window.
    @Test func anEventPopoverOffersOnlyWhatSucceedsWhileAnotherMeetingRecords() {
        func live(_ title: String, from: Double) -> (item: PickyCalendarItem, meeting: PickyMeetingSummary) {
            let meeting = PickyMeetingSummary(id: title, title: title, source: .recorded, status: .recording, startedAt: at(1, from),
                                              createdAt: monday, updatedAt: monday)
            return (PickyCalendarItem(kind: .meeting(meeting), start: at(1, from), end: nil, allDay: false, title: title, googleEvent: nil), meeting)
        }
        let now = at(1, 10.75)
        let sync = event("Engineer sync", from: 10.5, to: 11.5)
        let live = live("Price review", from: 10.45)
        let overlapping = PickyCalendarTimeline.linkCandidates(for: sync, in: [sync, live.item], now: now)
        #expect(overlapping.map(\.id) == [live.item.id])

        // The recording overlaps the event: link them, and never offer a second recording.
        #expect(PickyCalendarRecordChoice.choose(for: sync, recording: live.meeting, candidates: overlapping, canRecordNow: true) == .linkToRecording(live.meeting))
        // Even after the event is over, the recording that ran through it is still its likely meeting.
        #expect(PickyCalendarRecordChoice.choose(for: sync, recording: live.meeting, candidates: overlapping, canRecordNow: false) == .linkToRecording(live.meeting))

        // The recording is elsewhere in time: starting this event's recording ends it, and the popover says so.
        let lunch = event("Lunch", from: 11.5, to: 12.5)
        let apart = PickyCalendarTimeline.linkCandidates(for: lunch, in: [lunch, live.item], now: now)
        #expect(apart.isEmpty)
        #expect(PickyCalendarRecordChoice.choose(for: lunch, recording: live.meeting, candidates: apart, canRecordNow: true) == .recordAndSwitch(from: live.meeting))
        #expect(PickyCalendarRecordChoice.choose(for: lunch, recording: live.meeting, candidates: apart, canRecordNow: false) == .unavailable)

        // Nothing recording: the plain button, only inside the record window.
        #expect(PickyCalendarRecordChoice.choose(for: sync, recording: nil, candidates: [], canRecordNow: true) == .record)
        #expect(PickyCalendarRecordChoice.choose(for: sync, recording: nil, candidates: [], canRecordNow: false) == .unavailable)
        #expect(PickyCalendarRecordChoice.choose(for: sync, recording: nil, candidates: [], canRecordNow: true).startsRecording)
        #expect(!PickyCalendarRecordChoice.choose(for: sync, recording: live.meeting, candidates: overlapping, canRecordNow: true).startsRecording)
    }

    /// The calendar writes times in the app's language (a Korean screen read "10:30am" before). The English format puts a
    /// narrow no-break space before AM/PM on current macOS; the assertions fold it to a plain space.
    @Test func timesReadInTheAppsLanguage() {
        let korean = Locale(identifier: "ko_KR"), english = Locale(identifier: "en_US")
        func text(_ date: Date, locale: Locale, short: Bool = false) -> String {
            PickyCalendarItems.clock(date, short: short, calendar: calendar, locale: locale).replacingOccurrences(of: "\u{202F}", with: " ")
        }
        #expect(text(at(0, 10.5), locale: korean) == "오전 10:30")
        #expect(text(at(0, 13), locale: korean) == "오후 1:00")
        #expect(text(at(0, 0), locale: korean) == "오전 12:00")
        #expect(text(at(0, 10.5), locale: english) == "10:30 AM")
        #expect(text(at(0, 12.5), locale: english) == "12:30 PM")
        #expect(PickyCalendarItems.clock(at(0, 13), calendar: calendar, locale: Locale(identifier: "en_GB")) == "13:00")
        // A month cell is narrow: the minutes go on the hour, and stay when they matter.
        #expect(text(at(0, 11), locale: korean, short: true) == "오전 11시")
        #expect(text(at(0, 11), locale: english, short: true) == "11 AM")
        #expect(text(at(0, 11.75), locale: korean, short: true) == "오전 11:45")
        #expect(text(at(0, 11.75), locale: english, short: true) == "11:45 AM")
    }

    /// A span names AM/PM once when both ends share a half of the day, where the language puts it, and twice across noon.
    @Test func aSpanSaysAmOrPmOnceWhenBothEndsShareIt() {
        let korean = Locale(identifier: "ko_KR"), english = Locale(identifier: "en_US")
        func span(_ item: PickyCalendarItem, locale: Locale) -> String {
            PickyCalendarItems.timeText(item, range: true, allDay: "", calendar: calendar, locale: locale).replacingOccurrences(of: "\u{202F}", with: " ")
        }
        let morning = event("Sync", from: 10.5, to: 11.5)
        let crossing = event("Lunch", from: 11, to: 13)
        #expect(span(morning, locale: korean) == "오전 10:30–11:30")
        #expect(span(morning, locale: english) == "10:30–11:30 AM")
        #expect(span(crossing, locale: korean) == "오전 11:00–오후 1:00")
        #expect(span(crossing, locale: english) == "11:00 AM–1:00 PM")
        #expect(PickyCalendarItems.timeText(morning, range: false, allDay: "", calendar: calendar, locale: korean) == "오전 10:30")
    }

    /// 2026-11-05: "not answered" was written on the chip, in the popover, and as a hollow dot, and it pushed the meeting information
    /// off a two-line chip. A chip's second line now says what the meeting has, then where it is, and an answer only when it is
    /// "maybe" or a decline and nothing else fits.
    @MainActor @Test func aChipsSecondLinePrefersMeetingInfoThenThePlaceAndNeverWritesUnanswered() {
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            func timed(_ title: String, response: String?, location: String? = nil) -> PickyCalendarItem {
                let guest = response.map { [PickyCalendarEvent.Attendee(name: "me", isSelf: true, response: $0), .init(name: "Minji")] } ?? []
                let event = PickyCalendarEvent(ref: "google:\(title)", title: title, start: at(1, 10), end: at(1, 11), attendees: guest, location: location)
                return PickyCalendarItem(kind: .event(event), start: event.start, end: event.end, allDay: false, title: title, googleEvent: event)
            }
            #expect(PickyCalendarItems.chipMeta(timed("Sync", response: "needsAction")) == nil)
            #expect(PickyCalendarItems.chipMeta(timed("Lunch", response: "needsAction", location: "Seongsu")) == "Seongsu")
            #expect(PickyCalendarItems.chipMeta(timed("Mine", response: nil)) == nil)
            #expect(PickyCalendarItems.chipMeta(timed("Party", response: "tentative")) == "미정")
            #expect(PickyCalendarItems.chipMeta(timed("Skipped", response: "declined")) == "불참")
            #expect(PickyCalendarItems.chipMeta(timed("Party", response: "tentative", location: "Seongsu")) == "Seongsu")

            let briefed = PickyMeetingSummary(
                id: "m", title: "Design review", source: .planned, status: .planned,
                event: PickyMeetingCalendarEvent(title: "Design review", start: at(1, 13), end: at(1, 14)), briefingItemId: "b1", createdAt: monday)
            let withInfo = PickyCalendarItem(kind: .plannedMeeting(briefed), start: at(1, 13), end: at(1, 14), allDay: false, title: "Design review",
                                             googleEvent: PickyCalendarEvent(ref: "google:m", title: "Design review", start: at(1, 13), end: at(1, 14), location: "Room 4"))
            #expect(PickyCalendarItems.chipMeta(withInfo) == "브리핑 있어요", "meeting information leads, the place is the fallback")
        }
    }

    /// Only "maybe" keeps the caution color on the popover's response line; an unanswered invitation is ordinary.
    @Test func onlyAMaybeAnswerIsCautionColored() {
        #expect(PickyCalendarResponse.tentative.warrantsCaution)
        #expect(!PickyCalendarResponse.needsAction.warrantsCaution)
        #expect(!PickyCalendarResponse.accepted.warrantsCaution)
        #expect(!PickyCalendarResponse.declined.warrantsCaution)
    }

    @Test func anUnansweredInvitationHasAHollowMark() {
        #expect(PickyCalendarItems.symbol(event("a", from: 9, to: 10, response: "needsAction")) == "circle")
        #expect(PickyCalendarItems.symbol(event("b", from: 9, to: 10, response: "accepted")) == "circle.fill")
    }
}
