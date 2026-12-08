import Combine
import Foundation

/// Calendar data changes independently from scrolling, hover and popover state.
struct PickyCronCalendarInput: Equatable {
    var jobs: [PickyCronJobPresentation]
    let interval: DateInterval
    let now: Date
    var showsRepeating = true
    var showsOnce = true
    var showsHistory = true
    /// Jobs that will not run again. The calendar view hides them by default.
    var showsFinished = true
    var calendar = Calendar.current
    /// Builds the jobs lane for these days (the day and week views). The month view only marks failed days.
    var laneDays: [Date] = []
    /// Projected runs kept for the period. The week lane counts every planned run, so it needs more than the month's marks.
    var occurrenceLimit = 500
}

struct PickyCronCalendarLayout {
    let result: PickyCronCalendarProjectionResult
    let events: [PickyCronCalendarOccurrence]
    let eventsByDay: [Date: [PickyCronCalendarOccurrence]]
    let dayGroups: [Date: [PickyCronCalendarGroup]]
    let jobRows: [PickyCronCalendarJobRow]
    let lane: PickyCronLane
    /// Days with a failed run or a job that cannot run, and how many failed (runs, plus one per blocked job), for the month marks.
    let failuresByDay: [Date: Int]

    init(_ input: PickyCronCalendarInput) {
        result = PickyCronCalendarProjection.occurrences(
            jobs: input.jobs.filter { job in
                (job.once == true || job.schedule == nil ? input.showsOnce : input.showsRepeating)
                    && (input.showsFinished
                        || PickyCronCalendarPresentation.hasUpcomingOrRecentRun(job, now: input.now, calendar: input.calendar))
            },
            interval: input.interval, now: input.now, limit: input.occurrenceLimit, schedulerTimeZone: input.calendar.timeZone
        )
        events = result.occurrences.filter { input.showsHistory || $0.kind != .actual }
        eventsByDay = Dictionary(grouping: events) { input.calendar.startOfDay(for: $0.date) }
        dayGroups = eventsByDay.mapValues { PickyCronCalendarPresentation.groups($0) }
        jobRows = PickyCronCalendarPresentation.jobRows(events, now: input.now, calendar: input.calendar)
        lane = input.laneDays.isEmpty ? .empty : PickyCronLane(
            jobs: input.jobs, events: events, order: jobRows.map(\.job), days: input.laneDays, now: input.now, calendar: input.calendar)
        var failures: [Date: Int] = [:]
        for (day, occurrences) in eventsByDay {
            let failed = occurrences.filter { PickyCronRunOutcome($0) == .failed }.count
            if failed > 0 { failures[day] = failed }
        }
        let today = input.calendar.startOfDay(for: input.now)
        for job in input.jobs {
            guard let since = job.blocker?.since else { continue }
            var day = max(input.calendar.startOfDay(for: since), input.calendar.startOfDay(for: input.interval.start))
            while day <= today, day < input.interval.end {
                failures[day, default: 0] += 1
                guard let next = input.calendar.date(byAdding: .day, value: 1, to: day) else { break }
                day = next
            }
        }
        failuresByDay = failures
    }
}

@MainActor
final class PickyCronCalendarData: ObservableObject {
    @Published private(set) var layout: PickyCronCalendarLayout
    private var input: PickyCronCalendarInput

    init(_ input: PickyCronCalendarInput) {
        self.input = input
        layout = PickyCronCalendarLayout(input)
    }

    func update(_ input: PickyCronCalendarInput) {
        guard self.input != input else { return }
        self.input = input
        layout = PickyPerf.interval("cron_calendar_layout") { PickyCronCalendarLayout(input) }
    }
}
