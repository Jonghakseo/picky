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
}

struct PickyCronCalendarLayout {
    let result: PickyCronCalendarProjectionResult
    let events: [PickyCronCalendarOccurrence]
    let eventsByDay: [Date: [PickyCronCalendarOccurrence]]
    let dayGroups: [Date: [PickyCronCalendarGroup]]
    let hourGroups: [Date: [Int: [PickyCronCalendarGroup]]]
    /// Month cells list one-time jobs individually and fold recurring jobs into one line.
    let oneTimeDayGroups: [Date: [PickyCronCalendarGroup]]
    let repeatingByDay: [Date: [PickyCronCalendarOccurrence]]
    let jobRows: [PickyCronCalendarJobRow]

    init(_ input: PickyCronCalendarInput) {
        result = PickyCronCalendarProjection.occurrences(
            jobs: input.jobs.filter { job in
                (job.once == true || job.schedule == nil ? input.showsOnce : input.showsRepeating)
                    && (input.showsFinished
                        || PickyCronCalendarPresentation.hasUpcomingOrRecentRun(job, now: input.now, calendar: input.calendar))
            },
            interval: input.interval, now: input.now, schedulerTimeZone: input.calendar.timeZone
        )
        events = result.occurrences.filter { input.showsHistory || $0.kind != .actual }
        eventsByDay = Dictionary(grouping: events) { input.calendar.startOfDay(for: $0.date) }
        dayGroups = eventsByDay.mapValues(PickyCronCalendarPresentation.groups)
        hourGroups = eventsByDay.mapValues { day in
            Dictionary(grouping: day) { input.calendar.component(.hour, from: $0.date) }
                .mapValues(PickyCronCalendarPresentation.groups)
        }
        oneTimeDayGroups = eventsByDay.compactMapValues { day in
            let items = day.filter { !PickyCronCalendarPresentation.isRepeating($0.job) }
            return items.isEmpty ? nil : PickyCronCalendarPresentation.groups(items)
        }
        repeatingByDay = eventsByDay.compactMapValues { day in
            let items = day.filter { PickyCronCalendarPresentation.isRepeating($0.job) }
            return items.isEmpty ? nil : items
        }
        jobRows = PickyCronCalendarPresentation.jobRows(events, now: input.now, calendar: input.calendar)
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
