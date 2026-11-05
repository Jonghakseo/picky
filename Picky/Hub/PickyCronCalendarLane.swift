import Foundation

/// How a recorded run ended, as the calendar can tell from Cron's log header.
enum PickyCronRunOutcome: Equatable {
    case succeeded, failed
    /// A session-scoped job hands its prompt to a Pi session. The log has no exit code: the result is in that conversation.
    case delivered
    /// A run whose log kept no exit code. Never reported as a success.
    case executed

    init?(_ occurrence: PickyCronCalendarOccurrence) {
        guard occurrence.kind == .actual else { return nil }
        if let code = occurrence.execution?.exitCode {
            self = code == 0 ? .succeeded : .failed
        } else {
            self = occurrence.job.sessionTarget != nil ? .delivered : .executed
        }
    }
}

/// One job (or the one-time jobs together) on one day of the jobs lane.
struct PickyCronLaneCell: Equatable {
    var succeeded = 0
    var failed = 0
    var delivered = 0
    var executed = 0
    var planned = 0
    /// A job with a pre-run check whose scheduled times on this day passed without a run: the check found nothing to do.
    var checkedOnly = false
    /// The job ran on a day its rule does not fire, usually a run Cron caught up on after the Mac was asleep.
    var offSchedule = false
    /// The job cannot run: a day of its failure streak, or a planned run that will not happen.
    var blocked = false
    var occurrences: [PickyCronCalendarOccurrence] = []

    var runs: Int { succeeded + failed + delivered + executed }
    var hasFailure: Bool { failed > 0 || blocked }
    var isEmpty: Bool { runs == 0 && planned == 0 && !checkedOnly && !blocked }
}

struct PickyCronLaneRow: Identifiable, Equatable {
    enum Kind: Equatable {
        case job(PickyCronJobPresentation)
        /// Every one-time job on one row, so a week of reminders does not push the recurring jobs out of sight.
        case oneTime(count: Int)
    }

    let kind: Kind
    let cells: [Date: PickyCronLaneCell]

    var id: String {
        switch kind {
        case .job(let job): "job:\(job.id)"
        case .oneTime: "one-time"
        }
    }

    var job: PickyCronJobPresentation? {
        if case .job(let job) = kind { return job }
        return nil
    }

    var hasFailure: Bool { job?.blocker != nil || cells.values.contains(where: \.hasFailure) }
}

/// The scheduled jobs of the shown days, kept off the time grid: one row per recurring job and one for the one-time jobs, each day
/// counting what happened. The calendar folds it into one line and opens it when something failed.
struct PickyCronLane: Equatable {
    let rows: [PickyCronLaneRow]
    let jobCount: Int
    let runCount: Int
    /// Failed runs, plus one for each job that cannot run.
    let failureCount: Int

    static let empty = PickyCronLane(rows: [], jobCount: 0, runCount: 0, failureCount: 0)

    private init(rows: [PickyCronLaneRow], jobCount: Int, runCount: Int, failureCount: Int) {
        self.rows = rows
        self.jobCount = jobCount
        self.runCount = runCount
        self.failureCount = failureCount
    }

