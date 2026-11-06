import Foundation

/// Calendar-facing policy shared by the week, month and compact agenda.
struct PickyCronCalendarGroup: Identifiable {
    let event: PickyCronCalendarOccurrence
    let count: Int
    let occurrences: [PickyCronCalendarOccurrence]
    var id: String { event.id }
}

/// One status for several occurrences shown as a single mark: a folded
/// recurring-jobs line in the month grid or one cell of the job matrix.
enum PickyCronCalendarDayStatus: Equatable {
    case succeeded, failed, mixed, executed, scheduled, projected
    /// A planned run of a job whose working folder or guard keeps it from running.
    case blocked
}

/// A job row in the job matrix with its occurrences keyed by start of day.
struct PickyCronCalendarJobRow: Identifiable {
    let job: PickyCronJobPresentation
    let occurrencesByDay: [Date: [PickyCronCalendarOccurrence]]
    var id: String { job.id }
}

enum PickyCronCalendarPresentation {
    /// Matches the calendar filter: a job without a rule or marked once is one-time.
    static func isRepeating(_ job: PickyCronJobPresentation) -> Bool {
        job.schedule != nil && job.once != true
    }

    /// Whether the calendar lists a job while jobs with no upcoming run are hidden, its default.
    /// A job stays listed while it is running or enabled, for the rest of the day it last ran,
    /// and for seven calendar days (today included) after a failed run, so a stop is not missed.
    static func hasUpcomingOrRecentRun(_ job: PickyCronJobPresentation, now: Date, calendar: Calendar) -> Bool {
        if job.status == .running || job.enabled { return true }
        let today = calendar.startOfDay(for: now)
        guard let failureWindow = calendar.date(byAdding: .day, value: -6, to: today) else { return true }
        var runs = job.executions
        if let last = job.lastRunAt ?? job.completedAt { runs.append(.init(date: last, exitCode: job.lastExitCode)) }
        if runs.contains(where: { $0.date >= today }) { return true }
        let recent = runs.filter { $0.date >= failureWindow }
        return job.status == .failed ? !recent.isEmpty : recent.contains { ($0.exitCode ?? 0) != 0 }
    }

    /// Recorded results win over plans. Successes alongside failures read as mixed,
    /// a failure is never hidden, and a run without an exit code is not reported as a success.
    static func dayStatus(_ events: [PickyCronCalendarOccurrence]) -> PickyCronCalendarDayStatus? {
        guard !events.isEmpty else { return nil }
        let codes = events.filter { $0.kind == .actual }.map { $0.execution?.exitCode }
        if !codes.isEmpty {
            let failed = codes.contains { $0.map { $0 != 0 } ?? false }
            let succeeded = codes.contains { $0 == 0 }
            if failed { return succeeded ? .mixed : .failed }
            return codes.allSatisfy { $0 == 0 } ? .succeeded : .executed
        }
        return events.contains { $0.kind == .next } ? .scheduled : .projected
    }

    /// Status of a line that folds several jobs. A job whose runs all failed keeps the line red
    /// even when another job succeeded; otherwise the combined events decide.
    static func foldedStatus(_ events: [PickyCronCalendarOccurrence]) -> PickyCronCalendarDayStatus? {
        let byJob = Dictionary(grouping: events, by: { $0.job.id })
        if byJob.values.contains(where: { dayStatus($0) == .failed }) { return .failed }
        return dayStatus(events)
    }

    static func symbol(_ status: PickyCronCalendarDayStatus) -> String {
        switch status {
        case .succeeded: "checkmark.circle.fill"
        case .failed: "exclamationmark.circle.fill"
        case .mixed: "exclamationmark.triangle.fill"
        case .executed: "clock.arrow.circlepath"
        case .scheduled: "clock"
        case .projected: "repeat"
        case .blocked: "exclamationmark.triangle"
        }
    }

    static func status(_ status: PickyCronCalendarDayStatus) -> String {
        switch status {
        case .succeeded: L10n.t("hub.calendar.succeeded")
        case .failed: L10n.t("hub.calendar.failed")
        case .mixed: L10n.t("hub.calendar.partlyFailed")
        case .executed: L10n.t("hub.calendar.executed")
        case .scheduled: L10n.t("hub.calendar.scheduled")
        case .projected: L10n.t("hub.calendar.estimated")
        case .blocked: L10n.t("hub.calendar.blocked")
        }
    }

