import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubCalendarRenderTests {
    @Test func missingCronStillShowsTheCalendarAndKoreanSidebarTitlesFitTheirRows() throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        fixture.navigator.select(.calendar)
        let cron = try #require(fixture.dependencies.pluginCatalog.item(id: "cron"))
        #expect(!cron.isInstalled, "The calendar page offers to set up Cron only while it is missing")
        #expect(cron.canInstall, "Setting it up now must be actionable")
        #expect(!cron.canRemove, "Cron is part of Picky and cannot be removed")
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for width in [760.0, 1020.0] {
                let view = PickyHubRootView(dependencies: fixture.dependencies, dockDisplayIDProvider: { nil })
                    .environmentObject(fixture.appearanceStore)
                    .environmentObject(fixture.hudVisibilityStore)
                    .environmentObject(fixture.updaterController)
                    .environmentObject(fixture.pluginReloadController)
                    .environment(\.locale, Locale(identifier: "ko_KR"))
                _ = try rasterize(view, name: "hub-calendar-missing-\(Int(width))", width: width, height: 720)
            }
            let setUpAction = "hub.calendar.jobs.setUpNow"
            #expect(L10n.t(setUpAction) != setUpAction, "The set-up action must be localized, not a raw key")

            // A nav row is one truncating line. Its label has to fit the room the row leaves it:
            // rail width minus the rail and row padding, the 18pt icon and the icon gap.
            let available = PickyHubTheme.Layout.sidebarWidth - 2 * 16
                - 2 * PickyHubTheme.Control.horizontalInset - 18 - DS.Spacing.space2
            for page in PickyHubPage.allCases {
                let label = Text(verbatim: page.title)
                    .pickyFont(size: PickyHubTheme.Typography.nav, weight: .semibold)
                    .fixedSize()
                    .environment(\.locale, Locale(identifier: "ko_KR"))
                let width = NSHostingView(rootView: label).fittingSize.width
                #expect(width <= available, "\(page.title) needs \(width)pt but a sidebar row offers \(available)pt")
            }
        }
    }

    @Test func firstWeekShowsAfternoonMeetingWithoutManualScrollInBothAppearances() throws {
        let day = Calendar.current.startOfDay(for: Date())
        let now = day.addingTimeInterval(10 * 3600)
        let event = PickyCalendarEvent(ref: "google:review", title: "Design review", start: day.addingTimeInterval(14.5 * 3600),
                                       end: day.addingTimeInterval(15.5 * 3600))
        let item = PickyCalendarItem(kind: .event(event), start: event.start, end: event.end, allDay: false, title: event.title, googleEvent: event)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            for dark in [false, true] {
                let view = PickyHubCronCalendarView(jobs: [], now: now, mode: .week, items: [item], googleStatus: .listed)
                    .environment(\.locale, Locale(identifier: "en_US"))
                    .preferredColorScheme(dark ? .dark : .light)
                    .padding(20).background(PickyHubTheme.Colors.canvas)
                // Mount the production scroll view and wait for its actual content offset.
                // A static raster alone previously hid the broken initial-scroll behavior.
                let host = NSHostingView(rootView: AnyView(view))
                host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                host.frame = NSRect(x: 0, y: 0, width: 900, height: 660)
                let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: false)
                window.isReleasedWhenClosed = false
                window.contentView = host
                defer { window.contentView = nil; window.close(); host.rootView = AnyView(EmptyView()) }
                let deadline = Date().addingTimeInterval(2)
                var moved = false
                repeat {
                    window.layoutIfNeeded()
                    host.layoutSubtreeIfNeeded()
                    moved = scrollViews(host).contains { $0.contentView.bounds.origin.y > 400 }
                    if moved { break }
                    RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.01))
                } while Date() < deadline
                #expect(moved, "The actual week viewport must leave midnight automatically")
                // The 14:30 meeting sits in the 14:00 row. It is on screen only when that row lies
                // entirely inside the viewport the scroll view actually shows.
                let scroller = try #require(hourScroller(host))
                #expect(hourRowIsVisible(14, in: scroller),
                        "Upcoming meeting must actually be visible: offset \(scroller.contentView.bounds.origin.y), viewport \(scroller.contentView.bounds.height)")
                let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: bitmap)
                try save(bitmap, name: "calendar-initial-\(dark ? "dark" : "light")")
            }
        }
    }

    /// 2026-11-05: on the day view, the red bar beside a scheduled job stretched down the whole jobs column when the events column
    /// beside it was taller, because the two columns share one height and each row filled its share. A row keeps its own height.
    @Test func aJobRowOnTheDayViewKeepsItsOwnHeightBesideATallEventList() throws {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.firstWeekday = 2
        let day = try #require(gregorian.date(from: DateComponents(year: 2026, month: 11, day: 6)))
        let tomorrow = day.addingTimeInterval(86_400 + 10 * 3600)
        let events = (0..<9).map { index -> PickyCalendarItem in
            let start = day.addingTimeInterval(TimeInterval(9 + index) * 3600)
            let event = PickyCalendarEvent(ref: "google:e\(index)", title: "Event \(index)", start: start, end: start.addingTimeInterval(1800))
            return PickyCalendarItem(kind: .event(event), start: start, end: event.end, allDay: false, title: event.title, googleEvent: event)
        }
        var job = PickyCronJobPresentation(id: "backup", name: "Backup check", status: .active, enabled: true, schedule: "0 3 * * *", runAtText: nil,
                                           nextRunAt: nil, lastRunAt: day.addingTimeInterval(3 * 3600), completedAt: nil, lastExitCode: 1)
        job.executions = [.init(date: day.addingTimeInterval(3 * 3600), exitCode: 1)]
        let days = [day]
        // `now` is another day, so the strip draws no red current-time marker that would look like a bar.
        let lane = PickyCronCalendarData(PickyHubCronCalendarView.input(jobs: [job], mode: .day, days: days, now: tomorrow, calendar: gregorian)).layout.lane
        try #require(lane.rows.count == 1)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let view = PickyHubCalendarDayView(day: day, items: events, jobRows: lane.rows, now: tomorrow, calendar: gregorian,
                                               open: { _ in }, openCell: { _, _, _ in })
                .environment(\.locale, Locale(identifier: "en_US"))
                .background(PickyHubTheme.Colors.canvas)
            let bitmap = try rasterize(view, name: "calendar-day-job-row", width: 800, height: 700)
            // The failed job's bar is red. The tallest red run in the picture is that bar (a glyph's stem is far shorter).
            var tallest = 0
            for x in 0..<bitmap.pixelsWide {
                var run = 0
                for y in 0..<bitmap.pixelsHigh {
                    guard let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { run = 0; continue }
                    let isRed = color.redComponent > 0.6 && color.greenComponent < 0.4 && color.blueComponent < 0.4 && color.alphaComponent > 0.9
                    run = isRed ? run + 1 : 0
                    tallest = max(tallest, run)
                }
            }
            // The bar covers a title line and a detail line (about 36 points, 72 pixels at 2x); stretched it ran past 300 points.
            #expect(tallest >= 40, "the failed job's bar is drawn")
            #expect(tallest <= 140, "the bar is as tall as its row, not the events column (\(tallest) px)")
        }
    }

    @Test func detailDescribesTheScheduleAsTimesInsteadOfCronSyntax() throws {
        let job = PickyCronJobPresentation(id: "daily", name: "Slack backup", status: .active, enabled: true,
            schedule: "30 10,20 * * *", runAtText: nil, nextRunAt: nil, lastRunAt: Date(), completedAt: nil, lastExitCode: 0)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let detail = PickyHubCronOccurrenceDetail(occurrence: .init(job: job, date: Date(), kind: .actual),
                prompt: .loaded("Back up my Slack messages.\nSave the archive to the project folder.\nReport any files that could not be saved."))
            _ = try rasterize(detail.environment(\.locale, Locale(identifier: "en_US"))
                .preferredColorScheme(.light).background(PickyHubTheme.Colors.canvas),
                name: "calendar-instructions", width: 580, height: 620)
            // Times read the way the calendar writes them in the app's language (the narrow no-break space before PM folds to a space).
            let schedule = PickyCronCalendarPresentation.schedule(job).replacingOccurrences(of: "\u{202F}", with: " ")
            #expect(schedule.contains("10:30 AM, 8:30 PM"))
            #expect(!schedule.contains("*"), "The detail line must not show the raw cron rule: \(schedule)")
        }
    }

    @Test func monthMarksFailuresAndTheNarrowAgendaListsEveryRecordedRun() throws {
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 9, day: 18, hour: 9)))
        let job = PickyCronJobPresentation(id: "backup", name: "Backup documents", status: .active, enabled: true,
            schedule: nil, runAtText: nil, nextRunAt: now.addingTimeInterval(3600), lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        var history = PickyCronJobPresentation(id: "archive", name: "Past backup", status: .completed, enabled: false,
            schedule: nil, runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        history.executions = [
            .init(date: now.addingTimeInterval(-86400), exitCode: 0),
            .init(date: now.addingTimeInterval(-3600), exitCode: 1)
        ]
        let jobs = [job, history]
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            for (width, month, height) in [(900.0, true, 760.0), (510.0, false, 660.0)] {
                _ = try rasterize(PickyHubCronCalendarView(jobs: jobs, now: now, mode: month ? .month : .week)
                    .environment(\.locale, Locale(identifier: "en_US")), name: "calendar-\(month ? "month" : "agenda")", width: width, height: height)
            }
            // The month marks only the day of the failed run; it does not list jobs.
            let month = layout(jobs: jobs, now: now, interval: monthGridInterval(containing: now))
            #expect(month.failuresByDay == [Calendar.current.startOfDay(for: now.addingTimeInterval(-3600)): 1])
            // The narrow agenda still lists both recorded runs beside the future job.
            let week = layout(jobs: jobs, now: now, interval: try #require(calendar.dateInterval(of: .weekOfYear, for: now)))
            let agendaNames = week.dayGroups.values.flatMap { $0 }.map(\.event.job.name)
            #expect(agendaNames.filter { $0 == "Past backup" }.count == 2, "Agenda: \(agendaNames)")
            #expect(agendaNames.filter { $0 == "Backup documents" }.count == 1, "Agenda: \(agendaNames)")
            // Toolbar, lane and view labels resolve to text instead of leaking catalog keys.
            for key in ["hub.calendar.day", "hub.calendar.lane.delivered", "hub.calendar.lane.checkedOnly", "hub.calendar.compactAgenda"] {
                #expect(L10n.t(key) != key, "\(key) must be localized")
            }
        }
    }

    @Test func jobRowsListPendingOneTimeJobsAboveFinishedOnes() throws {
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 9, day: 18, hour: 9)))
        func once(_ id: String, _ name: String, hours: Double) -> PickyCronJobPresentation {
            let date = now.addingTimeInterval(hours * 3600)
            guard hours < 0 else {
                return .init(id: id, name: name, status: .active, enabled: true, schedule: nil, runAtText: nil,
                    nextRunAt: date, lastRunAt: nil, completedAt: nil, lastExitCode: nil, once: true)
            }
            var job = PickyCronJobPresentation(id: id, name: name, status: .completed, enabled: false, schedule: nil,
                runAtText: nil, nextRunAt: nil, lastRunAt: date, completedAt: date, lastExitCode: 0, once: true)
            job.executions = [.init(date: date, exitCode: 0)]
            return job
        }
        // Two runs a day: all succeeded, mixed, then all failed.
        var hourly = PickyCronJobPresentation(id: "hourly", name: "Hourly check", status: .active, enabled: true,
            schedule: "0 13,16 * * 1-5", runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        hourly.executions = [(-3, 0), (-3, 0), (-2, 0), (-2, 1), (-1, 1), (-1, 1)].enumerated().map { index, run in
            .init(date: now.addingTimeInterval(Double(run.0) * 86400 + Double(index % 2) * 3 * 3600), exitCode: run.1)
        }
        let jobs = [once("old", "Old cleanup", hours: -50), once("later", "Later backup", hours: 5), hourly,
                    once("recent", "Recent report", hours: -1), once("soon", "Soon deploy", hours: 1)]
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            _ = try rasterize(PickyHubCronCalendarView(jobs: jobs, now: now)
                .environment(\.locale, Locale(identifier: "en_US")), name: "calendar-jobs-lane", width: 900, height: 900)
            // Repeating jobs first. Then pending one-time jobs by nearest run, then finished ones, latest run first.
            let rows = layout(jobs: jobs, now: now, interval: monthGridInterval(containing: now)).jobRows
            #expect(rows.map(\.id) == ["hourly", "soon", "later", "recent", "old"])
        }
    }

    /// Google events arrive after the first render; the week must move to them instead of staying at the default hour.
    @Test func eventsThatArriveLaterRefocusTheExistingWeekViewport() throws {
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 9, day: 18, hour: 10)))
        let fixture = CronCalendarHistoryFixture(now: now)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let host = NSHostingView(rootView: AnyView(CronCalendarHistoryFixtureView(fixture: fixture)))
            host.frame = NSRect(x: 0, y: 0, width: 900, height: 660)
            let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            defer { window.contentView = nil; window.close(); host.rootView = AnyView(EmptyView()) }
            // With nothing to show yet the week opens at 8:00.
            try #require(waitForLayout(host) { self.hourScroller(host).map { $0.contentView.bounds.origin.y > 200 } ?? false })
            let offset = try #require(hourScroller(host)?.contentView.bounds.origin.y)
            let start = now.addingTimeInterval(7.5 * 3600)
            let event = PickyCalendarEvent(ref: "google:late", title: "Late review", start: start, end: start.addingTimeInterval(3600))
            fixture.items = [PickyCalendarItem(kind: .event(event), start: start, end: event.end, allDay: false, title: event.title, googleEvent: event)]
            #expect(waitForLayout(host) { (self.hourScroller(host)?.contentView.bounds.origin.y ?? 0) > offset + 100 })
            let scroller = try #require(hourScroller(host))
            let hour = Calendar.current.component(.hour, from: start)
            #expect(hourRowIsVisible(hour, in: scroller),
                    "The arrived event must be in the viewport: offset \(scroller.contentView.bounds.origin.y), viewport \(scroller.contentView.bounds.height)")
            let image = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: image)
            try save(image, name: "calendar-arrived-events")
        }
    }

    @Test func longInstructionsStartAtTheTopWithRoomToRead() throws {
        let job = PickyCronJobPresentation(id: "long-prompt", name: "Long instruction task", status: .active, enabled: true,
            schedule: "*/10 * * * *", runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        let text = "Read this first.\n" + Array(repeating: "Review the pending tasks and report changes.\n", count: 60).joined()
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let view = PickyHubCronOccurrenceDetail(occurrence: .init(job: job, date: Date(), kind: .next), prompt: .loaded(text))
                .preferredColorScheme(.light).background(PickyHubTheme.Colors.canvas)
            let host = NSHostingView(rootView: AnyView(view))
            host.frame = NSRect(x: 0, y: 0, width: 580, height: 620)
            let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            defer { window.contentView = nil; window.close(); host.rootView = AnyView(EmptyView()) }
            try #require(waitForLayout(host) { self.scrollViews(host).contains { $0.contentView.bounds.height >= 300 } })
            let scroller = try #require(scrollViews(host).first { $0.contentView.bounds.height >= 300 })
            #expect(scroller.contentView.bounds.minY < 1)
            let image = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: image)
            // The viewport is tall enough for several lines, and the prompt is longer than it,
            // so the top-anchored offset above is the only thing that shows the first line.
            let document = try #require(scroller.documentView)
            #expect(document.frame.height > scroller.contentView.bounds.height)
            try save(image, name: "calendar-long-instructions")
        }
    }

    private func waitForLayout(_ host: NSView, condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(2)
        repeat {
            host.layoutSubtreeIfNeeded()
            if condition() { return true }
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.01))
        } while Date() < deadline
        return condition()
    }

    private func scrollViews(_ view: NSView) -> [NSScrollView] {
        ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
    }

    /// The week grid's hour list: the tall scroll view that moved furthest down.
    private func hourScroller(_ host: NSView) -> NSScrollView? {
        scrollViews(host).filter { $0.contentView.bounds.height > 200 }
            .max { $0.contentView.bounds.origin.y < $1.contentView.bounds.origin.y }
    }

    /// Week rows are exactly one hour tall whatever their events, so a row spans `hour * height` to `(hour + 1) * height`.
    private func hourRowIsVisible(_ hour: Int, in scroller: NSScrollView) -> Bool {
        let height = PickyHubCalendarWeekGrid.hourHeight(fontScale: 1)
        let top = scroller.contentView.bounds.origin.y
        return top <= CGFloat(hour) * height + 1 && top + scroller.contentView.bounds.height >= CGFloat(hour + 1) * height - 1
    }

    private var calendar: Calendar {
        var value = Calendar.current
        value.firstWeekday = 2
        return value
    }

    private func monthGridInterval(containing date: Date) -> DateInterval {
        let month = calendar.dateInterval(of: .month, for: date)!
        let start = calendar.dateInterval(of: .weekOfYear, for: month.start)!.start
        let end = calendar.dateInterval(of: .weekOfYear, for: month.end.addingTimeInterval(-1))!.end
        return DateInterval(start: start, end: end)
    }

    private func layout(jobs: [PickyCronJobPresentation], now: Date, interval: DateInterval) -> PickyCronCalendarLayout {
        PickyCronCalendarLayout(PickyCronCalendarInput(jobs: jobs, interval: interval, now: now, calendar: calendar))
    }

    private func rasterize(_ view: some View, name: String, width: CGFloat, height: CGFloat, dark: Bool = false) throws -> NSBitmapImageRep {
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
            view.frame(width: width, height: height), logicalSize: CGSize(width: width, height: height),
            scale: 2, appearance: dark ? .darkAqua : .aqua
        ))
        try save(bitmap, name: name)
        return bitmap
    }

    private func save(_ bitmap: NSBitmapImageRep, name: String) throws {
        let request = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/render-gallery/.calendar-output-path")
        if let path = try? String(contentsOf: request, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), !path.isEmpty {
            let output = URL(fileURLWithPath: path, isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try #require(bitmap.representation(using: .png, properties: [:])).write(to: output.appendingPathComponent(name + ".png"))
        }
    }
}

@MainActor
private final class CronCalendarHistoryFixture: ObservableObject {
    let now: Date
    @Published var items: [PickyCalendarItem] = []
    init(now: Date) { self.now = now }
}

private struct CronCalendarHistoryFixtureView: View {
    @ObservedObject var fixture: CronCalendarHistoryFixture
    var body: some View {
        PickyHubCronCalendarView(jobs: [], now: fixture.now, mode: .week, items: fixture.items, googleStatus: .listed)
            .environment(\.locale, Locale(identifier: "en_US"))
            .preferredColorScheme(.light)
            .padding(20).background(PickyHubTheme.Colors.canvas)
    }
}