    /// `events` are the occurrences of the shown period and `order` the jobs in the order the lane lists them.
    init(jobs: [PickyCronJobPresentation], events: [PickyCronCalendarOccurrence], order: [PickyCronJobPresentation],
         days: [Date], now: Date, calendar: Calendar) {
        let dayStarts = days.map { calendar.startOfDay(for: $0) }
        let byJob = Dictionary(grouping: events, by: \.job.id)
        var listed: [PickyCronJobPresentation] = []
        var seen = Set<String>()
        // Jobs with occurrences first, in the presentation order; then enabled recurring jobs that only checked.
        for job in order + jobs where seen.insert(job.id).inserted { listed.append(job) }

        var repeatingRows: [PickyCronLaneRow] = []
        var oneTimeCells: [Date: PickyCronLaneCell] = [:]
        var oneTimeJobs = Set<String>()
        for job in listed {
            var cells: [Date: PickyCronLaneCell] = [:]
            for occurrence in byJob[job.id] ?? [] {
                let day = calendar.startOfDay(for: occurrence.date)
                guard dayStarts.contains(day) else { continue }
                var cell = cells[day] ?? PickyCronLaneCell()
                cell.occurrences.append(occurrence)
                switch PickyCronRunOutcome(occurrence) {
                case .succeeded: cell.succeeded += 1
                case .failed: cell.failed += 1
                case .delivered: cell.delivered += 1
                case .executed: cell.executed += 1
                case nil:
                    if job.blocker != nil { cell.blocked = true } else { cell.planned += 1 }
                }
                cells[day] = cell
            }
            let repeating = PickyCronCalendarPresentation.isRepeating(job)
            for day in dayStarts {
                var cell = cells[day] ?? PickyCronLaneCell()
                if let blocker = job.blocker, let since = blocker.since,
                   day >= calendar.startOfDay(for: since), day <= calendar.startOfDay(for: now) {
                    cell.blocked = true
                }
                if repeating, let dayEnd = calendar.date(byAdding: .day, value: 1, to: day) {
                    if cell.runs > 0 {
                        cell.offSchedule = !PickyCronCalendarProjection.fires(job, in: DateInterval(start: day, end: dayEnd), timeZone: calendar.timeZone)
                    } else if job.hasGuard, job.enabled, job.blocker == nil, day < now {
                        let start = max(day, job.createdAt ?? day), end = min(dayEnd, now)
                        cell.checkedOnly = start < end
                            && PickyCronCalendarProjection.fires(job, in: DateInterval(start: start, end: end), timeZone: calendar.timeZone)
                    }
                }
                if !cell.isEmpty { cells[day] = cell }
            }
            guard !cells.isEmpty else { continue }
            if repeating {
                repeatingRows.append(PickyCronLaneRow(kind: .job(job), cells: cells))
            } else {
                oneTimeJobs.insert(job.id)
                for (day, cell) in cells {
                    var merged = oneTimeCells[day] ?? PickyCronLaneCell()
                    merged.succeeded += cell.succeeded
                    merged.failed += cell.failed
                    merged.delivered += cell.delivered
                    merged.executed += cell.executed
                    merged.planned += cell.planned
                    merged.blocked = merged.blocked || cell.blocked
                    merged.occurrences += cell.occurrences
                    oneTimeCells[day] = merged
                }
            }
        }
        // A job that cannot run leads, so the problem is the first row.
        var rows = repeatingRows.filter { $0.job?.blocker != nil } + repeatingRows.filter { $0.job?.blocker == nil }
        if !oneTimeCells.isEmpty {
            rows.append(PickyCronLaneRow(kind: .oneTime(count: oneTimeJobs.count), cells: oneTimeCells))
        }
        self.rows = rows
        jobCount = repeatingRows.count + oneTimeJobs.count
        let cells = rows.flatMap(\.cells.values)
        runCount = cells.reduce(0) { $0 + $1.runs }
        failureCount = cells.reduce(0) { $0 + $1.failed } + listed.filter { $0.blocker != nil && seen.contains($0.id) }
            .filter { job in rows.contains { $0.job?.id == job.id } || oneTimeJobs.contains(job.id) }.count
    }
}

extension PickyCronCalendarProjection {
    /// Whether a recurring job's rule has a time inside `interval`.
    static func fires(_ job: PickyCronJobPresentation, in interval: DateInterval, timeZone: TimeZone) -> Bool {
        guard let schedule = job.schedule, job.once != true, interval.duration > 0 else { return false }
        let probe = PickyCronJobPresentation(id: job.id, name: job.name, status: .active, enabled: true, schedule: schedule,
                                             runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        // The recurrence takes times strictly after `now`, so start a second early to include a time at the very start.
        return occurrences(jobs: [probe], interval: interval, now: interval.start.addingTimeInterval(-1), limit: 1,
                           schedulerTimeZone: timeZone).occurrences.contains { $0.kind == .projected }
    }
}