    /// Repeating jobs first, then one-time jobs. Within each section, running jobs come
    /// first, then other pending jobs by nearest planned run, then finished or stopped
    /// jobs by most recent run; ties break by name, then id. Pending is the job's own
    /// state, so a repeating job whose visible period holds only past runs still counts as pending.
    static func jobRows(_ events: [PickyCronCalendarOccurrence], now: Date, calendar: Calendar) -> [PickyCronCalendarJobRow] {
        var jobs: [String: PickyCronJobPresentation] = [:]
        var cells: [String: [Date: [PickyCronCalendarOccurrence]]] = [:]
        var firstPlanned: [String: Date] = [:]
        var upcoming: [String: Date] = [:]
        var lastRun: [String: Date] = [:]
        for event in events.sorted(by: { $0.date < $1.date }) {
            jobs[event.job.id] = jobs[event.job.id] ?? event.job
            cells[event.job.id, default: [:]][calendar.startOfDay(for: event.date), default: []].append(event)
            if event.kind == .actual {
                lastRun[event.job.id] = max(lastRun[event.job.id] ?? event.date, event.date)
            } else {
                firstPlanned[event.job.id] = min(firstPlanned[event.job.id] ?? event.date, event.date)
                if event.date >= now { upcoming[event.job.id] = min(upcoming[event.job.id] ?? event.date, event.date) }
            }
        }
        let rows = jobs.values.map { job in
            (row: PickyCronCalendarJobRow(job: job, occurrencesByDay: cells[job.id] ?? [:]),
             order: RowOrder(job: job, now: now, firstPlanned: firstPlanned[job.id], upcoming: upcoming[job.id], lastRun: lastRun[job.id]))
        }
        .sorted { $0.order.precedes($1.order) }
        .map(\.row)
        // A blocked job leads its section so the problem is the first thing in the matrix.
        let ordered = rows.filter { $0.job.blocker != nil } + rows.filter { $0.job.blocker == nil }
        return ordered.filter { isRepeating($0.job) } + ordered.filter { !isRepeating($0.job) }
    }

    /// One matrix cell. A blocked job's guard failures leave no run log, so the days its failure
    /// streak covers show as failed and its planned runs as blocked instead of scheduled.
    static func jobDayStatus(_ row: PickyCronCalendarJobRow, day: Date, now: Date, calendar: Calendar) -> PickyCronCalendarDayStatus? {
        let events = row.occurrencesByDay[day] ?? []
        guard let blocker = row.job.blocker else { return dayStatus(events) }
        let today = calendar.startOfDay(for: now)
        if let since = blocker.since, day >= calendar.startOfDay(for: since), day <= today { return .failed }
        if events.contains(where: { $0.kind != .actual }) { return .blocked }
        return dayStatus(events)
    }

    private struct RowOrder {
        let job: PickyCronJobPresentation
        let pending: Bool
        let planned: Date?
        let lastRun: Date?

        init(job: PickyCronJobPresentation, now: Date, firstPlanned: Date?, upcoming: Date?, lastRun: Date?) {
            self.job = job
            pending = job.status == .running || (job.enabled && job.status != .completed)
            // A stored run time already in the past is stale: prefer the next occurrence still ahead.
            let stored = job.nextRunAt ?? (job.schedule == nil ? PickyCronJobReader.parseDate(job.runAtText) : nil)
            planned = stored.flatMap { $0 >= now ? $0 : nil } ?? upcoming ?? stored ?? firstPlanned
            self.lastRun = [lastRun, job.lastRunAt ?? job.completedAt].compactMap { $0 }.max()
        }

        func precedes(_ other: RowOrder) -> Bool {
            if (job.status == .running) != (other.job.status == .running) { return job.status == .running }
            if pending != other.pending { return pending }
            if pending {
                switch (planned, other.planned) {
                case let (left?, right?) where left != right: return left < right
                case (_?, nil): return true
                case (nil, _?): return false
                default: break
                }
            }
            switch (lastRun, other.lastRun) {
            case let (left?, right?) where left != right: return left > right
            case (_?, nil): return true
            case (nil, _?): return false
            default: break
            }
            let name = job.name.localizedCaseInsensitiveCompare(other.job.name)
            if name != .orderedSame { return name == .orderedAscending }
            return job.id < other.job.id
        }
    }

    /// The earliest planned run at or after `now` across enabled jobs, independent
    /// of the visible period. A blocked job is skipped: its next planned run will not happen.
    static func nextRun(jobs: [PickyCronJobPresentation], now: Date) -> (job: PickyCronJobPresentation, date: Date)? {
        jobs.compactMap { job -> (job: PickyCronJobPresentation, date: Date)? in
            guard job.enabled, job.blocker == nil else { return nil }
            let date = job.nextRunAt ?? (job.schedule == nil ? PickyCronJobReader.parseDate(job.runAtText) : nil)
            guard let date, date >= now else { return nil }
            return (job, date)
        }
        .min { $0.date == $1.date ? $0.job.id < $1.job.id : $0.date < $1.date }
    }

