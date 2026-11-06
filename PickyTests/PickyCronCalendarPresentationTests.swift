import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyCronCalendarPresentationTests {
    @Test func initialHourTargetsUpcomingJobInsteadOfMidnight() throws {
        let now = Date(timeIntervalSince1970: 1_789_696_800)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let day = calendar.startOfDay(for: now)
        let morning = day.addingTimeInterval(10 * 3600)
        let afternoon = day.addingTimeInterval(15 * 3600)
        let events = [
            PickyCronCalendarOccurrence(job: job(), date: morning, kind: .actual),
            PickyCronCalendarOccurrence(job: job(), date: afternoon, kind: .next)
        ]
        #expect(PickyCronCalendarPresentation.initialHour(occurrences: events, now: day.addingTimeInterval(12 * 3600), calendar: calendar) == 14)
        #expect(PickyCronCalendarPresentation.initialHour(occurrences: [events[0]], now: afternoon, calendar: calendar) == 9)
    }

    @Test func scheduleDescribesCommonRulesWithoutExposingCronSyntax() {
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyCronCalendarPresentation.schedule(job("30 10,20 * * *")) == "매일 오전 10:30, 오후 8:30")
            #expect(PickyCronCalendarPresentation.schedule(job("30 17 * * 1-5")) == "평일 오후 5:30")
            #expect(PickyCronCalendarPresentation.schedule(job("*/15 * * * *")) == "15분마다 실행")
            #expect(PickyCronCalendarPresentation.schedule(job("0 9 1 * *")) == "사용자 지정 반복")
        }
    }

    @Test func scheduleTimesFollowTheAppsLanguage() {
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let text = PickyCronCalendarPresentation.schedule(job("30 17 * * 1-5")).replacingOccurrences(of: "\u{202F}", with: " ")
            #expect(text == "Weekdays at 5:30 PM")
            #expect(PickyCronCalendarPresentation.schedule(job("0 9 * * 6,0")).replacingOccurrences(of: "\u{202F}", with: " ") == "Weekends at 9:00 AM")
        }
    }

    /// 2026-11-05: while Cron was not yet installed the calendar offered "set up now" beside "Picky will set it up shortly", though the
    /// daemon installs it by itself. The banner offers "try again" only after a failed install; waiting just says so.
    @Test func theSetupBannerOffersARetryOnlyAfterAFailure() {
        func banner(error: String? = nil, busy: Bool = false, owners: [String] = [], canRemove: Bool = false) -> PickyCronSetupBanner {
            PickyCronSetupBanner.choose(errorMessage: error, isBusy: busy, conflictOwners: owners, canRemoveDuplicates: canRemove)
        }
        #expect(banner() == .settingUp, "idle and not yet started: the same quiet line, no button")
        #expect(banner(busy: true) == .settingUp)
        #expect(banner(error: "npm install failed") == .failed("npm install failed"))
        #expect(banner(error: "npm install failed", busy: true) == .failed("npm install failed"), "a failure is said even while a retry runs")
        #expect(banner(owners: ["/a/cron"], canRemove: true) == .duplicate(owners: ["/a/cron"], canRemove: true))
        #expect(banner(busy: true, owners: ["/a/cron"]) == .settingUp, "a copy in the way is only reported once nothing is installing")
    }

    @Test func executionStatusComesFromTheOccurrenceNotTheJobsLastResult() {
        let failed = PickyCronCalendarOccurrence(job: job(), date: Date(), kind: .actual,
            execution: .init(date: Date(), exitCode: 1))
        let success = PickyCronCalendarOccurrence(job: job(), date: Date(), kind: .actual,
            execution: .init(date: Date(), exitCode: 0))
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyCronCalendarPresentation.status(failed) == "실패")
            #expect(PickyCronCalendarPresentation.status(success) == "완료")
        }
    }

    @Test func groupedExecutionsDoNotHideFailureBehindEarlierSuccess() {
        let date = Date(timeIntervalSince1970: 100)
        let events = [0, 0, 1].enumerated().map { index, code in
            PickyCronCalendarOccurrence(job: job(), date: date.addingTimeInterval(Double(index)), kind: .actual,
                execution: .init(date: date.addingTimeInterval(Double(index)), exitCode: code))
        }
        let groups = PickyCronCalendarPresentation.groups(events)
        #expect(groups.count == 2)
        #expect(groups.map(\.count) == [2, 1])
        #expect(groups[0].occurrences.map { $0.execution?.exitCode } == [0, 0])
        #expect(groups[1].occurrences.map { $0.execution?.exitCode } == [1])
        #expect(groups.map { $0.event.execution?.exitCode } == [0, 1])
    }

    @Test func calendarDataReplacesOccurrencesWhenJobsOrFiltersChange() {
        let day = Calendar.current.startOfDay(for: Date())
        var input = PickyCronCalendarInput(jobs: [job("*/10 * * * *")],
            interval: .init(start: day, duration: 86400), now: day)
        let data = PickyCronCalendarData(input)
        #expect(!data.layout.events.isEmpty)
        input.showsRepeating = false
        data.update(input)
        #expect(data.layout.events.isEmpty)
        input.showsRepeating = true
        data.update(input)
        #expect(!data.layout.events.isEmpty)
        input.jobs = []
        data.update(input)
        #expect(data.layout.events.isEmpty)
        #expect(data.layout.dayGroups.isEmpty)
    }

    @Test func foldedMarksReportFailuresAndNeverClaimSuccessWithoutExitCode() {
        let date = Date(timeIntervalSince1970: 100)
        func run(_ code: Int?) -> PickyCronCalendarOccurrence {
            .init(job: job(), date: date, kind: .actual, execution: .init(date: date, exitCode: code))
        }
        let next = PickyCronCalendarOccurrence(job: job(), date: date, kind: .next)
        let projected = PickyCronCalendarOccurrence(job: job(), date: date, kind: .projected)
        #expect(PickyCronCalendarPresentation.dayStatus([run(0), run(1), run(0)]) == .mixed)
        #expect(PickyCronCalendarPresentation.dayStatus([run(1), run(2)]) == .failed)
        #expect(PickyCronCalendarPresentation.dayStatus([run(1), run(nil)]) == .failed)
        #expect(PickyCronCalendarPresentation.dayStatus([run(0), run(0)]) == .succeeded)
        #expect(PickyCronCalendarPresentation.dayStatus([run(0), run(nil)]) == .executed)
        #expect(PickyCronCalendarPresentation.dayStatus([run(0), next]) == .succeeded)
        #expect(PickyCronCalendarPresentation.dayStatus([projected, next]) == .scheduled)
        #expect(PickyCronCalendarPresentation.dayStatus([projected]) == .projected)
        #expect(PickyCronCalendarPresentation.dayStatus([]) == nil)
    }

    @Test func foldedLineStaysRedWhenOneJobFailedEveryRun() {
        let date = Date(timeIntervalSince1970: 100)
        func run(_ id: String, _ code: Int) -> PickyCronCalendarOccurrence {
            .init(job: job().renamed(id), date: date, kind: .actual, execution: .init(date: date, exitCode: code))
        }
        #expect(PickyCronCalendarPresentation.foldedStatus([run("a", 1), run("a", 1), run("b", 0)]) == .failed)
        #expect(PickyCronCalendarPresentation.foldedStatus([run("a", 0), run("a", 1), run("b", 0)]) == .mixed)
        #expect(PickyCronCalendarPresentation.foldedStatus([run("a", 0), run("b", 0)]) == .succeeded)
        #expect(PickyCronCalendarPresentation.foldedStatus([]) == nil)
    }

    @Test func mixedDayReadsAsPartlyFailed() {
        let date = Date(timeIntervalSince1970: 100)
        let runs = [0, 1].map { PickyCronCalendarOccurrence(job: job(), date: date, kind: .actual, execution: .init(date: date, exitCode: $0)) }
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyCronCalendarPresentation.dayStatus(runs).map(PickyCronCalendarPresentation.status) == "일부 실패")
        }
    }

    @Test func monthMarksFailedDaysAndJobRowsListRepeatingJobsFirst() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let day = calendar.startOfDay(for: Date(timeIntervalSince1970: 1_789_696_800))
        let once = PickyCronJobPresentation(id: "once", name: "One-off", status: .active, enabled: true, schedule: nil,
            runAtText: nil, nextRunAt: day.addingTimeInterval(8 * 3600), lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        var daily = job("0 9 * * *")
        daily.executions = [.init(date: day.addingTimeInterval(-15 * 3600), exitCode: 1)]
        let input = PickyCronCalendarInput(jobs: [once, daily, job("30 9 * * *").renamed("other")],
            interval: .init(start: day.addingTimeInterval(-86400), duration: 3 * 86400), now: day, calendar: calendar)
        let layout = PickyCronCalendarLayout(input)

        let yesterday = day.addingTimeInterval(-86400)
        // The month shows only where something failed, not every planned run.
        #expect(layout.failuresByDay == [yesterday: 1])
        #expect(layout.lane == .empty, "The month builds no lane")
        #expect(layout.jobRows.map(\.id) == ["test", "other", "once"])
        #expect(layout.jobRows[0].occurrencesByDay[yesterday]?.count == 1)
        #expect(layout.jobRows[2].occurrencesByDay.keys.sorted() == [day])
    }

    @Test func nextRunUsesEnabledFutureRunsAcrossAllJobs() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        func make(_ id: String, enabled: Bool = true, next: Date?) -> PickyCronJobPresentation {
            .init(id: id, name: id, status: .active, enabled: enabled, schedule: "0 9 * * *",
                  runAtText: nil, nextRunAt: next, lastRunAt: nil, completedAt: nil, lastExitCode: nil)
        }
        let jobs = [make("past", next: now.addingTimeInterval(-60)),
                    make("disabled", enabled: false, next: now.addingTimeInterval(60)),
                    make("later", next: now.addingTimeInterval(7200)),
                    make("soon", next: now.addingTimeInterval(600))]
        #expect(PickyCronCalendarPresentation.nextRun(jobs: jobs, now: now)?.job.id == "soon")
        #expect(PickyCronCalendarPresentation.nextRun(jobs: Array(jobs.prefix(2)), now: now) == nil)
    }

    @Test func jobRowsPutPendingJobsAboveFinishedOnesWithinEachSection() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let now = Date(timeIntervalSince1970: 1_789_696_800)
        let day = calendar.startOfDay(for: now)
        func once(_ id: String, name: String? = nil, enabled: Bool, runAt: TimeInterval) -> PickyCronJobPresentation {
            let date = now.addingTimeInterval(runAt)
            var job = PickyCronJobPresentation(id: id, name: name ?? id, status: enabled ? .active : .completed,
                enabled: enabled, schedule: nil, runAtText: nil, nextRunAt: enabled ? date : nil,
                lastRunAt: enabled ? nil : date, completedAt: enabled ? nil : date, lastExitCode: enabled ? nil : 0, once: true)
            if !enabled { job.executions = [.init(date: date, exitCode: 0)] }
            return job
        }
        var paused = PickyCronJobPresentation(id: "paused", name: "paused", status: .disabled, enabled: false,
            schedule: "0 7 * * *", runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: 0)
        paused.executions = [.init(date: now.addingTimeInterval(-3600), exitCode: 0)]
        // Enabled but showing only past runs in the visible period must stay pending.
        var daily = job("0 6 * * *").renamed("daily")
        daily.executions = [.init(date: now.addingTimeInterval(-7200), exitCode: 0)]
        let jobs = [
            once("ran-earlier", enabled: false, runAt: -2 * 3600),
            once("later", enabled: true, runAt: 5 * 3600),
            once("ran-latest", enabled: false, runAt: -1800),
            once("soon-b", name: "B", enabled: true, runAt: 3600),
            once("soon-a", name: "A", enabled: true, runAt: 3600),
            paused, daily
        ]
        let input = PickyCronCalendarInput(jobs: jobs,
            interval: .init(start: day.addingTimeInterval(-86400), duration: 2 * 86400), now: now, calendar: calendar)
        let ids = PickyCronCalendarLayout(input).jobRows.map(\.id)
        #expect(ids == ["daily", "paused", "soon-a", "soon-b", "later", "ran-latest", "ran-earlier"])
    }

    @Test func jobRowsOrderRepeatingJobsByUpcomingRunNotByStaleOnesOrLastFailure() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let now = Date(timeIntervalSince1970: 1_789_696_800)
        let day = calendar.startOfDay(for: now)
        func repeating(_ id: String, _ schedule: String, status: PickyCronJobStatus = .active, enabled: Bool = true,
                       next: TimeInterval?, lastRun: TimeInterval? = nil, exitCode: Int? = nil) -> PickyCronJobPresentation {
            PickyCronJobPresentation(id: id, name: id, status: status, enabled: enabled, schedule: schedule,
                runAtText: nil, nextRunAt: next.map { now.addingTimeInterval($0) },
                lastRunAt: lastRun.map { now.addingTimeInterval($0) }, completedAt: nil, lastExitCode: exitCode)
        }
        let jobs = [
            // nextRunAt is hours old, so the job is really due at its next occurrence this evening.
            repeating("stale", "0 18 * * *", next: -3 * 3600),
            repeating("due-soon", "0 12 * * *", next: 3600),
            repeating("due-mid", "0 14 * * *", next: 3 * 3600),
            // A failed last run does not take an enabled job out of the pending group.
            repeating("failed-but-enabled", "0 22 * * *", status: .failed, next: 11 * 3600, lastRun: -3600, exitCode: 1),
            repeating("stopped", "0 7 * * *", status: .disabled, enabled: false, next: nil, lastRun: -1800, exitCode: 0)
        ]
        let input = PickyCronCalendarInput(jobs: jobs,
            interval: .init(start: day, duration: 2 * 86400), now: now, calendar: calendar)
        #expect(PickyCronCalendarLayout(input).jobRows.map(\.id) == ["due-soon", "due-mid", "stale", "failed-but-enabled", "stopped"])
    }

    @Test func hidingFinishedJobsKeepsUpcomingRunsTodaysRunsAndFailuresFromTheLastWeek() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        // 2026-10-27 22:00 KST, late in the day so "today" and "the last 24 hours" differ.
        let now = calendar.date(from: DateComponents(year: 2026, month: 10, day: 27, hour: 22))!
        func stopped(_ id: String, status: PickyCronJobStatus, once: Bool = false,
                     ranHoursAgo: Double, exitCode: Int?) -> PickyCronJobPresentation {
            let date = now.addingTimeInterval(-ranHoursAgo * 3600)
            var value = PickyCronJobPresentation(id: id, name: id, status: status, enabled: false,
                schedule: once ? nil : "0 3 * * *", runAtText: nil, nextRunAt: nil, lastRunAt: date,
                completedAt: once ? date : nil, lastExitCode: exitCode, once: once ? true : nil)
            value.executions = [.init(date: date, exitCode: exitCode)]
            return value
        }
        let jobs = [
            job("*/10 * * * *").renamed("enabled"),
            stopped("done-today", status: .completed, once: true, ranHoursAgo: 21, exitCode: 0),
            // 23 hours ago is yesterday: hidden although it is within 24 hours.
            stopped("done-yesterday", status: .completed, once: true, ranHoursAgo: 23, exitCode: 0),
            stopped("failed-6-days-ago", status: .failed, ranHoursAgo: 6 * 24, exitCode: 1),
            stopped("failed-8-days-ago", status: .failed, ranHoursAgo: 8 * 24, exitCode: 1),
            stopped("turned-off", status: .disabled, ranHoursAgo: 2 * 24, exitCode: 0)
        ]
        let start = calendar.date(byAdding: .day, value: -10, to: calendar.startOfDay(for: now))!
        var input = PickyCronCalendarInput(jobs: jobs, interval: .init(start: start, duration: 12 * 86400),
            now: now, showsFinished: false, calendar: calendar)
        #expect(Set(PickyCronCalendarLayout(input).jobRows.map(\.id))
            == ["enabled", "done-today", "failed-6-days-ago"])
        input.showsFinished = true
        #expect(Set(PickyCronCalendarLayout(input).jobRows.map(\.id)) == Set(jobs.map(\.id)))
    }

    private func job(_ schedule: String = "0 9 * * *") -> PickyCronJobPresentation {
        .init(id: "test", name: "Calendar job", status: .active, enabled: true, schedule: schedule,
              runAtText: nil, nextRunAt: nil, lastRunAt: nil, completedAt: nil, lastExitCode: 0)
    }
}

private extension PickyCronJobPresentation {
    func renamed(_ id: String) -> PickyCronJobPresentation {
        .init(id: id, name: id, status: status, enabled: enabled, schedule: schedule, runAtText: runAtText,
              nextRunAt: nextRunAt, lastRunAt: lastRunAt, completedAt: completedAt, lastExitCode: lastExitCode)
    }
}
