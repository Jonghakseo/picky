// hub-calendar: the Hub calendar's week with Google events, meetings, and scheduled jobs, then the detail panel of an upcoming
// meeting and of an event that is not a meeting yet. The page is the production calendar with mock data; the panel opens
// through `initialSelection`, the same state a click sets. The scheduled-jobs guide reads the same week (`CalStage`).
import AppKit
import SwiftUI
@testable import Picky

/// One working week: Monday to Friday, `now` on Wednesday morning, the week's meetings and events, and the jobs.
@MainActor
enum CalStage {
    static var calendar: Calendar {
        var value = Calendar.current
        value.firstWeekday = 2
        return value
    }

    static var monday: Date { calendar.dateInterval(of: .weekOfYear, for: StageClock.now)?.start ?? StageClock.now }

    static func at(_ weekday: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        let day = calendar.date(byAdding: .day, value: weekday, to: monday) ?? monday
        return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
    }

    /// Wednesday, 10:20: the launch meeting starts in 40 minutes.
    static var now: Date { at(2, 10, 20) }

    static var week: DateInterval { DateInterval(start: monday, end: calendar.date(byAdding: .day, value: 7, to: monday) ?? monday) }

    typealias Attendee = PickyCalendarEvent.Attendee
    static var me: Attendee { Attendee(name: tr("나", "Me"), email: "you@example.com", isSelf: true, response: "accepted") }
    static func guest(_ ko: String, _ en: String, _ response: String = "accepted") -> Attendee {
        Attendee(name: tr(ko, en), email: "\(en.lowercased())@example.com", response: response)
    }

    static func event(_ id: String, _ title: String, _ start: Date, minutes: Int, guests: [Attendee] = [], location: String? = nil,
                      video: Bool = false, response: String = "accepted") -> PickyCalendarEvent {
        PickyCalendarEvent(
            ref: "google:\(id)", title: title, start: start, end: start.addingTimeInterval(Double(minutes) * 60),
            attendees: guests.isEmpty ? [] : [Attendee(name: me.name, email: me.email, isSelf: true, response: response)] + guests,
            location: location, conferenceUrl: video ? "https://meet.google.com/abc-defg-hij" : nil)
    }

    static var launchEvent: PickyCalendarEvent {
        event("launch", tr("출시 준비 회의", "Launch prep sync"), at(2, 11), minutes: 60,
              guests: [guest("민지", "Minji"), guest("준호", "Junho"), guest("하은", "Haeun", "tentative")], video: true)
    }
    static var retroEvent: PickyCalendarEvent {
        event("retro", tr("팀 회고", "Team retro"), at(3, 17), minutes: 60, guests: [guest("민지", "Minji"), guest("준호", "Junho")], video: true)
    }
    static var visitEvent: PickyCalendarEvent {
        event("visit", tr("고객사 방문 미팅", "Client visit"), at(3, 10), minutes: 60, location: tr("판교 오피스 3층", "Pangyo office, 3F"))
    }

    static var events: [PickyCalendarEvent] { [
        event("standup-mon", tr("주간 스탠드업", "Weekly standup"), at(0, 10), minutes: 25, guests: [guest("민지", "Minji"), guest("준호", "Junho")], video: true),
        event("design", tr("디자인 리뷰", "Design review"), at(0, 14), minutes: 60, guests: [guest("하은", "Haeun")], video: true),
        event("one-on-one", tr("CTO 1:1 - 민지", "CTO 1:1 - Minji"), at(0, 16, 30), minutes: 30, guests: [guest("민지", "Minji")]),
        event("lunch", tr("점심 · 준호", "Lunch with Junho"), at(1, 12), minutes: 60),
        event("interview", tr("고객 인터뷰", "Customer interview"), at(1, 15), minutes: 45, guests: [guest("서연", "Seoyeon")], video: true),
        launchEvent,
        event("hiring", tr("채용 면접", "Hiring interview"), at(2, 15), minutes: 60, guests: [guest("지훈", "Jihoon")], video: true, response: "needsAction"),
        event("metrics", tr("주간 지표 공유", "Weekly metrics share"), at(2, 17), minutes: 30),
        visitEvent,
        retroEvent,
        event("standup-fri", tr("주간 스탠드업", "Weekly standup"), at(4, 10), minutes: 25, guests: [guest("민지", "Minji"), guest("준호", "Junho")], video: true),
        event("rehearsal", tr("출시 리허설", "Launch rehearsal"), at(4, 14), minutes: 90),
    ] }

