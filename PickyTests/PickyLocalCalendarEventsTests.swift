import Foundation
import SwiftUI
import Testing
@testable import Picky

/// The events the user keeps in Picky, on the Hub calendar: read apart from Google, drawn on their days, and edited through the form.
@MainActor
struct PickyLocalCalendarEventsTests {
    private func calendar(_ zone: String) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone)!
        return calendar
    }
    private var korea: Calendar { calendar("Asia/Seoul") }
    private func at(_ day: Int, _ hour: Int, _ minute: Int = 0, month: Int = 1, in calendar: Calendar) -> Date {
        calendar.date(from: DateComponents(year: 2027, month: month, day: day, hour: hour, minute: minute))!
    }

    // MARK: Reading

    /// A Host that answers the two reads: Google as `google` says, and the events kept in Picky.
    @MainActor private final class FakeHost {
        enum Google { case listed, notConnected, fails }
        var meetings: PickyMeetingStore!
        var local: PickyLocalCalendarStore!
        var google: Google
        var kept: [PickyLocalCalendarEvent]?

        init(_ google: Google, kept: [PickyLocalCalendarEvent]) {
            self.google = google
            self.kept = kept
            meetings = PickyMeetingStore(environment: .init(send: { [unowned self] command in
                switch self.google {
                case .listed:
                    let event = PickyCalendarEvent(ref: "google:lunch", title: "팀 점심", start: command.from!.addingTimeInterval(3600))
                    self.meetings.apply(.commandResult(.init(commandId: command.id, calendarEvents: .init(state: .listed, events: [event]))))
                case .notConnected: self.meetings.apply(.commandResult(.init(commandId: command.id, calendarEvents: .init(state: .notConnected, events: []))))
                case .fails: _ = self.meetings.handleError(commandID: command.id, code: "meetingWriteFailed", message: "The calendar could not be read")
                }
            }, log: { _ in }))
            local = PickyLocalCalendarStore(environment: .init(send: { [unowned self] command in
                if let kept = self.kept { self.local.apply(.commandResult(.init(commandId: command.id, event: nil, events: kept))) }
                else { self.local.handleError(commandID: command.id, code: "localCalendarWriteFailed") }
            }))
        }
    }

    @Test(arguments: [
        (FakeHost.Google.listed, PickyCalendarGoogleStatus.listed, ["event:google:lunch", "local:picky:dentist"]),
        (.notConnected, .notConnected, ["local:picky:dentist"]),
        (.fails, .failed, ["local:picky:dentist"]),
    ])
    private func eventsKeptInPickyShowWhateverGoogleSays(google: FakeHost.Google, status: PickyCalendarGoogleStatus, shown: [String]) async {
        let week = DateInterval(start: at(4, 0, in: .current), duration: 7 * 86_400)
        let visit = PickyLocalCalendarEvent(id: "picky:dentist", title: "치과", time: .timed(start: week.start.addingTimeInterval(7200), end: week.start.addingTimeInterval(10_800)))
        let host = FakeHost(google, kept: [visit])
        let events = PickyHubCalendarEvents(meetings: host.meetings, localCalendar: host.local, interval: week)
        #expect(events.googleStatus == .loading)

        await events.loadLocal()
        #expect(events.items.map(\.id) == ["local:picky:dentist"], "they do not wait for Google")
        await events.loadGoogle()

        #expect(events.googleStatus == status)
        #expect(events.items.map(\.id) == shown)

        // The other way round: a failed read of Picky's own events says so, keeps them, and leaves Google's state alone.
        host.kept = nil
        await events.loadLocal()
        #expect(events.localEventsFailed)
        #expect(events.googleStatus == status)
        #expect(events.items.map(\.id) == shown)
    }

    // MARK: Days

    @Test func anAllDayEventStaysOnItsDatesWhenTheMacChangesTimeZone() throws {
        let vacation = PickyLocalCalendarEvent(id: "picky:off", title: "연차", time: .allDay(firstDay: .init(text: "2027-01-07"), lastDay: .init(text: "2027-01-08")))
        for zone in ["Asia/Seoul", "America/New_York", "Pacific/Kiritimati", "Pacific/Pago_Pago"] {
            let calendar = calendar(zone)
            let days = (4...10).map { at($0, 0, in: calendar) }
            let items = PickyCalendarItems.make(meetings: [], events: [], localEvents: [vacation], interval: .init(start: days[0], end: at(11, 0, in: calendar)), calendar: calendar)
            let byDay = PickyCalendarDayItems(items: items, days: days, calendar: calendar).byDay
            #expect(byDay.keys.sorted() == [at(7, 0, in: calendar), at(8, 0, in: calendar)], "\(zone)")
            // Opening it in the editor there and saving changes nothing.
            #expect(PickyLocalCalendarEventForm(vacation, calendar: calendar).draft(calendar: calendar)?.time == vacation.time, "\(zone)")
        }
    }

    @Test func anEventOverMidnightIsOnBothDaysAndInBothWeeks() throws {
        let calendar = korea
        let bus = PickyLocalCalendarEvent(id: "picky:bus", title: "심야 버스", time: .timed(start: at(10, 22, 30, in: calendar), end: at(11, 3, in: calendar)))
        func shown(from first: Int) -> [Int] {
            let days = (first..<(first + 7)).map { at($0, 0, in: calendar) }
            let items = PickyCalendarItems.make(meetings: [], events: [], localEvents: [bus], interval: .init(start: days[0], end: at(first + 7, 0, in: calendar)), calendar: calendar)
            return PickyCalendarDayItems(items: items, days: days, calendar: calendar).byDay.keys.sorted().map { calendar.component(.day, from: $0) }
        }
        #expect(shown(from: 4) == [10])
        #expect(shown(from: 11) == [11])

        let item = try #require(PickyCalendarItems.make(meetings: [], events: [], localEvents: [bus], interval: .init(start: at(4, 0, in: calendar), end: at(18, 0, in: calendar)), calendar: calendar).first)
        let korean = Locale(identifier: "ko_KR")
        #expect(PickyCalendarItems.lineTime(item, on: at(10, 0, in: calendar), calendar: calendar, locale: korean) == "오후 10:30")
        #expect(PickyCalendarItems.lineTime(item, on: at(11, 0, in: calendar), calendar: calendar, locale: korean)?.hasSuffix("오전 3:00") == true)
        // One that ends at midnight does not reach the next day.
        let late = PickyCalendarItem(kind: item.kind, start: at(10, 22, in: calendar), end: at(11, 0, in: calendar), allDay: false, title: "", googleEvent: nil)
        #expect(PickyCalendarItems.days(of: late, in: [at(10, 0, in: calendar), at(11, 0, in: calendar)], calendar: calendar) == [at(10, 0, in: calendar)])
    }

    /// The day view and the narrow list said the first day's hours on every day an event covers: Tuesday of a Monday 9:00 to Wednesday 18:00
    /// event read as 9:00 to 18:00.
    @Test func aListSaysTheTimeOnItsOwnDay() {
        let calendar = korea
        func times(_ start: Date, _ end: Date, days: ClosedRange<Int>) -> [String?] {
            let event = PickyLocalCalendarEvent(id: "picky:x", title: "x", time: .timed(start: start, end: end))
            let item = PickyCalendarItem(kind: .localEvent(event), start: start, end: end, allDay: false, title: "x", googleEvent: nil)
            return days.map { PickyCalendarItems.listTime(item, on: at($0, 0, in: calendar), allDay: "", calendar: calendar, locale: Locale(identifier: "ko_KR")) }
        }
        let workshop = times(at(4, 9, in: calendar), at(6, 18, in: calendar), days: 4...6)
        #expect(workshop[0] == "오전 9:00")
        #expect(workshop[1] == nil)
        #expect(workshop[2]?.hasSuffix("오후 6:00") == true && workshop[2]?.contains("9:00") == false)
        let night = times(at(4, 23, in: calendar), at(5, 2, in: calendar), days: 4...5)
        #expect(night[0] == "오후 11:00–오전 2:00")
        #expect(night[1]?.hasSuffix("오전 2:00") == true && night[1]?.contains("11:00") == false)
    }

    // MARK: Saving

    /// Cancel during a save used to close the dialog, and the event was stored all the same.
    @Test func theEditorCannotCloseWhileItSavesAndKeepsTheFormWhenTheSaveFails() async throws {
        var answers: [CheckedContinuation<Void, Error>] = []
        var form = PickyLocalCalendarEventForm(newOn: at(7, 0, in: .current), now: at(5, 10, in: .current))
        form.title = "치과"
        let model = PickyHubCalendarEventEditorModel(form: form) { _ in try await withCheckedThrowingContinuation { answers.append($0) } }
        let modalHost = PickyHubModalHost()
        modalHost.present(accessibilityLabel: "editor", canDismiss: { model.allowsClose }) { EmptyView() }

        let failing = Task { await model.submit() }
        while answers.isEmpty { await Task.yield() }
        modalHost.requestDismiss()
        #expect(modalHost.isPresenting)
        #expect(await model.submit() == nil && answers.count == 1, "a second press sends nothing")
        answers[0].resume(throwing: PickyLocalCalendarError.unreachable)
        #expect(await failing.value == nil)
        #expect(model.failure != nil && model.form == form)

        let saving = Task { await model.submit() }
        while answers.count < 2 { await Task.yield() }
        answers[1].resume()
        #expect(await saving.value?.title == "치과")
        modalHost.dismiss()
        #expect(!modalHost.isPresenting)
    }

    /// A save made while the app was reconnecting went out right before the store heard `.connected`, which failed it: the dialog said the
    /// event was not saved although it was.
    @Test func aCommandSentWhileReconnectingWaitsForItsAnswer() async throws {
        let client = FakePickyAgentClient()
        let store = PickyLocalCalendarStore(client: client)
        let draft = PickyLocalCalendarDraft(title: "치과", time: .allDay(firstDay: .init(text: "2027-01-07"), lastDay: .init(text: "2027-01-07")), location: "", notes: "")
        func sent(_ count: Int) async throws -> PickyCommandEnvelope {
            for _ in 0..<2_000 where client.sentCommands.count < count { try await Task.sleep(for: .milliseconds(1)) }
            return try #require(client.sentCommands.count == count ? client.sentCommands.last : nil)
        }
        let saving = Task { try await store.add("picky:mine", draft) }
        let command = try await sent(1)
        #expect(command.eventId == "picky:mine")
        client.emit(.connected)
        client.emit(.protocolEvent(.init(id: "evt", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: .localCalendar(.commandResult(.init(commandId: command.id, event: nil, events: nil))))))
        try await saving.value

        // One that was on its way when the connection ended has no answer to wait for.
        let lost = Task { try await store.add("picky:mine", draft) }
        _ = try await sent(2)
        client.emit(.disconnected)
        await #expect(throws: PickyLocalCalendarError.unreachable) { try await lost.value }
    }

    /// Meeting mode is for Google events only: an event kept in Picky is not offered to a recording made at the same time, nor recorded.
    @Test func anEventKeptInPickyIsNeverOfferedAsAMeeting() throws {
        let calendar = korea
        let start = at(5, 14, in: calendar)
        let visit = PickyLocalCalendarEvent(id: "picky:dentist", title: "치과", time: .timed(start: start, end: start.addingTimeInterval(3600)))
        let recording = PickyMeetingSummary(id: "rec", title: "녹음", source: .recorded, status: .recording, startedAt: start, createdAt: start, updatedAt: start)
        let items = PickyCalendarItems.make(meetings: [recording], events: [], localEvents: [visit], interval: .init(start: at(4, 0, in: calendar), duration: 7 * 86_400), calendar: calendar)
        let local = try #require(items.first { $0.isLocal }), meeting = try #require(items.first { $0.isMeeting })
        let now = start.addingTimeInterval(600)
        #expect(PickyCalendarTimeline.linkCandidates(for: local, in: items, now: now).isEmpty)
        #expect(PickyCalendarTimeline.linkCandidates(for: meeting, in: items, now: now).isEmpty)
        for active in [recording, nil] {
            #expect(PickyCalendarRecordChoice.choose(for: local, recording: active, candidates: [], canRecordNow: true) == .unavailable)
        }
    }

    // MARK: The form

    @Test func aNewEventStartsAtTheNextHalfHourTodayAndInTheMorningOnAnotherDay() {
        let calendar = korea
        func times(on day: Int, now: Date) -> [Date] {
            let form = PickyLocalCalendarEventForm(newOn: at(day, 0, in: calendar), now: now, calendar: calendar)
            return [form.start, form.end]
        }
        #expect(times(on: 5, now: at(5, 10, 20, in: calendar)) == [at(5, 10, 30, in: calendar), at(5, 11, 30, in: calendar)])
        #expect(times(on: 5, now: at(5, 23, 40, in: calendar)) == [at(6, 0, in: calendar), at(6, 1, in: calendar)])
        #expect(times(on: 7, now: at(5, 10, 20, in: calendar)) == [at(7, 9, in: calendar), at(7, 10, in: calendar)])

        let now = at(5, 10, in: calendar)
        func day(_ from: Date, _ to: Date) -> Date { PickyLocalCalendarEventForm.defaultDay(showing: .init(start: from, end: to), now: now, calendar: calendar) }
        #expect(day(at(4, 0, in: calendar), at(11, 0, in: calendar)) == at(5, 0, in: calendar))
        #expect(day(at(11, 0, in: calendar), at(18, 0, in: calendar)) == at(11, 0, in: calendar))
        // February 2027's grid starts on 1 February; March's starts there too, a month early.
        #expect(day(at(29, 0, month: 3, in: calendar), at(3, 0, month: 5, in: calendar)) == at(1, 0, month: 4, in: calendar))
    }

    @Test func theFormRefusesAnEndThatIsNotAfterTheStartAndMovingTheStartKeepsTheLength() {
        let calendar = korea
        var form = PickyLocalCalendarEventForm(newOn: at(7, 0, in: calendar), now: at(5, 10, in: calendar), calendar: calendar)
        #expect(form.draft(calendar: calendar) == nil, "a title is needed")
        form.title = " 치과 "
        #expect(form.draft(calendar: calendar)?.title == "치과")

        form.end = at(7, 8, in: calendar)
        #expect(form.problem(calendar: calendar) == .endNotAfterStart)
        #expect(form.draft(calendar: calendar) == nil)
        form.end = form.start
        #expect(form.draft(calendar: calendar) == nil)
        // The same day is a whole day; an earlier last day is not.
        form.allDay = true
        #expect(form.draft(calendar: calendar)?.time == .allDay(firstDay: .init(text: "2027-01-07"), lastDay: .init(text: "2027-01-07")))
        form.end = at(6, 23, in: calendar)
        #expect(form.problem(calendar: calendar) == .lastDayBeforeFirst)

        form.allDay = false
        form.end = at(7, 10, 30, in: calendar)
        form.moveStart(to: at(9, 22, 30, in: calendar), calendar: calendar)
        #expect(form.draft(calendar: calendar)?.time == .timed(start: at(9, 22, 30, in: calendar), end: at(10, 0, in: calendar)))

        // Across the night New York's clocks go forward, 9:00 to 10:00 stays 9:00 to 10:00.
        let newYork = self.calendar("America/New_York")
        var walk = PickyLocalCalendarEventForm(newOn: at(13, 0, month: 3, in: newYork), now: at(1, 0, in: newYork), calendar: newYork)
        walk.moveStart(to: at(14, 9, month: 3, in: newYork), calendar: newYork)
        #expect(walk.end == at(14, 10, month: 3, in: newYork))
    }
}
