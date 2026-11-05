import Foundation
import Testing
@testable import Picky

/// The jobs lane under the week grid: what each day of each job says, and what the folded line counts.
struct PickyCronCalendarLaneTests {
    private var calendar: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = TimeZone(identifier: "UTC")!
        value.firstWeekday = 2
        return value
    }
    private let monday = Date(timeIntervalSince1970: 1_793_577_600) // 2026-11-02T00:00:00Z, a Monday
    private func at(_ day: Int, _ hour: Double) -> Date { monday.addingTimeInterval(TimeInterval(day) * 86_400 + hour * 3600) }
    private var week: [Date] { (0..<7).map { at($0, 0) } }
    /// Thursday evening.
    private var now: Date { at(3, 18.75) }

    private func job(_ id: String, schedule: String?, session: Bool = false, guarded: Bool = false, once: Bool = false,
                     runs: [(Double, Int?)] = [], next: Date? = nil) -> PickyCronJobPresentation {
        var job = PickyCronJobPresentation(id: id, name: id, status: .active, enabled: true, schedule: schedule, runAtText: nil,
                                           nextRunAt: next, lastRunAt: nil, completedAt: nil, lastExitCode: nil, once: once ? true : nil)
        job.executions = runs.map { PickyCronExecution(date: monday.addingTimeInterval($0.0 * 3600), exitCode: $0.1) }
        job.sessionTarget = session ? PickyCronSessionTarget(sessionId: "s", sessionFile: nil) : nil
        job.hasGuard = guarded
        job.createdAt = at(-30, 0)
        return job
    }

    private func lane(_ jobs: [PickyCronJobPresentation]) -> PickyCronLane {
        let input = PickyCronCalendarInput(jobs: jobs, interval: DateInterval(start: monday, duration: 7 * 86_400), now: now,
                                           showsFinished: true, calendar: calendar, laneDays: week, occurrenceLimit: 5_000)
        return PickyCronCalendarLayout(input).lane
    }

    private func cell(_ lane: PickyCronLane, _ id: String, day: Int) -> PickyCronLaneCell? {
        lane.rows.first { $0.job?.id == id }?.cells[at(day, 0)]
    }

    /// Of 44 runs in the week of 2026-11-02, 33 were handed to a session and logged no exit code. They are not successes.
    @Test func runsHandedToASessionAreCountedApartFromCompletedAndFailedOnes() throws {
        let backup = job("backup", schedule: "30 10,20 * * *", runs: [(10.5, 0), (20.5, 0), (24 + 10.5, 0), (24 + 20.5, 124)])
        let watch = job("pr-watch", schedule: "*/10 9-19 * * 1-5", session: true, runs: [(14.3, nil), (14.8, nil), (24 + 9, nil)])
        let result = lane([backup, watch])

        #expect(cell(result, "backup", day: 0)?.succeeded == 2)
        #expect(cell(result, "backup", day: 1)?.succeeded == 1)
        #expect(cell(result, "backup", day: 1)?.failed == 1)
        #expect(cell(result, "pr-watch", day: 0)?.delivered == 2)
        #expect(cell(result, "pr-watch", day: 0)?.succeeded == 0)
        #expect(result.failureCount == 1)
        #expect(result.runCount == 7)
        #expect(result.rows.first { $0.job?.id == "backup" }?.hasFailure == true)
        // Upcoming days count planned runs, and a job that checks every ten minutes does not print its dozens.
        let friday = try #require(cell(result, "pr-watch", day: 4))
        #expect(friday.planned == 66)
        #expect(PickyCronLaneMarks.plannedCount(friday) == nil)
        #expect(PickyCronLaneMarks.plannedCount(try #require(cell(result, "backup", day: 4))) == 2)
    }

    @Test func aGuardedJobsPassedTimesWithoutARunReadAsCheckedOnly() {
        let watch = job("mail-watch", schedule: "*/10 * * * *", guarded: true, runs: [(24 + 7.5, 0)])
        let plain = job("report", schedule: "0 9 * * 1-5")
        let result = lane([watch, plain])

        #expect(cell(result, "mail-watch", day: 0)?.checkedOnly == true)
        #expect(cell(result, "mail-watch", day: 1)?.checkedOnly == false, "A day it ran is not checked-only")
        #expect(cell(result, "mail-watch", day: 1)?.succeeded == 1)
        // Without a guard a missed day says nothing: the calendar cannot tell why it did not run.
        #expect(cell(result, "report", day: 0) == nil)
    }

    /// 2026-11-03: the Sunday 14:00 review ran on Tuesday morning, a catch-up after the Mac slept through Sunday.
    @Test func aRunOnADayTheRuleDoesNotFireIsMarkedOffSchedule() {
        let review = job("weekly-review", schedule: "0 14 * * 0", runs: [(24 + 8.5, 0)])
        let result = lane([review])

        #expect(cell(result, "weekly-review", day: 1)?.offSchedule == true)
        #expect(cell(result, "weekly-review", day: 6)?.planned == 1)
        #expect(cell(result, "weekly-review", day: 6)?.offSchedule == false)
    }

    @Test func oneTimeJobsShareOneRowAfterTheRecurringOnes() {
        let recurring = job("daily", schedule: "0 9 * * *", runs: [(9, 0)])
        let first = job("reminder", schedule: nil, once: true, runs: [(24 + 14, nil)])
        let second = job("deploy-check", schedule: nil, session: true, once: true, runs: [(24 + 15, nil)])
        let upcoming = job("later", schedule: nil, once: true, next: at(4, 10))
        let result = lane([first, recurring, second, upcoming])

        #expect(result.rows.map(\.id) == ["job:daily", "one-time"])
        #expect(result.rows.last?.kind == .oneTime(count: 3))
        let tuesday = result.rows.last?.cells[at(1, 0)]
        #expect(tuesday?.executed == 1)
        #expect(tuesday?.delivered == 1)
        #expect(result.rows.last?.cells[at(4, 0)]?.planned == 1)
        #expect(result.jobCount == 4)
    }

    @Test func aJobThatCannotRunLeadsTheLaneAndMarksItsStreak() {
        var blocked = job("orphan", schedule: "*/5 * * * *", next: at(3, 19))
        blocked.blocker = PickyCronJobBlocker(reason: .missingFolder, cwd: "/gone", guardCommand: nil, lastError: nil, streak: 0,
                                              since: at(2, 9), lastCheck: at(3, 18))
        let healthy = job("daily", schedule: "0 9 * * *", runs: [(9, 0)])
        let result = lane([healthy, blocked])

        #expect(result.rows.first?.job?.id == "orphan")
        #expect(cell(result, "orphan", day: 2)?.blocked == true)
        #expect(cell(result, "orphan", day: 3)?.blocked == true)
        #expect(cell(result, "orphan", day: 1) == nil)
        #expect(cell(result, "orphan", day: 5)?.planned == 0, "Its planned runs will not happen")
        #expect(result.failureCount == 1)
    }

    @Test func aCellWithSeveralKindsNumbersEveryMark() {
        var mixed = PickyCronLaneCell()
        mixed.succeeded = 1
        mixed.delivered = 2
        #expect(PickyCronLaneMarks.counts(mixed).map(\.shown) == [1, 2])
        var single = PickyCronLaneCell()
        single.delivered = 1
        #expect(PickyCronLaneMarks.counts(single).map(\.shown) == [nil])
    }
}
