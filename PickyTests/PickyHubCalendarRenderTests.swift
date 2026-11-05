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

    @Test func firstWeekShowsAfternoonJobWithoutManualScrollInBothAppearances() throws {
        let day = Calendar.current.startOfDay(for: Date())
        let now = day.addingTimeInterval(10 * 3600)
        let job = PickyCronJobPresentation(
            id: "afternoon", name: "Afternoon briefing", status: .active, enabled: true,
            schedule: nil, runAtText: nil, nextRunAt: day.addingTimeInterval(14.5 * 3600),
            lastRunAt: nil, completedAt: nil, lastExitCode: nil
        )
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            for dark in [false, true] {
                let view = PickyHubCronCalendarView(jobs: [job], now: now, mode: .week)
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
                // The 14:30 job sits in the 14:00 row. It is on screen only when that row lies
                // entirely inside the viewport the scroll view actually shows.
                let scroller = try #require(hourScroller(host))
                #expect(hourRowIsVisible(14, in: scroller),
                        "Upcoming job must actually be visible: offset \(scroller.contentView.bounds.origin.y), viewport \(scroller.contentView.bounds.height)")
                let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: bitmap)
                try save(bitmap, name: "calendar-initial-\(dark ? "dark" : "light")")
            }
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
            let schedule = PickyCronCalendarPresentation.schedule(job)
            #expect(schedule.contains("10:30, 20:30"))
            #expect(!schedule.contains("*"), "The detail line must not show the raw cron rule: \(schedule)")
        }
    }

    @Test func monthAgendaAndJobViewsListEveryJobAndRecordedRun() throws {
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
            for (width, month, height) in [(900.0, true, 1300.0), (510.0, false, 660.0)] {
                _ = try rasterize(PickyHubCronCalendarView(jobs: jobs, now: now, mode: month ? .month : .week)
                    .environment(\.locale, Locale(identifier: "en_US")), name: "calendar-\(month ? "month" : "agenda")", width: width, height: height)
            }
            // Both recorded execution days appear beside the future job in the month cells and the narrow agenda.
            let month = layout(jobs: jobs, now: now, interval: monthGridInterval(containing: now))
            let monthNames = month.oneTimeDayGroups.values.flatMap { $0 }.map(\.event.job.name)
            #expect(monthNames.filter { $0 == "Past backup" }.count == 2, "Month cells: \(monthNames)")
            #expect(monthNames.filter { $0 == "Backup documents" }.count == 1, "Month cells: \(monthNames)")
            let week = layout(jobs: jobs, now: now, interval: try #require(calendar.dateInterval(of: .weekOfYear, for: now)))
            let agendaNames = week.dayGroups.values.flatMap { $0 }.map(\.event.job.name)
            #expect(agendaNames.filter { $0 == "Past backup" }.count == 2, "Agenda: \(agendaNames)")
            #expect(agendaNames.filter { $0 == "Backup documents" }.count == 1, "Agenda: \(agendaNames)")
            // The default job view lists each job once, with both executions in that job's row.
            #expect(month.jobRows.map(\.job.name).sorted() == ["Backup documents", "Past backup"])
            let pastRow = try #require(month.jobRows.first { $0.job.name == "Past backup" })
            #expect(pastRow.occurrencesByDay.count == 2)
            // Legend, toolbar and view labels resolve to text instead of leaking catalog keys.
            let legend = [PickyCronCalendarDayStatus.succeeded, .failed, .mixed, .executed, .scheduled, .projected]
                .map(PickyCronCalendarPresentation.status)
            #expect(Set(legend).count == legend.count && legend.allSatisfy { !$0.hasPrefix("hub.calendar.") }, "Legend: \(legend)")
            for key in ["hub.calendar.estimatedLegend", "hub.calendar.jobs", "hub.calendar.nextRun", "hub.calendar.compactAgenda"] {
                #expect(L10n.t(key) != key, "\(key) must be localized")
            }
        }
    }

    @Test func jobMatrixListsPendingOneTimeJobsAboveFinishedOnes() throws {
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
                .environment(\.locale, Locale(identifier: "en_US")), name: "calendar-jobs-order", width: 900, height: 520)
            // Repeating jobs first. Then pending one-time jobs by nearest run, then finished ones, latest run first.
            let rows = layout(jobs: jobs, now: now, interval: monthGridInterval(containing: now)).jobRows
            #expect(rows.map(\.id) == ["hourly", "soon", "later", "recent", "old"])
        }
    }

    @Test func loadedHistoryRefocusesTheExistingWeekViewport() throws {
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 9, day: 18, hour: 10)))
        let fixture = CronCalendarHistoryFixture(now: now)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let host = NSHostingView(rootView: AnyView(CronCalendarHistoryFixtureView(fixture: fixture)))
            host.frame = NSRect(x: 0, y: 0, width: 900, height: 660)
            let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            defer { window.contentView = nil; window.close(); host.rootView = AnyView(EmptyView()) }
            try #require(waitForLayout(host) { self.scrollViews(host).contains { $0.contentView.bounds.origin.y > 700 } })
            let offset = try #require(scrollViews(host).map { $0.contentView.bounds.origin.y }.max())
            // Deliver the page's history response through the production input boundary.
            // AX queries on an unshown SwiftUI host can block and are not a click test.
            let range = try #require(fixture.requested)
            let date = Calendar.current.date(byAdding: .day, value: 2, to: range.start)!.addingTimeInterval(7.5 * 3600)
            // A run that failed this week, so the job stays listed while finished jobs are hidden by default.
            var job = PickyCronJobPresentation(id: "past", name: "Morning archive", status: .failed, enabled: false,
                schedule: nil, runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: 1)
            job.executions = [.init(date: date, exitCode: 1)]
            fixture.jobs = [job]
            fixture.loadedInterval = range
            #expect(waitForLayout(host) { self.scrollViews(host).contains { $0.contentView.bounds.origin.y < offset - 100 && $0.contentView.bounds.origin.y > 100 } })
            // The loaded run sits in its own hour row; that row must end up inside the viewport.
            let scroller = try #require(hourScroller(host))
            let hour = Calendar.current.component(.hour, from: date)
            #expect(hourRowIsVisible(hour, in: scroller),
                    "Loaded historical execution must be in the viewport: offset \(scroller.contentView.bounds.origin.y), viewport \(scroller.contentView.bounds.height)")
            let image = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: image)
            try save(image, name: "calendar-loaded-history")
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

    /// Week rows are at least 72pt tall and one point taller with their divider, so a row
    /// starts at or after `hour * 72` and ends at or before `(hour + 1) * 74` whatever its events.
    private func hourRowIsVisible(_ hour: Int, in scroller: NSScrollView) -> Bool {
        let top = scroller.contentView.bounds.origin.y
        return top <= CGFloat(hour) * 72 && top + scroller.contentView.bounds.height >= CGFloat(hour + 1) * 74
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
    @Published var jobs: [PickyCronJobPresentation]
    @Published var loadedInterval: DateInterval?
    var requested: DateInterval?
    init(now: Date) {
        self.now = now
        jobs = [.init(id: "future", name: "Afternoon backup", status: .active, enabled: true,
            schedule: nil, runAtText: nil, nextRunAt: now.addingTimeInterval(4.5 * 3600), lastRunAt: nil, completedAt: nil, lastExitCode: nil)]
    }
}

private struct CronCalendarHistoryFixtureView: View {
    @ObservedObject var fixture: CronCalendarHistoryFixture
    var body: some View {
        PickyHubCronCalendarView(jobs: fixture.jobs, now: fixture.now, mode: .week, loadedHistoryInterval: fixture.loadedInterval,
            onVisibleIntervalChange: { fixture.requested = $0 })
            .environment(\.locale, Locale(identifier: "en_US"))
            .preferredColorScheme(.light)
            .padding(20).background(PickyHubTheme.Colors.canvas)
    }
}
