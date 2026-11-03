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

    @Test func usageScopeSeparatesMainAgentFromPicklesUnderTheSameProject() {
        let now = date("2026-07-16T12:00:00Z")
        func sample(_ owner: PickyHubUsageOwner?, input: Int, day: String = "2026-07-15") -> PickyHubUsageSample {
            var sample = usage(day: day, project: "Picky", input: input, output: 0, cache: 0)
            sample.owner = owner
            return sample
        }
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [], usageSamples: [
            sample(.main, input: 30),
            sample(.pickle, input: 70),
            // An older daemon sent no owner: it counts toward the combined view only.
            sample(nil, input: 5),
            // Outside the window.
            sample(.main, input: 1_000, day: "2026-06-01")
        ], pendingClassificationCount: 0)
        let start = date("2026-07-10T00:00:00Z")
        func total(_ scope: PickyHubUsageScope) -> Int {
            PickyHubStatisticsAggregator.usageSummary(in: snapshot, start: start, scope: scope, now: now, calendar: calendar).totalTokens
        }

        #expect(total(.all) == 105)
        #expect(total(.main) == 30)
        #expect(total(.pickles) == 70)
        let split = PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, start: start, now: now, calendar: calendar)
        #expect(split == PickyHubUsageOwnerSplit(mainTokens: 30, pickleTokens: 70))
        #expect(split.mainShare == 0.3)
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
