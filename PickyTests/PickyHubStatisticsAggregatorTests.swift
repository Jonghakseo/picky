//
//  PickyHubStatisticsAggregatorTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyHubStatisticsAggregatorTests {
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }()

    @Test func filtersRecordsAtThePeriodBoundaryAndByProject() {
        let now = date("2026-07-16T12:00:00Z")
        let snapshot = PickyHubStatisticsSnapshot(
            generatedAt: now,
            records: [
                record(id: "before", project: "picky", activity: date("2026-07-09T23:59:59Z")),
                record(id: "boundary", project: "picky", activity: date("2026-07-10T00:00:00Z")),
                record(id: "other-project", project: "site", activity: date("2026-07-16T11:00:00Z"))
            ],
            usageSamples: [],
            pendingClassificationCount: 0
        )

        let result = PickyHubStatisticsAggregator.records(
            in: snapshot,
            filter: .init(period: .lastSevenDays, project: "picky"),
            now: now,
            calendar: calendar
        )

        #expect(result.map(\.id) == ["boundary"])
    }

    @Test func choosesInsightsDeterministicallyForTies() {
        let earlier = date("2026-07-14T10:00:00Z")
        let later = date("2026-07-15T10:00:00Z")
        let records = [
            record(id: "fix", title: "Fix", project: "alpha", activity: earlier, followUps: 3, delegations: 2, category: .fix),
            record(id: "research", title: "Research", project: "beta", activity: later, followUps: 3, delegations: 2, category: .research),
            record(id: "create", title: "Create", project: "alpha", activity: earlier, category: .create),
            record(id: "review", title: "Review", project: "beta", activity: earlier, category: .review)
        ]

        let insights = PickyHubStatisticsAggregator.workInsights(for: records)

        #expect(insights.topCategory?.category == .fix)
        #expect(insights.deepestPickle?.record.id == "research")
        #expect(insights.focusedProject?.project == "alpha")
        #expect(insights.distribution.map(\.category) == [.fix, .research, .create, .review])
    }

    @Test func aggregatesUsageForPeriodAndProject() {
        let now = date("2026-07-16T12:00:00Z")
        let snapshot = PickyHubStatisticsSnapshot(
            generatedAt: now,
            records: [],
            usageSamples: [
                usage(day: "2026-07-14", project: "picky", input: 10, output: 5, cache: 2),
                usage(day: "2026-07-15", project: "picky", input: 20, output: 10, cache: 4),
                usage(day: "2026-07-15", project: "other", input: 100, output: 100, cache: 100),
                usage(day: "2026-07-09", project: "picky", input: 100, output: 100, cache: 100)
            ],
            pendingClassificationCount: 0
        )

        let summary = PickyHubStatisticsAggregator.usageSummary(
            in: snapshot,
            filter: .init(period: .lastSevenDays, project: "picky"),
            now: now,
            calendar: calendar
        )

        #expect(summary.inputTokens == 30)
        #expect(summary.outputTokens == 15)
        #expect(summary.cacheTokens == 6)
        #expect(summary.totalTokens == 51)
        #expect(summary.days.map(\.day) == ["2026-07-14", "2026-07-15"])
        #expect(summary.models.count == 1)
    }

    @Test func usageScopeSeparatesEveryOwnerUnderTheSameProject() {
        let now = date("2026-07-16T12:00:00Z")
        func sample(_ owner: PickyHubUsageOwner?, input: Int, day: String = "2026-07-15") -> PickyHubUsageSample {
            var sample = usage(day: day, project: "Picky", input: input, output: 0, cache: 0)
            sample.owner = owner
            return sample
        }
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            sample(.main, input: 30),
            sample(.pickle, input: 70),
            sample(.task, input: 20),
            sample(.cron, input: 8),
            sample(.memoryCleanup, input: 2),
            // An older daemon, or an owner this app does not know: combined view only.
            sample(nil, input: 5),
            // Outside the window.
            sample(.main, input: 1_000, day: "2026-06-01")
        ], pendingClassificationCount: 0)
        let start = date("2026-07-10T00:00:00Z")
        func total(_ scope: PickyHubUsageScope) -> Int {
            PickyHubStatisticsAggregator.usageSummary(in: snapshot, start: start, scope: scope, now: now, calendar: calendar).totalTokens
        }

        #expect(total(.all) == 135)
        #expect(total(.owner(.main)) == 30)
        #expect(total(.owner(.pickle)) == 70)
        #expect(total(.owner(.task)) == 20)
        #expect(total(.owner(.cron)) == 8)
        #expect(total(.owner(.memoryCleanup)) == 2)
        let split = PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, start: start, now: now, calendar: calendar)
        #expect(split.totalTokens == 130)
        #expect(split.segments.map(\.owner) == [.main, .pickle, .task, .cron, .memoryCleanup])
        #expect(split.segments.map(\.tokens) == [30, 70, 20, 8, 2])
        #expect(split.segments.first?.share == 30.0 / 130.0)
    }

    @Test func ownerSplitHidesOwnersWithoutTokens() {
        let split = PickyHubUsageOwnerSplit(tokens: [.cron: 4, .main: 0, .task: 6])
        #expect(split.segments.map(\.owner) == [.task, .cron])
        #expect(split.segments.map(\.share) == [0.6, 0.4])
    }

    @Test func unknownOwnerDoesNotFailTheSnapshotAndCountsOnlyTowardTheTotal() throws {
        let json = """
        {
          "generatedAt": "2026-07-16T12:00:00.000Z",
          "records": [],
          "usageSamples": [
            { "day": "2026-07-15", "provider": "p", "model": "m", "project": "picky",
              "inputTokens": 10, "outputTokens": 0, "cacheTokens": 0, "owner": "task" },
            { "day": "2026-07-15", "provider": "p", "model": "m", "project": "picky",
              "inputTokens": 7, "outputTokens": 0, "cacheTokens": 0, "owner": "somethingNew" }
          ],
          "recentUsageSamples": [
            { "hourStart": "2026-07-16T11:00:00.000Z", "provider": "p", "model": "m", "project": "picky",
              "inputTokens": 5, "outputTokens": 0, "cacheTokens": 0, "owner": "somethingNew" }
          ],
          "pendingClassificationCount": 0
        }
        """
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHubStatisticsSnapshot.self, from: Data(json.utf8))
        let now = date("2026-07-16T12:00:00Z")

        #expect(snapshot.usageSamples.map(\.owner) == [.task, nil])
        let week = PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: .week, now: now, calendar: calendar)
        #expect(week.totalTokens == 17)
        #expect(PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, usagePeriod: .week, now: now, calendar: calendar).totalTokens == 10)
        let day = PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: .day, now: now, calendar: calendar)
        #expect(day.totalTokens == 5)
        #expect(PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, usagePeriod: .day, now: now, calendar: calendar).totalTokens == 0)
    }

    @Test func snapshotFromAnOlderDaemonHasNoRecentUsage() throws {
        let json = """
        { "generatedAt": "2026-07-16T12:00:00.000Z", "records": [], "usageSamples": [], "pendingClassificationCount": 0 }
        """
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHubStatisticsSnapshot.self, from: Data(json.utf8))
        #expect(snapshot.recentUsageSamples.isEmpty)
    }

    @Test func dayPeriodChartsTheLast24HoursFromHourlyUsage() {
        let now = date("2026-07-16T12:30:00Z")
        func hourly(_ hour: String, input: Int, owner: PickyHubUsageOwner?, read: Int? = nil, write: Int? = nil) -> PickyHubHourlyUsageSample {
            PickyHubHourlyUsageSample(
                hourStart: date(hour), provider: "p", model: "m", project: "picky",
                inputTokens: input, outputTokens: 0, cacheTokens: (read ?? 0) + (write ?? 0),
                cacheReadTokens: read, cacheWriteTokens: write, owner: owner
            )
        }
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            // Daily history is not read for the day window.
            usage(day: "2026-07-16", project: "picky", input: 9_999, output: 0, cache: 0)
        ], recentUsageSamples: [
            hourly("2026-07-15T13:00:00Z", input: 4, owner: .task),
            hourly("2026-07-16T12:00:00Z", input: 6, owner: .main, read: 30, write: 10),
            hourly("2026-07-16T12:00:00Z", input: 2, owner: .task),
            // One hour before the window and one hour in the future.
            hourly("2026-07-15T12:00:00Z", input: 1_000, owner: .main),
            hourly("2026-07-16T13:00:00Z", input: 1_000, owner: .main)
        ], pendingClassificationCount: 0)

        let summary = PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: .day, now: now, calendar: calendar)
        let hours = PickyHubStatisticsAggregator.continuousHours(summary.days, now: now)

        #expect(summary.totalTokens == 52)
        #expect(hours.count == 24)
        #expect(hours.first?.totalTokens == 4)
        #expect(hours.last?.totalTokens == 48)
        #expect(hours.dropFirst().dropLast().allSatisfy { $0.totalTokens == 0 })
        #expect(PickyHubStatisticsAggregator.hourDate(fromKey: hours.first?.day ?? "") == date("2026-07-15T13:00:00Z"))
        #expect(PickyHubStatisticsAggregator.hourDate(fromKey: hours.last?.day ?? "") == date("2026-07-16T12:00:00Z"))
        let split = PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, usagePeriod: .day, now: now, calendar: calendar)
        #expect(split == PickyHubUsageOwnerSplit(tokens: [.main: 46, .task: 6]))
        let taskOnly = PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: .day, scope: .owner(.task), now: now, calendar: calendar)
        #expect(taskOnly.totalTokens == 6)
        #expect(summary.cache == PickyHubCacheUsage(inputTokens: 6, readTokens: 30, writeTokens: 10))
        let hitHours = PickyHubStatisticsAggregator.continuousCacheHitHours(summary.cacheHitDays, now: now)
        #expect(hitHours.count == 24)
        #expect(hitHours.last?.hitRate == 30.0 / 46.0)
        #expect(hitHours.dropLast().allSatisfy { $0.hitRate == nil })
    }

    @Test func weekAndMonthPeriodsReadDailyHistoryForTheirOwnRange() {
        let now = date("2026-07-16T12:00:00Z")
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            usage(day: "2026-07-16", project: "picky", input: 1, output: 0, cache: 0),
            usage(day: "2026-07-10", project: "picky", input: 10, output: 0, cache: 0),
            usage(day: "2026-07-09", project: "picky", input: 100, output: 0, cache: 0),
            usage(day: "2026-06-17", project: "picky", input: 1_000, output: 0, cache: 0),
            usage(day: "2026-06-16", project: "picky", input: 10_000, output: 0, cache: 0)
        ], pendingClassificationCount: 0)
        func total(_ period: PickyHubUsagePeriod) -> Int {
            PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: period, now: now, calendar: calendar).totalTokens
        }

        #expect(total(.week) == 11)
        #expect(total(.month) == 1_111)
        #expect(PickyHubUsagePeriod.default == .month)
    }

    @Test func estimatedCostAddsUpPerWindowOwnerAndDayAndStaysAbsentWithoutPrices() {
        let now = date("2026-07-16T12:00:00Z")
        func priced(_ day: String, model: String = "Sonnet", owner: PickyHubUsageOwner, cost: Double?) -> PickyHubUsageSample {
            PickyHubUsageSample(
                day: day, provider: "Anthropic", model: model, project: "picky",
                inputTokens: 10, outputTokens: 0, cacheTokens: 0, owner: owner, costUsd: cost
            )
        }
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            priced("2026-07-16", owner: .pickle, cost: 9.37),
            priced("2026-07-16", owner: .main, cost: 0.51),
            priced("2026-07-14", owner: .pickle, cost: 1.00),
            // A model without a known price adds tokens and no cost.
            priced("2026-07-14", model: "Local", owner: .task, cost: nil),
            // Outside the week.
            priced("2026-07-01", owner: .pickle, cost: 100)
        ], pendingClassificationCount: 0)

        let week = PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: .week, now: now, calendar: calendar)
        #expect(abs((week.costUsd ?? 0) - 10.88) < 0.000_1)
        let days = PickyHubStatisticsAggregator.continuousDays(week.days, start: date("2026-07-10T00:00:00Z"), now: now, calendar: calendar)
        #expect(abs((days.last?.costUsd ?? 0) - 9.88) < 0.000_1)
        #expect(days.first { $0.day == "2026-07-15" }?.costUsd == nil)

        let split = PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, usagePeriod: .week, now: now, calendar: calendar)
        let costs = Dictionary(uniqueKeysWithValues: split.segments.map { ($0.owner, $0.costUsd) })
        #expect(abs(((costs[.pickle] ?? nil) ?? 0) - 10.37) < 0.000_1)
        #expect(costs[.main] == 0.51)
        #expect(costs[.task] == .some(nil))

        let unpriced = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            usage(day: "2026-07-16", project: "picky", input: 5, output: 0, cache: 0)
        ], pendingClassificationCount: 0)
        #expect(PickyHubStatisticsAggregator.usageSummary(in: unpriced, usagePeriod: .week, now: now, calendar: calendar).costUsd == nil)
    }

    @Test func costFormatterShowsCentsUnderAHundredDollarsAndWholeDollarsAbove() {
        #expect(PickyHubCostFormatter.string(0) == "$0.00")
        #expect(PickyHubCostFormatter.string(0.001) == "<$0.01")
        #expect(PickyHubCostFormatter.string(12.346) == "$12.35")
        #expect(PickyHubCostFormatter.string(1_601.4) == "$1,601")
    }

    @Test func cacheHitRateCountsOnlyUsageThatReportsCacheReadsAndWrites() {
        let now = date("2026-07-16T12:00:00Z")
        func sample(_ day: String, _ model: String, input: Int, read: Int?, write: Int?, cache: Int? = nil) -> PickyHubUsageSample {
            PickyHubUsageSample(
                day: day, provider: "p", model: model, project: "picky",
                inputTokens: input, outputTokens: 7,
                cacheTokens: cache ?? ((read ?? 0) + (write ?? 0)),
                cacheReadTokens: read, cacheWriteTokens: write
            )
        }
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            sample("2026-07-14", "claude", input: 10, read: 80, write: 10),
            sample("2026-07-15", "claude", input: 20, read: 60, write: 20),
            // Unsplit history: counted in totals, not in the hit rate.
            sample("2026-07-15", "claude", input: 500, read: nil, write: nil, cache: 400),
            // A model that never reports cache use has no rate and does not dilute the total.
            sample("2026-07-15", "local", input: 300, read: 0, write: 0)
        ], pendingClassificationCount: 0)

        let summary = PickyHubStatisticsAggregator.usageSummary(
            in: snapshot, filter: .init(period: .lastSevenDays, project: nil), now: now, calendar: calendar
        )

        #expect(summary.cacheTokens == 570)
        #expect(summary.cache == PickyHubCacheUsage(inputTokens: 30, readTokens: 140, writeTokens: 30))
        #expect(summary.cacheHitRate == 140.0 / 200.0)
        #expect(summary.excludesUnsplitCache)
        #expect(summary.cacheHitDays == [
            PickyHubCacheHitDay(day: "2026-07-14", hitRate: 0.8),
            PickyHubCacheHitDay(day: "2026-07-15", hitRate: 0.6)
        ])
        #expect(summary.models.first { $0.model == "local" }?.cache.hitRate == nil)
        #expect(summary.models.first { $0.model == "claude" }?.cache.hitRate == 140.0 / 200.0)
        #expect(PickyHubStatisticsPresentation.percent(summary.cacheHitRate) == "70%")
        #expect(PickyHubStatisticsPresentation.percent(nil) == "\u{2014}")
    }

    @Test func chartsTheLastSevenDaysEndingTodayEvenOnAMonday() {
        // 2026-07-13 is a Monday. A Monday-to-Sunday week would chart six empty future days.
        let now = date("2026-07-13T12:00:00Z")
        let days = [
            PickyHubUsageDay(day: "2026-07-08", totalTokens: 10),
            PickyHubUsageDay(day: "2026-07-13", totalTokens: 30)
        ]

        let result = PickyHubStatisticsAggregator.continuousDays(days, period: .lastSevenDays, now: now, calendar: calendar)

        #expect(result.map(\.day) == ["2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10", "2026-07-11", "2026-07-12", "2026-07-13"])
        #expect(result.map(\.totalTokens) == [0, 10, 0, 0, 0, 0, 30])
    }

    @Test func dateConversionRespectsTheRequestedTimeZoneAndRejectsInvalidDays() {
        var pacific = calendar
        pacific.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        let instant = date("2026-07-13T03:00:00Z")
        #expect(PickyHubStatisticsAggregator.dayString(instant, calendar: pacific) == "2026-07-12")
        #expect(PickyHubStatisticsAggregator.dayString(instant, calendar: calendar) == "2026-07-13")
        #expect(PickyHubStatisticsAggregator.date(fromDay: "2026-02-30", calendar: calendar) == nil)
        #expect(PickyHubStatisticsAggregator.date(fromDay: "2026-07-13", calendar: pacific) == date("2026-07-13T07:00:00Z"))
    }

    @Test func chartCombinesDuplicateDaysWithoutTrapping() {
        let result = PickyHubStatisticsAggregator.continuousDays([
            .init(day: "2026-07-13", totalTokens: 10),
            .init(day: "2026-07-13", totalTokens: 20)
        ], period: .lastSevenDays, now: date("2026-07-16T12:00:00Z"), calendar: calendar)
        #expect(result.first { $0.day == "2026-07-13" }?.totalTokens == 30)
        #expect(result.count == 7)
    }

    @Test func projectFilterIncludesMainAgentUsageWithoutPickleRecords() {
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: date("2026-07-16T12:00:00Z"), records: [], usageSamples: [
            usage(day: "2026-07-15", project: "Picky", input: 10, output: 5, cache: 0)
        ], pendingClassificationCount: 0)
        #expect(PickyHubStatisticsAggregator.projects(in: snapshot) == ["Picky"])
    }

    private func record(
        id: String,
        title: String = "Task",
        project: String,
        activity: Date,
        followUps: Int = 0,
        delegations: Int = 0,
        category: PickyHubWorkCategory = .fix
    ) -> PickyHubPickleRecord {
        PickyHubPickleRecord(
            id: id,
            title: title,
            project: project,
            cwd: nil,
            createdAt: activity,
            lastActivityAt: activity,
            followUpCount: followUps,
            delegationCount: delegations,
            reviewCount: 0,
            category: category
        )
    }

    private func usage(day: String, project: String, input: Int, output: Int, cache: Int) -> PickyHubUsageSample {
        PickyHubUsageSample(day: day, provider: "Anthropic", model: "Sonnet", project: project, inputTokens: input, outputTokens: output, cacheTokens: cache)
    }

    private func date(_ string: String) -> Date {
        ISO8601DateFormatter().date(from: string)!
    }
}
