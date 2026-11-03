//
//  PickyHubStatisticsHighlightsTests.swift
//  PickyTests
//
//  Contracts for the rhythm, badge, and hall-of-fame tabs: what a user sees
//  as a streak, when a badge counts as earned, and who leads each record.
//

import Foundation
import Testing
@testable import Picky

struct PickyHubStatisticsHighlightsTests {
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        calendar.firstWeekday = 2
        return calendar
    }()

    // MARK: Rhythm

    @Test func streakSurvivesAnUnstartedTodayAndRemembersTheLongestRun() {
        let now = date("2026-07-16T09:00:00Z")
        let records = ["07-01", "07-02", "07-03", "07-04", "07-13", "07-14", "07-15"].map {
            record(id: $0, created: date("2026-\($0)T10:00:00Z"))
        }

        let activity = PickyHubRhythmPolicy.activityCalendar(records: records, weekCount: 3, now: now, calendar: calendar)

        // Nothing yet on the 16th, so the run through yesterday still counts.
        #expect(activity.currentStreak == 3)
        #expect(activity.longestStreak == 4)
        // A one-day gap resets the current streak.
        let broken = PickyHubRhythmPolicy.activityCalendar(records: records, weekCount: 1, now: date("2026-07-17T09:00:00Z"), calendar: calendar)
        #expect(broken.currentStreak == 0)
    }

    @Test func calendarStopsAtTodayWhileTotalsCoverTheWholeHistory() {
        // Thursday, 2026-07-16; weeks start on Monday.
        let now = date("2026-07-16T09:00:00Z")
        let records = [
            record(id: "old", created: date("2026-06-01T10:00:00Z")),
            record(id: "mon-a", created: date("2026-07-13T10:00:00Z")),
            record(id: "mon-b", created: date("2026-07-13T11:00:00Z")),
            record(id: "today", created: date("2026-07-16T08:00:00Z"))
        ]

        let activity = PickyHubRhythmPolicy.activityCalendar(records: records, weekCount: 2, now: now, calendar: calendar)

        #expect(activity.weeks.count == 2)
        let currentWeek = activity.weeks[1]
        #expect(currentWeek.map { $0?.count } == [2, 0, 0, 1, nil, nil, nil])
        // The June Pickle is outside the shown weeks but still counts toward the totals.
        #expect(activity.pickleCount == 4)
        #expect(activity.activeDayCount == 3)
        #expect(activity.level(for: currentWeek[0]!) == 4)
        #expect(activity.level(for: currentWeek[1]!) == 0)
    }

    @Test func hourPatternFindsTheBusiestThreeHoursAndLateNightAndWeekendShares() {
        let records = [
            record(id: "a", created: date("2026-07-13T14:10:00Z")),
            record(id: "b", created: date("2026-07-13T15:10:00Z")),
            record(id: "c", created: date("2026-07-14T16:10:00Z")),
            record(id: "d", created: date("2026-07-14T09:00:00Z")),
            record(id: "late", created: date("2026-07-15T01:30:00Z")),
            record(id: "saturday", created: date("2026-07-18T20:00:00Z"))
        ]

        let pattern = PickyHubRhythmPolicy.hourPattern(records: records, calendar: calendar)

        #expect(pattern.total == 6)
        #expect(pattern.peakStartHour == 14)
        #expect(pattern.share(pattern.peakCount) == 50)
        #expect(pattern.lateNightCount == 1)
        #expect(pattern.weekendCount == 1)
    }

    // MARK: Badges

    @Test func medalsRecordTheMomentEachTargetWasFirstReached() throws {
        let now = date("2026-07-20T12:00:00Z")
        let streakDays = (1...8).map { record(id: "day-\($0)", created: date(String(format: "2026-07-%02dT10:00:00Z", $0))) }
        let nightOwls = (0..<10).map { record(id: "night-\($0)", created: date("2026-06-10T02:\(String(format: "%02d", $0)):00Z"), followUps: 1) }
        let snapshot = PickyHubStatisticsSnapshot(
            generatedAt: now,
            records: streakDays + nightOwls,
            usageSamples: [
                usage(day: "2026-07-01", tokens: 600_000),
                usage(day: "2026-07-03", tokens: 500_000),
                usage(day: "2026-07-05", tokens: 900_000)
            ],
            pendingClassificationCount: 0
        )

        let board = PickyHubBadgePolicy.board(snapshot: snapshot, now: now, calendar: calendar)

        #expect(medal(board, .pickleJar, .bronze) == date("2026-06-10T02:00:00Z"))
        #expect(medal(board, .nightOwl, .bronze) == date("2026-06-10T02:09:00Z"))
        #expect(medal(board, .streak, .bronze) == date("2026-07-07T00:00:00Z"))
        #expect(medal(board, .tokens, .bronze) == date("2026-07-03T00:00:00Z"))
        #expect(badge(board, .tokens).progress == 2_000_000)
        // The streak ended on the 8th: no silver, and no live streak to show.
        #expect(medal(board, .streak, .silver) == nil)
        #expect(badge(board, .streak).progress == 0)
        // Ten night Pickles had follow-ups; the eight daily ones did not.
        #expect(badge(board, .noFollowUp).progress == 8)
        // The ten night Pickles all started on one day: silver at the tenth.
        #expect(medal(board, .busyDay, .bronze) == date("2026-06-10T02:04:00Z"))
        #expect(medal(board, .busyDay, .silver) == date("2026-06-10T02:09:00Z"))
        #expect(badge(board, .busyDay).tier == .silver)
        #expect(badge(board, .weekdayCollector).tier == .gold)
        #expect(medal(board, .weekdayCollector, .gold) == date("2026-07-07T10:00:00Z"))
        #expect(board.badges.filter { $0.tier != nil }.count == 6)
        #expect(board.medalCount == 9)
        #expect(board.possibleMedalCount == 93)
    }

    @Test func oneBadgeClimbsFromBronzeToGoldAndCountsEveryStart() {
        let start = date("2026-07-01T10:00:00Z")
        let now = date("2026-07-20T12:00:00Z")
        var records = (0..<500).map { record(id: "jar-\($0)", created: start.addingTimeInterval(Double($0) * 60), project: $0.isMultiple(of: 2) ? "a" : "b") }
        records[3].status = "failed"
        let future = record(id: "future", created: now.addingTimeInterval(60))

        let before = PickyHubBadgePolicy.board(snapshot: snapshot(Array(records.prefix(99)) + [future], now: now), now: now, calendar: calendar)
        #expect(badge(before, .pickleJar).tier == .bronze)
        #expect(badge(before, .pickleJar).nextTier == .silver)
        #expect(badge(before, .pickleJar).progress == 99)
        #expect(badge(before, .homeGround).progress == 50)
        #expect(badge(before, .homeGround).tier == .silver)

        let after = PickyHubBadgePolicy.board(snapshot: snapshot(records.reversed(), now: now), now: now, calendar: calendar)
        let jar = badge(after, .pickleJar)
        #expect(jar.earned[.bronze] == records[0].createdAt)
        #expect(jar.earned[.silver] == records[99].createdAt)
        // A failed Pickle still counts as a start.
        #expect(jar.earned[.gold] == records[499].createdAt)
        #expect(jar.nextTier == nil)
        #expect(jar.fraction == 1)
        #expect(medal(after, .homeGround, .gold) == records[398].createdAt)
    }

    @Test func announcesOnlyARecentMedalAndPointsToTheClosestNextMedal() {
        let records = (0..<4).map { record(id: "p\($0)", created: date("2026-07-1\($0)T10:00:00Z"), project: "project-\($0)") }
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: .distantPast, records: records, usageSamples: [], pendingClassificationCount: 0)

        let fresh = PickyHubBadgePolicy.board(snapshot: snapshot, now: date("2026-07-14T12:00:00Z"), calendar: calendar)
        // The third weekday on 07-12 is the latest medal within seven days.
        #expect(fresh.recentlyEarned?.track == .weekdayCollector)
        #expect(fresh.recentlyEarned?.tier == .bronze)
        // Four of five projects ties four of five weekdays; the earlier badge wins.
        #expect(fresh.nextGoal?.track == .explorer)
        #expect(fresh.nextGoal?.nextTier == .bronze)

        let stale = PickyHubBadgePolicy.board(snapshot: snapshot, now: date("2026-08-30T12:00:00Z"), calendar: calendar)
        #expect(stale.recentlyEarned == nil)
    }

    @Test func recordedMedalsStayEarnedAndFillTheMedalsBelowThem() {
        let now = date("2026-07-20T12:00:00Z")
        var running = record(id: "running", created: date("2026-07-19T10:00:00Z"))
        running.status = "running"
        var failed = record(id: "failed", created: date("2026-07-19T11:00:00Z"))
        failed.status = "failed"
        var done = record(id: "done", created: date("2026-07-19T12:00:00Z"))
        done.status = "completed"
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [running, failed, done], usageSamples: [], pendingClassificationCount: 0)
        let recorded = date("2026-05-01T09:00:00Z")

        let board = PickyHubBadgePolicy.board(
            snapshot: snapshot,
            earned: [PickyHubBadgeMedal(.explorer, .silver): recorded],
            now: now,
            calendar: calendar
        )

        #expect(badge(board, .noFollowUp).progress == 1)
        // One project today, but silver was earned before: bronze comes with it, at the same date.
        #expect(badge(board, .explorer).tier == .silver)
        #expect(medal(board, .explorer, .bronze) == recorded)
        #expect(medal(board, .explorer, .silver) == recorded)
        #expect(badge(board, .explorer).progress == 20)
        #expect(badge(board, .explorer).nextTier == .gold)
    }

    @Test func earlierOneStepBadgesCarryOverAsTheMedalTheyProved() {
        let first = date("2026-03-01T09:00:00Z")
        let later = date("2026-04-01T09:00:00Z")
        let medals = PickyHubBadgeMigration.medals(fromLegacy: [
            "firstPickle": later.timeIntervalSince1970,
            "hundredPickles": first.timeIntervalSince1970,
            "monthStreak": later.timeIntervalSince1970,
            "aroundTheClock": later.timeIntervalSince1970,
            "unknownBadge": first.timeIntervalSince1970
        ])

        // hundredPickles proves silver and bronze at its date, earlier than firstPickle's.
        #expect(medals[PickyHubBadgeMedal(.pickleJar, .bronze)] == first)
        #expect(medals[PickyHubBadgeMedal(.pickleJar, .silver)] == first)
        #expect(medals[PickyHubBadgeMedal(.pickleJar, .gold)] == nil)
        #expect(medals[PickyHubBadgeMedal(.streak, .silver)] == later)
        #expect(medals[PickyHubBadgeMedal(.aroundTheClock, .gold)] == later)
        #expect(medals.count == 7)
        // Every earlier badge maps to a medal whose target it met.
        for (name, medal) in PickyHubBadgeMigration.legacyMedals {
            #expect(PickyHubBadgeTrack.allCases.contains(medal.track), "\(name)")
        }
    }

    @Test func pickyBadgesReadTheActivityLedgerAndTheMainAgentsPickles() {
        let now = date("2026-07-20T12:00:00Z")
        var activity = PickyHubActivitySnapshot()
        activity.days[.mainMessage] = ["2026-07-17": 4, "2026-07-18": 5, "2026-07-19": 1, "2026-07-20": 2]
        activity.days[.remoteRequest] = ["2026-07-15": 5]
        var delegated = (0..<5).map { record(id: "delegated-\($0)", created: date("2026-07-0\($0 + 1)T10:00:00Z")) }
        for index in delegated.indices { delegated[index] = withDelegation(delegated[index]) }
        let own = record(id: "own", created: date("2026-07-10T10:00:00Z"))

        let board = PickyHubBadgePolicy.board(snapshot: snapshot(delegated + [own], now: now), activity: activity, now: now, calendar: calendar)

        #expect(badge(board, .hello).progress == 12)
        // The tenth message was sent on the 19th.
        #expect(medal(board, .hello, .bronze) == date("2026-07-19T00:00:00Z"))
        #expect(badge(board, .remote).tier == .bronze)
        // Four days in a row through today.
        #expect(badge(board, .dailyPicky).progress == 4)
        #expect(medal(board, .dailyPicky, .bronze) == date("2026-07-19T00:00:00Z"))
        #expect(medal(board, .manager, .bronze) == delegated[4].createdAt)
        #expect(badge(board, .manager).progress == 5)
        #expect(badge(board, .voice).tier == nil)
        #expect(board.badges(in: .picky).count == 12)
        #expect(board.badges(in: .pickle).count == 19)
    }

    @Test func timeBadgesUseLocalHoursAndExcludeFutureStarts() {
        var local = calendar
        local.timeZone = TimeZone(secondsFromGMT: 9 * 60 * 60)!
        let now = date("2026-07-18T05:00:00Z") // Saturday, 14:00 in the local calendar.
        let starts = ["2026-07-17T19:59:00Z", // 04:59, neither morning nor lunch.
                      "2026-07-17T20:00:00Z", // 05:00
                      "2026-07-17T23:59:00Z", // 08:59
                      "2026-07-18T00:00:00Z", // 09:00, outside the morning range.
                      "2026-07-18T02:59:00Z", // 11:59
                      "2026-07-18T03:00:00Z", // 12:00
                      "2026-07-18T04:59:00Z", // 13:59
                      "2026-07-18T05:00:00Z", // 14:00, outside the lunch range.
                      "2026-07-19T03:00:00Z"] // Tomorrow, ignored even though it is a weekend.
        let records = starts.enumerated().map { record(id: "time-\($0.offset)", created: date($0.element)) }
        let board = PickyHubBadgePolicy.board(snapshot: snapshot(records, now: now), now: now, calendar: local)
        #expect(badge(board, .earlyBird).progress == 2)
        #expect(badge(board, .lunchBreak).progress == 2)
        #expect(badge(board, .weekend).progress == 8)
        #expect(badge(board, .earlyBird).tier == nil)
    }

    @Test func timeBadgesEarnBronzeOnTheTenthMatchingStart() {
        let now = date("2026-07-20T12:00:00Z")
        let mornings = (0..<10).map { record(id: "morning-\($0)", created: date("2026-07-18T05:\(String(format: "%02d", $0)):00Z")) }
        let lunches = (0..<10).map { record(id: "lunch-\($0)", created: date("2026-07-18T12:\(String(format: "%02d", $0)):00Z")) }
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(Array(mornings.prefix(9)), now: now), now: now, calendar: calendar)
        #expect(badge(before, .earlyBird).progress == 9)
        #expect(badge(before, .weekend).tier == nil)
        let after = PickyHubBadgePolicy.board(snapshot: snapshot((mornings + lunches).reversed(), now: now), now: now, calendar: calendar)
        #expect(medal(after, .earlyBird, .bronze) == mornings.last?.createdAt)
        #expect(medal(after, .lunchBreak, .bronze) == lunches.last?.createdAt)
        #expect(medal(after, .weekend, .bronze) == mornings.last?.createdAt)
    }

    @Test func collectorsCountDistinctHoursAndWeekdaysNotRepeatedPickles() {
        let now = date("2026-07-20T12:00:00Z")
        let hours = (0..<24).map { record(id: "hour-\($0)", created: date("2026-07-13T\(String(format: "%02d", $0)):00:00Z")) }
        let repeated = (0..<30).map { record(id: "repeat-\($0)", created: date("2026-07-13T10:30:00Z")) }
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(Array(hours.prefix(23)) + repeated, now: now), now: now, calendar: calendar)
        #expect(badge(before, .aroundTheClock).progress == 23)
        #expect(badge(before, .aroundTheClock).tier == .silver)
        #expect(badge(before, .weekdayCollector).progress == 1)
        let days = (14...19).map { record(id: "weekday-\($0)", created: date("2026-07-\($0)T10:00:00Z")) }
        let after = PickyHubBadgePolicy.board(snapshot: snapshot((hours + repeated + days).reversed(), now: now), now: now, calendar: calendar)
        #expect(medal(after, .aroundTheClock, .gold) == hours.last?.createdAt)
        #expect(medal(after, .weekdayCollector, .gold) == days.last?.createdAt)
    }

    @Test func singlePickleBadgesDoNotSumAcrossPicklesOrBackdateResults() {
        let start = date("2026-07-01T10:00:00Z")
        let finished = date("2026-07-02T11:00:00Z")
        let now = date("2026-07-20T12:00:00Z")
        func result(_ id: String, followUps: Int, subagents: Int, tools: Int, files: Int, at: Date) -> PickyHubPickleRecord {
            var record = PickyHubPickleRecord(
                id: id, title: id, project: "picky", cwd: nil, createdAt: start, lastActivityAt: at,
                followUpCount: followUps, delegationCount: 0, reviewCount: 0, category: .fix
            )
            record.status = "completed"
            record.subagentCount = subagents
            record.toolCallCount = tools
            record.changedFileCount = files
            return record
        }
        // Each one-Pickle badge: its medal, and one less than its target in two Pickles.
        let cases: [(PickyHubBadgeTrack, PickyHubBadgeTier)] = [(.conversation, .silver), (.team, .silver), (.toolMaster, .silver), (.renovator, .bronze)]
        let partials = (0..<2).map { result("partial-\($0)", followUps: 9, subagents: 4, tools: 99, files: 19, at: start) }
        let future = result("future", followUps: 99, subagents: 99, tools: 999, files: 999, at: now.addingTimeInterval(60))
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(partials + [future], now: now), now: now, calendar: calendar)
        for ((track, tier), progress) in zip(cases, [9, 4, 99, 19]) {
            #expect(badge(before, track).progress == progress)
            #expect(medal(before, track, tier) == nil)
        }
        let winner = result("winner", followUps: 10, subagents: 5, tools: 100, files: 20, at: finished)
        let after = PickyHubBadgePolicy.board(snapshot: snapshot([future, winner] + partials, now: now), now: now, calendar: calendar)
        for (track, tier) in cases {
            #expect(medal(after, track, tier) == finished)
            #expect(badge(after, track).progress == track.target(tier))
        }
    }

    @Test func resultBadgesRequireCompletedPicklesAndCountArtifactPicklesNotArtifacts() {
        let now = date("2026-07-20T12:00:00Z")
        let records = (0..<10).map { index -> PickyHubPickleRecord in
            var record = record(id: "treasure-\(index)", created: date("2026-07-01T10:00:00Z").addingTimeInterval(Double(index) * 60))
            record.status = "completed"
            record.artifactCount = 100
            return record
        }
        var running = record(id: "running-result", created: date("2026-07-01T11:00:00Z"))
        running.status = "running"
        running.artifactCount = 100
        running.changedFileCount = 20
        var failed = running
        failed.status = "failed"
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(Array(records.prefix(9)) + [running, failed], now: now), now: now, calendar: calendar)
        #expect(badge(before, .treasureHunter).progress == 9)
        #expect(badge(before, .treasureHunter).tier == nil)
        #expect(badge(before, .renovator).progress == 0)
        let after = PickyHubBadgePolicy.board(snapshot: snapshot(records, now: now), now: now, calendar: calendar)
        #expect(medal(after, .treasureHunter, .bronze) == records.last?.lastActivityAt)
        #expect(badge(after, .treasureHunter).progress == 10)
    }

    @Test func activeDaysCountsDistinctDaysWithoutRequiringAStreak() {
        let start = date("2026-01-01T10:00:00Z")
        let now = date("2026-07-20T12:00:00Z")
        let days = (0..<100).map { record(id: "hundred-day-\($0)", created: calendar.date(byAdding: .day, value: $0 * 2, to: start)!) }
        let sameDay = (0..<100).map { record(id: "same-day-\($0)", created: start.addingTimeInterval(Double($0))) }
        let future = record(id: "future-day", created: date("2026-07-21T10:00:00Z"))
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(Array(days.prefix(99)) + sameDay + [future], now: now), now: now, calendar: calendar)
        #expect(badge(before, .activeDays).progress == 99)
        #expect(badge(before, .activeDays).tier == .bronze)
        let after = PickyHubBadgePolicy.board(snapshot: snapshot((days + sameDay).reversed(), now: now), now: now, calendar: calendar)
        #expect(medal(after, .activeDays, .silver) == calendar.startOfDay(for: days[99].createdAt))
        #expect(badge(after, .activeDays).progress == 100)
        #expect(badge(after, .streak).tier == nil)
    }

    @Test func explorerNeedsDistinctProjects() {
        let start = date("2026-07-01T10:00:00Z")
        let now = date("2026-07-20T12:00:00Z")
        let projects = (0..<20).map { record(id: "explore-\($0)", created: start.addingTimeInterval(Double($0) * 60), project: "project-\($0)") }
        let repeats = (0..<30).map { record(id: "repeat-project-\($0)", created: start, project: "project-0") }
        let future = record(id: "future-project", created: now.addingTimeInterval(60), project: "future")
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(Array(projects.prefix(19)) + repeats + [future], now: now), now: now, calendar: calendar)
        #expect(badge(before, .explorer).progress == 19)
        #expect(badge(before, .explorer).tier == .bronze)
        let after = PickyHubBadgePolicy.board(snapshot: snapshot((projects + repeats).reversed(), now: now), now: now, calendar: calendar)
        #expect(medal(after, .explorer, .silver) == projects[19].createdAt)
        #expect(badge(after, .explorer).progress == 20)
    }

    @Test func renovatorRequiresOneCompletedPickleWithEnoughChangedFiles() {
        let start = date("2026-07-01T10:00:00Z")
        let finished = date("2026-07-02T11:00:00Z")
        let now = date("2026-07-20T12:00:00Z")
        func result(_ id: String, files: Int, status: String, at: Date) -> PickyHubPickleRecord {
            PickyHubPickleRecord(
                id: id, title: id, project: "picky", cwd: nil, createdAt: start, lastActivityAt: at,
                followUpCount: 0, delegationCount: 0, reviewCount: 0, category: .fix,
                status: status, changedFileCount: files
            )
        }
        let partials = [result("partial-a", files: 99, status: "completed", at: start),
                        result("partial-b", files: 99, status: "completed", at: finished)]
        let excluded = [result("running", files: 1000, status: "running", at: start),
                        result("failed", files: 1000, status: "failed", at: start),
                        result("future", files: 1000, status: "completed", at: now.addingTimeInterval(60))]
        let before = PickyHubBadgePolicy.board(snapshot: snapshot(partials + excluded, now: now), now: now, calendar: calendar)
        #expect(badge(before, .renovator).progress == 99)
        #expect(medal(before, .renovator, .silver) == nil)
        let winner = result("winner", files: 100, status: "completed", at: finished)
        let after = PickyHubBadgePolicy.board(snapshot: snapshot([winner] + partials + excluded, now: now), now: now, calendar: calendar)
        #expect(medal(after, .renovator, .silver) == finished)
        #expect(badge(after, .renovator).progress == 100)
    }

    /// A renamed main agent appears under its own name, never "Picky", and each rule still shows its target.
    @MainActor @Test func everyBadgeHasANameAndARuleForEachMedal() throws {
        for language in [PickyLanguage.korean, .english] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(language) {
                for track in PickyHubBadgeTrack.allCases {
                    let name = PickyHubBadgePresentation.name(track, mainAgentName: "자비스")
                    #expect(!name.hasPrefix("hub.stats.") && !name.contains("Picky") && !name.contains("%"), "\(track)")
                    for tier in PickyHubBadgeTier.allCases {
                        let rule = PickyHubBadgePresentation.rule(track, tier: tier, mainAgentName: "자비스")
                        #expect(!rule.hasPrefix("hub.stats."), "\(track)")
                        #expect(!rule.contains("%") && !rule.contains("Picky"), "\(track)")
                        if track != .tokens { #expect(rule.filter(\.isNumber).contains("\(track.target(tier))"), "\(track)") }
                    }
                }
                #expect(PickyHubBadgePresentation.rule(.hello, tier: .bronze, mainAgentName: "자비스").contains("자비스"))
            }
        }
        #expect(PickyHubBadgeTrack.allCases.allSatisfy { $0.targets.count == 3 && $0.targets == $0.targets.sorted() && Set($0.targets).count == 3 })
    }

    @Test func hourPatternPeriodMatchesStartTimeNotLastActivity() {
        let now = date("2026-07-16T12:00:00Z")
        var revived = record(id: "revived", created: date("2026-04-01T02:00:00Z"))
        revived = PickyHubPickleRecord(
            id: revived.id, title: revived.title, project: "picky", cwd: nil,
            createdAt: revived.createdAt, lastActivityAt: date("2026-07-15T10:00:00Z"),
            followUpCount: 0, delegationCount: 0, reviewCount: 0, category: .fix
        )
        let fresh = record(id: "fresh", created: date("2026-07-14T09:00:00Z"))
        let snapshot = PickyHubStatisticsSnapshot(generatedAt: now, records: [revived, fresh], usageSamples: [], pendingClassificationCount: 0)
        let filter = PickyHubStatisticsFilter(period: .lastSevenDays)

        #expect(PickyHubStatisticsAggregator.records(in: snapshot, filter: filter, now: now, calendar: calendar).count == 2)
        #expect(PickyHubStatisticsAggregator.startedRecords(in: snapshot, filter: filter, now: now, calendar: calendar).map(\.id) == ["fresh"])
    }

    // MARK: Hall of fame

    @Test func hallOfFameTotalsThisMonthByStartAndOmitsEmptyRecords() throws {
        let now = date("2026-07-16T12:00:00Z")
        var june = record(id: "june", created: date("2026-06-20T10:00:00Z"))
        june.changedFileCount = 10
        june.toolCallCount = 40
        june.activeDurationMs = 3_600_000
        var julyA = record(id: "july-a", created: date("2026-07-02T10:00:00Z"))
        julyA.changedFileCount = 3
        julyA.artifactCount = 2
        julyA.activeDurationMs = 3_600_000
        var julyB = record(id: "july-b", created: date("2026-07-10T10:00:00Z"), followUps: 4)
        julyB.subagentCount = 5

        let fame = PickyHubHallOfFamePolicy.hallOfFame(records: [june, julyA, julyB], now: now, calendar: calendar)

        #expect(fame.allTime == PickyHubResultTotals(changedFiles: 13, artifacts: 2, toolCalls: 40, subagents: 5))
        #expect(fame.thisMonth == PickyHubResultTotals(changedFiles: 3, artifacts: 2, toolCalls: 0, subagents: 5))
        // Tied durations go to the more recent Pickle; no one used tokens, so that record is absent.
        #expect(fame.awards.map(\.kind) == [.longestWork, .mostChangedFiles, .mostSubagents, .mostFollowUps])
        #expect(fame.awards.map(\.record.id) == ["july-a", "june", "july-b", "july-b"])

        // A record stamped in the future counts neither toward totals nor awards.
        var future = record(id: "future", created: date("2026-08-01T10:00:00Z"))
        future.activeDurationMs = 99_000_000
        let withFuture = PickyHubHallOfFamePolicy.hallOfFame(records: [june, julyA, julyB, future], now: now, calendar: calendar)
        #expect(withFuture.awards.first { $0.kind == .longestWork }?.record.id == "july-a")
    }

    @Test func recordsFromOlderDaemonsDecodeWithoutResultFields() throws {
        let json = """
        {"id":"p","title":"T","project":"picky","createdAt":"2026-07-01T00:00:00Z","lastActivityAt":"2026-07-01T00:00:00Z",
         "followUpCount":1,"delegationCount":0,"reviewCount":0,"category":"fix"}
        """
        let record = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHubPickleRecord.self, from: Data(json.utf8))
        #expect(record.followUpCount == 1)
        #expect(record.changedFileCount == 0 && record.activeDurationMs == 0 && record.totalTokens == 0)
    }

    // MARK: Fixtures

    private func record(id: String, created: Date, project: String = "picky", followUps: Int = 0) -> PickyHubPickleRecord {
        PickyHubPickleRecord(
            id: id, title: id, project: project, cwd: nil,
            createdAt: created, lastActivityAt: created,
            followUpCount: followUps, delegationCount: 0, reviewCount: 0, category: .fix
        )
    }

    private func badge(_ board: PickyHubBadgeBoard, _ track: PickyHubBadgeTrack) -> PickyHubBadge {
        board.badges.first { $0.track == track }!
    }

    private func medal(_ board: PickyHubBadgeBoard, _ track: PickyHubBadgeTrack, _ tier: PickyHubBadgeTier) -> Date? {
        badge(board, track).earned[tier]
    }

    private func withDelegation(_ record: PickyHubPickleRecord) -> PickyHubPickleRecord {
        PickyHubPickleRecord(
            id: record.id, title: record.title, project: record.project, cwd: nil,
            createdAt: record.createdAt, lastActivityAt: record.lastActivityAt,
            followUpCount: 0, delegationCount: 1, reviewCount: 0, category: .fix
        )
    }

    private func snapshot(_ records: [PickyHubPickleRecord], now: Date) -> PickyHubStatisticsSnapshot {
        PickyHubStatisticsSnapshot(generatedAt: now, records: records, usageSamples: [], pendingClassificationCount: 0)
    }

    private func usage(day: String, tokens: Int) -> PickyHubUsageSample {
        PickyHubUsageSample(day: day, provider: "anthropic", model: "m", project: "picky", inputTokens: tokens, outputTokens: 0, cacheTokens: 0)
    }

    private func date(_ string: String) -> Date {
        ISO8601DateFormatter().date(from: string)!
    }
}