    static func groups(_ events: [PickyCronCalendarOccurrence]) -> [PickyCronCalendarGroup] {
        var groups: [String: [PickyCronCalendarOccurrence]] = [:]
        for event in events {
            let outcome: String
            if event.kind == .actual, let code = event.execution?.exitCode {
                outcome = code == 0 ? "success" : "failure"
            } else { outcome = "unknown" }
            groups[event.job.id + ":" + event.kind.rawValue + ":" + outcome, default: []].append(event)
        }
        return groups.values.compactMap { items in
            items.min(by: { $0.date < $1.date }).map { PickyCronCalendarGroup(event: $0, count: items.count, occurrences: items.sorted { $0.date < $1.date }) }
        }.sorted { $0.event.date == $1.event.date ? $0.id < $1.id : $0.event.date < $1.event.date }
    }

    static func initialHour(occurrences: [PickyCronCalendarOccurrence], now: Date, calendar: Calendar = .current) -> Int {
        let today = occurrences.filter { calendar.isDate($0.date, inSameDayAs: now) }
        let target = today.first(where: { $0.date >= now }) ?? today.last ?? occurrences.first
        return max(0, calendar.component(.hour, from: target?.date ?? now) - 1)
    }

    static func schedule(_ job: PickyCronJobPresentation, calendar: Calendar = .current,
                         locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        guard let expression = job.schedule, job.once != true else { return L10n.t("hub.calendar.once") }
        let fields = expression.split(whereSeparator: \.isWhitespace)
        guard fields.count == 5 else { return L10n.t("hub.calendar.customSchedule") }
        if fields[0] == "*", fields.dropFirst().allSatisfy({ $0 == "*" }) {
            return L10n.t("hub.calendar.everyMinute")
        }
        if fields[0].hasPrefix("*/"), let step = Int(fields[0].dropFirst(2)), (1...59).contains(step),
           fields.dropFirst().allSatisfy({ $0 == "*" }) {
            return L10n.t("hub.calendar.everyMinutes", Int64(step))
        }
        guard let minute = Int(fields[0]), (0...59).contains(minute), fields[2] == "*", fields[3] == "*" else {
            return L10n.t("hub.calendar.customSchedule")
        }
        if fields[1] == "*", fields[4] == "*" { return L10n.t("hub.calendar.hourlyAt", Int64(minute)) }
        let hours = fields[1].split(separator: ",").compactMap { Int($0) }
        guard !hours.isEmpty, hours.count == fields[1].split(separator: ",").count, hours.allSatisfy({ (0...23).contains($0) }) else {
            return L10n.t("hub.calendar.customSchedule")
        }
        // The times read the way the calendar writes them (`평일 오후 5:30`), not as cron's 24-hour digits.
        let today = calendar.startOfDay(for: Date())
        let times = hours.compactMap { hour in
            calendar.date(bySettingHour: hour, minute: minute, second: 0, of: today)
                .map { PickyCalendarItems.clock($0, calendar: calendar, locale: locale) }
        }.joined(separator: ", ")
        switch fields[4] {
        case "*": return L10n.t("hub.calendar.dailyAt", times)
        case "1-5": return L10n.t("hub.calendar.weekdaysAt", times)
        case "0,6", "6,0": return L10n.t("hub.calendar.weekendsAt", times)
        default: return L10n.t("hub.calendar.customSchedule")
        }
    }

    static func symbol(_ event: PickyCronCalendarOccurrence) -> String {
        guard event.kind == .actual else { return event.kind == .next ? "clock" : "repeat" }
        guard let code = event.execution?.exitCode else { return "clock.arrow.circlepath" }
        return code == 0 ? "checkmark.circle.fill" : "exclamationmark.circle.fill"
    }

    static func status(_ event: PickyCronCalendarOccurrence) -> String {
        switch event.kind {
        case .next: return L10n.t("hub.calendar.scheduled")
        case .projected: return L10n.t("hub.calendar.estimated")
        case .actual:
            guard let code = event.execution?.exitCode else { return L10n.t("hub.calendar.executed") }
            return L10n.t(code == 0 ? "hub.calendar.succeeded" : "hub.calendar.failed")
        }
    }
}

/// What the calendar page's banner says while the Cron package is not installed. The primary daemon installs it by itself and retries
/// (`required-package-scheduler.ts`), so a user never has to start it: the one button for the install itself is "try again" after it
/// failed, and a banner that is only waiting just says so.
enum PickyCronSetupBanner: Equatable {
    /// The install failed with this message; "try again" runs it once more.
    case failed(String)
    /// Another copy of the tool is in the way. Picky does not install next to it, and the daemon stops trying until it is gone.
    case duplicate(owners: [String], canRemove: Bool)
    /// Being put in place, or about to be.
    case settingUp

    static func choose(errorMessage: String?, isBusy: Bool, conflictOwners: [String], canRemoveDuplicates: Bool) -> PickyCronSetupBanner {
        if let errorMessage { return .failed(errorMessage) }
        if !isBusy, !conflictOwners.isEmpty { return .duplicate(owners: conflictOwners, canRemove: canRemoveDuplicates) }
        return .settingUp
    }
}