    static func recorded(_ id: String, _ event: PickyCalendarEvent, minutes: Int, counts: PickyMeetingActionCounts) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: event.title, source: .recorded, status: .ready, startedAt: event.start,
            endedAt: event.start.addingTimeInterval(Double(minutes) * 60), durationMs: minutes * 60_000,
            event: event.meetingEvent(untitled: ""), visibleRunId: "run-\(id)", transcriber: PickyMeetingTranscriber.apple,
            actionCounts: counts, notesUnread: false, hasNotes: true, bytes: minutes * 900_000, createdAt: event.start)
    }

    static func planned(_ id: String, _ event: PickyCalendarEvent, autoRecord: Bool) -> PickyMeetingSummary {
        PickyMeetingSummary(id: id, title: event.title, source: .planned, status: .planned, event: event.meetingEvent(untitled: ""),
                            autoRecord: autoRecord, createdAt: now.addingTimeInterval(-3_600))
    }

    /// The calendar sync keeps meetings for the events with guests or a call link in the next day and a half; the earlier
    /// ones were recorded.
    static var meetings: [PickyMeetingSummary] {
        let byID = Dictionary(uniqueKeysWithValues: events.map { ($0.ref, $0) })
        func e(_ id: String) -> PickyCalendarEvent { byID["google:\(id)"]! }
        return [
            recorded("standup-mon", e("standup-mon"), minutes: 24, counts: PickyMeetingActionCounts(total: 3, open: 1, handing: 0, running: 0, done: 2)),
            recorded("design", e("design"), minutes: 52, counts: PickyMeetingActionCounts(total: 2, open: 0, handing: 0, running: 0, done: 2)),
            recorded("interview", e("interview"), minutes: 41, counts: PickyMeetingActionCounts(total: 4, open: 2, handing: 0, running: 1, done: 1)),
            planned("launch", launchEvent, autoRecord: true),
            planned("hiring", e("hiring"), autoRecord: false),
            planned("retro", retroEvent, autoRecord: false),
        ]
    }

    static var items: [PickyCalendarItem] { PickyCalendarItems.make(meetings: meetings, events: events, interval: week) }

    static func day(_ offset: Int, hour: Int, minute: Int = 0) -> Date {
        let base = calendar.startOfDay(for: now)
        let date = calendar.date(byAdding: .day, value: offset, to: base) ?? base
        return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: date) ?? date
    }

    /// Jobs that ran without failures this week, so the lane stays folded.
    static var quietJobs: [PickyCronJobPresentation] {
        var digest = PickyCronJobPresentation(
            id: "pr-summary", name: tr("열린 PR 요약", "Summarize open PRs"), status: .active, enabled: true,
            schedule: "0 9 * * 1-5", runAtText: nil, nextRunAt: day(1, hour: 9), lastRunAt: day(0, hour: 9),
            completedAt: nil, lastExitCode: 0, timezone: "Asia/Seoul")
        digest.executions = (-2...0).map { PickyCronExecution(date: day($0, hour: 9), exitCode: 0) }
        var backup = PickyCronJobPresentation(
            id: "backup", name: tr("문서 백업", "Back up documents"), status: .active, enabled: true,
            schedule: "30 22 * * *", runAtText: nil, nextRunAt: day(0, hour: 22, minute: 30), lastRunAt: day(-1, hour: 22, minute: 30),
            completedAt: nil, lastExitCode: 0, timezone: "Asia/Seoul")
        backup.executions = (-2 ... -1).map { PickyCronExecution(date: day($0, hour: 22, minute: 30), exitCode: 0) }
        return [digest, backup]
    }

    static func render(_ name: String, hub: StageHubFixture, jobs: [PickyCronJobPresentation], items: [PickyCalendarItem],
                       selection: PickyHubCalendarInitialSelection? = nil,
                       readPrompt: @escaping (PickyCronCalendarOccurrence) -> PickyCronInstructions = { _ in .init(result: .missing) },
                       size: CGSize = PickyHubTheme.Layout.defaultWindowSize) throws {
        try StageLayers.renderHubWindow(name, hub: hub, page: .calendar, size: size, inWindow: true) {
            PickyHubPageScroll(page: .calendar) {
                // `PickyHubCalendarPage` puts its Refresh button beside the header.
                HStack(alignment: .top) {
                    PickyHubPageHeader(title: "hub.nav.calendar", subtitle: "hub.calendar.subtitle")
                    Button(action: {}) { Image(systemName: "arrow.clockwise") }
                        .buttonStyle(.borderless)
                }
                PickyHubCronCalendarView(jobs: jobs, now: now, mode: .week, items: items, googleStatus: .listed,
                                         readPrompt: readPrompt, initialSelection: selection)
            }
        }
    }
}

@MainActor
extension IntermediateGuides {
    static var hubCalendarGuide: GuideDefinition {
        GuideDefinition(id: "hub-calendar", steps: [
            .init(clip: calendarWeekClip),
            .init(clip: calendarMeetingClip),
            .init(clip: calendarEventClip),
        ])
    }

    static func renderCalendarLayers(hub: StageHubFixture) throws {
        let items = CalStage.items
        try CalStage.render("ic-hub-week", hub: hub, jobs: CalStage.quietJobs, items: items)
        try CalStage.render("ic-hub-meeting", hub: hub, jobs: CalStage.quietJobs, items: items, selection: .item("meeting:launch"))
        try CalStage.render("ic-hub-event", hub: hub, jobs: CalStage.quietJobs, items: items, selection: .item("event:google:visit"))
    }

    static var calendarCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

    static func calendarScene(_ layer: String, pointer: CGPoint?) -> GuideClip {
        GuideClip.still {
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            if let pointer { s.cursor = pointer } else { s.showPointer = false }
            s.windows = [StageOverlay(name: layer, origin: AdvancedGuides.hubOrigin)]
            return GuideFrame(desktop: s, camera: calendarCamera)
        }
    }

    /// Desktop points measured on the rendered week: the launch meeting's block and the client visit's.
    static var calendarWeekClip: GuideClip { calendarScene("ic-hub-week", pointer: nil) }
    static var calendarMeetingClip: GuideClip { calendarScene("ic-hub-meeting", pointer: CGPoint(x: 700, y: 362)) }
    static var calendarEventClip: GuideClip { calendarScene("ic-hub-event", pointer: CGPoint(x: 766, y: 318)) }
}
