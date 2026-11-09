//
//  PickyHubDashboardSummary.swift
//  Picky
//
//  What the Hub dashboard summarizes from the other Hub destinations: things
//  waiting on the user, the next scheduled runs, and today's Pickles.
//  Pure, so the rules can be checked without a view or a daemon.
//

import Foundation

/// The newest question a user has to answer, and where it waits.
struct PickyHubDashboardQuestion: Equatable {
    enum Owner: Equatable {
        case pickle(id: String, title: String)
        case mainAgent
    }

    let owner: Owner
    let updatedAt: Date?
}

/// One line of the dashboard's "Needs attention" card. Each line opens the
/// place where the user can act on it.
enum PickyHubDashboardAttention: Equatable, Identifiable {
    case questions(count: Int, latest: PickyHubDashboardQuestion)
    case blockedJobs(count: Int, firstName: String, reason: PickyCronJobBlocker.Reason)
    case memoryReview(count: Int, summary: String)
    case connectorNeedsSignIn(PickyConnectorID)

    var id: String {
        switch self {
        case .questions: "questions"
        case .blockedJobs: "blockedJobs"
        case .memoryReview: "memoryReview"
        case .connectorNeedsSignIn(let id): "connector.\(id.rawValue)"
        }
    }
}

/// A scheduled run that has not happened yet.
struct PickyHubDashboardUpcomingRun: Equatable, Identifiable {
    let jobID: String
    let name: String
    let date: Date
    let repeats: Bool

    var id: String { "\(jobID):\(date.timeIntervalSince1970)" }
}

/// A session as the dashboard needs it, decoupled from the HUD card type.
struct PickyHubDashboardSessionInput: Equatable {
    let id: String
    let title: String
    let status: PickySessionStatus
    let hasPendingQuestion: Bool
    let updatedAt: Date
}

enum PickyHubDashboardSummaryPolicy {
    /// Upcoming runs listed on the dashboard.
    static let upcomingLimit = 3
    /// How far ahead the dashboard looks for scheduled runs.
    static let upcomingHorizon: TimeInterval = 7 * 24 * 60 * 60

    /// The newest waiting question, counting the main agent's own question.
    /// A Pickle counts only while it waits for input with a question form
    /// open, the same rule the update dialog uses for waiting questions.
    static func questions(
        sessions: [PickyHubDashboardSessionInput],
        mainAgentHasQuestion: Bool,
        mainAgentAskedAt: Date? = nil
    ) -> (count: Int, latest: PickyHubDashboardQuestion)? {
        let waiting = sessions
            .filter { $0.status == .waiting_for_input && $0.hasPendingQuestion }
            .sorted { $0.updatedAt > $1.updatedAt }
        var candidates = waiting.map {
            PickyHubDashboardQuestion(owner: .pickle(id: $0.id, title: $0.title), updatedAt: $0.updatedAt)
        }
        if mainAgentHasQuestion {
            candidates.append(PickyHubDashboardQuestion(owner: .mainAgent, updatedAt: mainAgentAskedAt))
        }
        guard !candidates.isEmpty else { return nil }
        let latest = candidates.max { ($0.updatedAt ?? .distantPast) < ($1.updatedAt ?? .distantPast) } ?? candidates[0]
        return (candidates.count, latest)
    }

    /// Enabled jobs that cannot run, in the order the calendar lists them.
    static func blockedJobs(_ result: PickyCronJobReadResult?) -> [PickyCronJobPresentation] {
        guard case .jobs(let jobs) = result else { return [] }
        return jobs.filter { $0.enabled && $0.blocker != nil }
    }

    /// Lines of the "Needs attention" card, most urgent first: a question
    /// stops a Pickle, a blocked job misses its runs, then reviews and sign-ins.
    static func attention(
        questions: (count: Int, latest: PickyHubDashboardQuestion)?,
        jobs: PickyCronJobReadResult?,
        memoryProposal: (count: Int, summary: String)?,
        connectors: [PickyConnectorStatus]
    ) -> [PickyHubDashboardAttention] {
        var items: [PickyHubDashboardAttention] = []
        if let questions {
            items.append(.questions(count: questions.count, latest: questions.latest))
        }
        let blocked = blockedJobs(jobs)
        if let first = blocked.first, let reason = first.blocker?.reason {
            items.append(.blockedJobs(count: blocked.count, firstName: first.displayName, reason: reason))
        }
        if let memoryProposal, memoryProposal.count > 0 {
            items.append(.memoryReview(count: memoryProposal.count, summary: memoryProposal.summary))
        }
        for connector in connectors where connector.state == .needsReauth {
            items.append(.connectorNeedsSignIn(connector.id))
        }
        return items
    }

    /// The next run of each job that can run, soonest first. One row per job,
    /// so a job that runs every few minutes does not fill the list. A blocked
    /// job is listed under "Needs attention" instead, since its run would fail.
    static func upcoming(
        jobs result: PickyCronJobReadResult?,
        now: Date,
        limit: Int = upcomingLimit,
        timeZone: TimeZone = .current
    ) -> [PickyHubDashboardUpcomingRun] {
        guard case .jobs(let jobs) = result else { return [] }
        let runnable = jobs.filter { $0.enabled && $0.blocker == nil }
        guard !runnable.isEmpty else { return [] }
        let interval = DateInterval(start: now, duration: upcomingHorizon)
        // Each job is projected on its own. One shared projection capped at a fixed count lets a job that runs
        // every minute fill it and push every other job's next run out of the list.
        return runnable
            .compactMap { job -> PickyCronCalendarOccurrence? in
                PickyCronCalendarProjection.occurrences(
                    jobs: [job], interval: interval, now: now, limit: 3, schedulerTimeZone: timeZone
                )
                .occurrences
                .filter { $0.kind != .actual && $0.date >= now }
                .min { $0.date < $1.date }
            }
            .sorted { $0.date == $1.date ? $0.job.displayName < $1.job.displayName : $0.date < $1.date }
            .prefix(limit)
            .map {
                PickyHubDashboardUpcomingRun(
                    jobID: $0.job.id,
                    name: $0.job.displayName,
                    date: $0.date,
                    repeats: PickyCronCalendarPresentation.isRepeating($0.job)
                )
            }
    }

    /// How many Pickles were started today.
    static func todayCount(records: [PickyHubPickleRecord], now: Date, calendar: Calendar = .current) -> Int {
        let start = calendar.startOfDay(for: now)
        return records.reduce(0) { $0 + ($1.createdAt >= start && $1.createdAt <= now ? 1 : 0) }
    }

    /// The greeting's second line: what happened today and what needs the
    /// user, or the next run when nothing does. `nil` keeps the default line.
    static func greetingSummary(
        todayCount: Int,
        attentionCount: Int,
        nextRun: PickyHubDashboardUpcomingRun?,
        nextRunTime: (Date) -> String
    ) -> String? {
        var parts: [String] = []
        if todayCount > 0 {
            parts.append(L10n.t("hub.dashboard.summary.today", todayCount))
        }
        if attentionCount > 0 {
            parts.append(L10n.t("hub.dashboard.summary.attention", attentionCount))
        } else if let nextRun {
            parts.append(L10n.t("hub.dashboard.summary.next", nextRunTime(nextRun.date), nextRun.name))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    /// "Today 14:00", "Tomorrow 09:00", or "Fri 09:00".
    static func runTime(_ date: Date, now: Date, locale: Locale, calendar: Calendar = .current) -> String {
        let time = date.formatted(Date.FormatStyle(
            date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone
        ))
        if calendar.isDate(date, inSameDayAs: now) {
            return L10n.t("hub.dashboard.upcoming.today", time)
        }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return L10n.t("hub.dashboard.upcoming.tomorrow", time)
        }
        var style = Date.FormatStyle(locale: locale, calendar: calendar).weekday(.abbreviated)
        style.timeZone = calendar.timeZone
        return "\(date.formatted(style)) \(time)"
    }
}
