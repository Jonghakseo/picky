//
//  PickyHubBadges.swift
//  Picky
//
//  Badges with bronze, silver, and gold medals. Pickle badges derive from the
//  daemon snapshot; Picky badges mostly from the local activity ledger. The
//  statistics store remembers every medal once earned, so a medal never
//  disappears when later history no longer proves it. Medals earned under the
//  earlier one-step badges carry over through `PickyHubBadgeMigration`.
//

import Foundation

enum PickyHubBadgeTier: Int, CaseIterable, Comparable, Hashable {
    case bronze = 1, silver, gold

    static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }

    var next: PickyHubBadgeTier? { PickyHubBadgeTier(rawValue: rawValue + 1) }
    var below: [PickyHubBadgeTier] { Self.allCases.filter { $0 < self } }
}

enum PickyHubBadgeSection: CaseIterable {
    case picky, pickle
}

enum PickyHubBadgeTrack: String, CaseIterable, Identifiable {
    // Picky
    case hello, voice, quickInput, dailyPicky, screenGuide, listen
    case tasks, manager, alarms, reviewer, remote, showScreen
    // Pickle
    case pickleJar, streak, activeDays, explorer, homeGround, renovator
    case nightOwl, earlyBird, lunchBreak, weekend, aroundTheClock, weekdayCollector
    case busyDay, noFollowUp, conversation, team, toolMaster, treasureHunter, tokens

    var id: String { rawValue }

    var section: PickyHubBadgeSection {
        switch self {
        case .hello, .voice, .quickInput, .dailyPicky, .screenGuide, .listen,
             .tasks, .manager, .alarms, .reviewer, .remote, .showScreen: .picky
        default: .pickle
        }
    }

    /// Bronze, silver, gold.
    var targets: [Int] {
        switch self {
        case .hello: [10, 100, 1000]
        case .voice, .quickInput, .listen, .showScreen: [10, 100, 500]
        case .dailyPicky: [3, 7, 30]
        case .screenGuide, .reviewer: [5, 30, 100]
        case .tasks, .manager, .remote: [5, 50, 200]
        case .alarms: [3, 20, 100]
        case .pickleJar: [1, 100, 500]
        case .streak: [7, 30, 100]
        case .activeDays: [30, 100, 365]
        case .explorer: [5, 20, 50]
        case .homeGround: [20, 50, 200]
        case .renovator: [20, 100, 300]
        case .nightOwl, .earlyBird, .lunchBreak, .weekend, .treasureHunter: [10, 50, 200]
        case .aroundTheClock: [8, 16, 24]
        case .weekdayCollector: [3, 5, 7]
        case .busyDay: [5, 10, 20]
        case .noFollowUp: [10, 25, 100]
        case .conversation: [5, 10, 30]
        case .team: [3, 5, 10]
        case .toolMaster: [50, 100, 300]
        case .tokens: [1_000_000, 10_000_000, 100_000_000]
        }
    }

    func target(_ tier: PickyHubBadgeTier) -> Int { targets[tier.rawValue - 1] }

    var systemImage: String {
        switch self {
        case .hello: "bubble.left.fill"
        case .voice: "waveform"
        case .quickInput: "keyboard"
        case .dailyPicky: "sun.max.fill"
        case .screenGuide: "cursorarrow.rays"
        case .listen: "speaker.wave.2.fill"
        case .tasks: "checklist"
        case .manager: "arrow.triangle.branch"
        case .alarms: "alarm.fill"
        case .reviewer: "text.bubble.fill"
        case .remote: "iphone"
        case .showScreen: "viewfinder"
        case .pickleJar: "takeoutbag.and.cup.and.straw.fill"
        case .streak: "flame.fill"
        case .activeDays: "calendar.badge.checkmark"
        case .explorer: "map.fill"
        case .homeGround: "house.fill"
        case .renovator: "hammer.fill"
        case .nightOwl: "moon.stars.fill"
        case .earlyBird: "sunrise.fill"
        case .lunchBreak: "fork.knife"
        case .weekend: "beach.umbrella.fill"
        case .aroundTheClock: "clock.fill"
        case .weekdayCollector: "calendar"
        case .busyDay: "square.stack.3d.up.fill"
        case .noFollowUp: "checkmark.seal.fill"
        case .conversation: "bubble.left.and.bubble.right.fill"
        case .team: "person.3.fill"
        case .toolMaster: "wrench.and.screwdriver.fill"
        case .treasureHunter: "shippingbox.fill"
        case .tokens: "bolt.fill"
        }
    }

    static func tracks(in section: PickyHubBadgeSection) -> [PickyHubBadgeTrack] {
        allCases.filter { $0.section == section }
    }
}

/// One medal of one badge, the unit the statistics store remembers.
struct PickyHubBadgeMedal: Hashable {
    let track: PickyHubBadgeTrack
    let tier: PickyHubBadgeTier

    var storageKey: String { "\(track.rawValue).\(tier.rawValue)" }

    init(_ track: PickyHubBadgeTrack, _ tier: PickyHubBadgeTier) {
        self.track = track
        self.tier = tier
    }

    init?(storageKey: String) {
        let parts = storageKey.split(separator: ".")
        guard parts.count == 2,
              let track = PickyHubBadgeTrack(rawValue: String(parts[0])),
              let raw = Int(parts[1]), let tier = PickyHubBadgeTier(rawValue: raw) else { return nil }
        self.init(track, tier)
    }
}

struct PickyHubBadge: Equatable, Identifiable {
    let track: PickyHubBadgeTrack
    /// When each earned medal was first reached. Lower medals are always present
    /// when a higher one is.
    let earned: [PickyHubBadgeTier: Date]
    /// Current value, capped at the gold target.
    let progress: Int

    var id: PickyHubBadgeTrack { track }
    var tier: PickyHubBadgeTier? { earned.keys.max() }
    var nextTier: PickyHubBadgeTier? { tier.map(\.next) ?? .bronze }
    var tierEarnedAt: Date? { tier.flatMap { earned[$0] } }
    var medalCount: Int { earned.count }

    /// Progress toward the next medal; 1 once gold.
    var fraction: Double {
        guard let nextTier else { return 1 }
        return min(1, Double(progress) / Double(track.target(nextTier)))
    }
}

struct PickyHubBadgeBoard: Equatable {
    /// How long a newly earned medal stays announced.
    static let recentWindow: TimeInterval = 7 * 24 * 60 * 60

    let badges: [PickyHubBadge]
    /// The most recent medal earned within `recentWindow`.
    let recentlyEarned: PickyHubBadge?
    /// The badge closest to its next medal.
    let nextGoal: PickyHubBadge?

    var medalCount: Int { badges.reduce(0) { $0 + $1.medalCount } }
    var possibleMedalCount: Int { badges.count * PickyHubBadgeTier.allCases.count }
    func badgeCount(at tier: PickyHubBadgeTier) -> Int { badges.filter { $0.tier == tier }.count }
    func badges(in section: PickyHubBadgeSection) -> [PickyHubBadge] { badges.filter { $0.track.section == section } }

    func isRecent(_ badge: PickyHubBadge, now: Date) -> Bool {
        guard let earnedAt = badge.tierEarnedAt else { return false }
        return now.timeIntervalSince(earnedAt) <= Self.recentWindow
    }
}

enum PickyHubBadgePolicy {
    /// `earned` holds medals recorded on earlier loads. A recorded medal stays
    /// earned even when the snapshot no longer proves it, for example after a
    /// follow-up lands on a Pickle that once finished without one.
    static func board(
        snapshot: PickyHubStatisticsSnapshot,
        activity: PickyHubActivitySnapshot = .empty,
        earned: [PickyHubBadgeMedal: Date] = [:],
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubBadgeBoard {
        let context = Context(snapshot: snapshot, activity: activity, now: now, calendar: calendar)
        let badges = PickyHubBadgeTrack.allCases.map { track in
            badge(track, measure: context.measure(track), earned: earned)
        }
        let recent = badges
            .filter { badge in
                guard let earnedAt = badge.tierEarnedAt else { return false }
                return earnedAt <= now && now.timeIntervalSince(earnedAt) <= PickyHubBadgeBoard.recentWindow
            }
            .max { lhs, rhs in lhs.tierEarnedAt! < rhs.tierEarnedAt! }
        let next = badges
            .filter { $0.nextTier != nil }
            .max { lhs, rhs in
                lhs.fraction != rhs.fraction
                    ? lhs.fraction < rhs.fraction
                    : order(lhs.track) > order(rhs.track)
            }
        return PickyHubBadgeBoard(badges: badges, recentlyEarned: recent, nextGoal: next)
    }

    private static func badge(
        _ track: PickyHubBadgeTrack,
        measure: Measure,
        earned recorded: [PickyHubBadgeMedal: Date]
    ) -> PickyHubBadge {
        var earned: [PickyHubBadgeTier: Date] = [:]
        for tier in PickyHubBadgeTier.allCases {
            let computed = measure.reached(track.target(tier))
            let remembered = recorded[PickyHubBadgeMedal(track, tier)]
            if let date = [computed, remembered].compactMap({ $0 }).min() { earned[tier] = date }
        }
        // A higher medal implies every lower one, no later than the higher date.
        for tier in PickyHubBadgeTier.allCases.reversed() {
            guard let date = earned[tier] else { continue }
            for lower in tier.below { earned[lower] = min(earned[lower] ?? date, date) }
        }
        // Counts never fall below a medal already earned. A streak shows the live
        // run instead, so a broken streak reads as starting over.
        let floor = measure.isLive ? 0 : (earned.keys.max().map(track.target) ?? 0)
        let gold = track.target(.gold)
        return PickyHubBadge(track: track, earned: earned, progress: min(gold, max(measure.value, floor)))
    }

    private static func order(_ track: PickyHubBadgeTrack) -> Int {
        PickyHubBadgeTrack.allCases.firstIndex(of: track) ?? .max
    }

    /// A current value and, for any target, when it was first reached.
    struct Measure {
        let value: Int
        var isLive = false
        let reached: (Int) -> Date?

        /// `events` must be chronological; a target is reached at its n-th event.
        static func events(_ events: [Date]) -> Measure {
            Measure(value: events.count) { target in target <= events.count ? events[target - 1] : nil }
        }
    }

    private struct Context {
        let snapshot: PickyHubStatisticsSnapshot
        let activity: PickyHubActivitySnapshot
        let now: Date
        let calendar: Calendar
        let records: [PickyHubPickleRecord]
        let activeDays: Set<Date>

        init(snapshot: PickyHubStatisticsSnapshot, activity: PickyHubActivitySnapshot, now: Date, calendar: Calendar) {
            self.snapshot = snapshot
            self.activity = activity
            self.now = now
            self.calendar = calendar
            records = snapshot.records.filter { $0.createdAt <= now }.sorted { $0.createdAt < $1.createdAt }
            activeDays = Set(records.map { calendar.startOfDay(for: $0.createdAt) })
        }

        func measure(_ track: PickyHubBadgeTrack) -> Measure {
            switch track {
            case .hello: ledger(.mainMessage)
            case .voice: ledger(.voiceRequest)
            case .quickInput: ledger(.quickInput)
            case .screenGuide: ledger(.screenGuide)
            case .listen: ledger(.spokenReply)
            case .tasks: ledger(.taskCompleted)
            case .alarms: ledger(.alarmRang)
            case .reviewer: ledger(.reviewComment)
            case .remote: ledger(.remoteRequest)
            case .showScreen: ledger(.screenContextRequest)
            case .dailyPicky:
                streak(activeDays: activity.activeDays(.mainMessage, calendar: calendar))
            case .manager:
                // Pickles the main agent sent work into. The record does not say
                // when, so the medal is dated at the Pickle's start.
                .events(records.filter { $0.delegationCount > 0 }.map(\.createdAt))
            case .pickleJar:
                .events(records.map(\.createdAt))
            case .activeDays:
                .events(activeDays.sorted())
            case .streak:
                streak(activeDays: activeDays)
            case .nightOwl:
                startsAt { PickyHubHourPattern.lateNightHours.contains(calendar.component(.hour, from: $0)) }
            case .earlyBird:
                startsAt { (5..<9).contains(calendar.component(.hour, from: $0)) }
            case .lunchBreak:
                startsAt { (12..<14).contains(calendar.component(.hour, from: $0)) }
            case .weekend:
                startsAt { calendar.isDateInWeekend($0) }
            case .aroundTheClock:
                distinct { calendar.component(.hour, from: $0.createdAt) }
            case .weekdayCollector:
                distinct { calendar.component(.weekday, from: $0.createdAt) }
            case .explorer:
                distinct { $0.project }
            case .homeGround:
                mostInOneGroup { $0.project }
            case .busyDay:
                mostInOneGroup { calendar.startOfDay(for: $0.createdAt) }
            case .conversation: singlePickle(needsCompletion: false) { $0.followUpCount }
            case .team: singlePickle(needsCompletion: false) { $0.subagentCount }
            case .toolMaster: singlePickle(needsCompletion: false) { $0.toolCallCount }
            case .renovator: singlePickle(needsCompletion: true) { $0.changedFileCount }
            case .noFollowUp:
                .events(finished { $0.followUpCount == 0 })
            case .treasureHunter:
                .events(finished { $0.artifactCount > 0 })
            case .tokens:
                tokens()
            }
        }

        private func ledger(_ kind: PickyHubActivityKind) -> Measure {
            Measure(value: activity.total(kind)) { activity.dayReaching($0, for: kind, calendar: calendar) }
        }

        /// Progress shows the live streak; a medal is dated at the first run that long.
        private func streak(activeDays: Set<Date>) -> Measure {
            let today = calendar.startOfDay(for: now)
            let current = PickyHubRhythmPolicy.streaks(activeDays: activeDays, today: today, calendar: calendar).current
            let sorted = activeDays.filter { $0 <= today }.sorted()
            return Measure(value: current, isLive: true) { length in
                var run = 0
                var previous: Date?
                for day in sorted {
                    if let previous, calendar.date(byAdding: .day, value: 1, to: previous) == day {
                        run += 1
                    } else {
                        run = 1
                    }
                    if run >= length { return day }
                    previous = day
                }
                return nil
            }
        }

        private func startsAt(_ matches: (Date) -> Bool) -> Measure {
            .events(records.map(\.createdAt).filter(matches))
        }

        private func distinct<Key: Hashable>(_ key: (PickyHubPickleRecord) -> Key) -> Measure {
            var seen = Set<Key>()
            return .events(records.compactMap { seen.insert(key($0)).inserted ? $0.createdAt : nil })
        }

        private func mostInOneGroup<Key: Hashable>(_ key: @escaping (PickyHubPickleRecord) -> Key) -> Measure {
            var counts: [Key: Int] = [:]
            for record in records { counts[key(record), default: 0] += 1 }
            let records = records
            return Measure(value: counts.values.max() ?? 0) { target in
                var running: [Key: Int] = [:]
                for record in records {
                    running[key(record), default: 0] += 1
                    if running[key(record)] == target { return record.createdAt }
                }
                return nil
            }
        }

        /// Result counters are only known at the record's last activity, not at
        /// creation. Do not backdate an achievement to its start.
        private func singlePickle(needsCompletion: Bool, _ value: @escaping (PickyHubPickleRecord) -> Int) -> Measure {
            let eligible = records
                .filter { $0.lastActivityAt <= now && (!needsCompletion || $0.isCompleted) }
                .sorted { $0.lastActivityAt < $1.lastActivityAt }
            return Measure(value: eligible.map(value).max() ?? 0) { target in
                eligible.first { value($0) >= target }?.lastActivityAt
            }
        }

        private func finished(_ matches: (PickyHubPickleRecord) -> Bool) -> [Date] {
            records.filter { $0.isCompleted && matches($0) }.map(\.lastActivityAt).filter { $0 <= now }.sorted()
        }

        private func tokens() -> Measure {
            let endDay = PickyHubStatisticsAggregator.dayString(now, calendar: calendar)
            var byDay: [String: Int] = [:]
            for sample in snapshot.usageSamples where sample.day <= endDay {
                byDay[sample.day, default: 0] += sample.inputTokens + sample.outputTokens + sample.cacheTokens
            }
            let days = byDay.keys.sorted()
            let calendar = calendar
            return Measure(value: byDay.values.reduce(0, +)) { target in
                var total = 0
                for day in days {
                    total += byDay[day] ?? 0
                    if total >= target { return PickyHubStatisticsAggregator.date(fromDay: day, calendar: calendar) }
                }
                return nil
            }
        }
    }
}

/// Medals for badges earned before badges had tiers. Each earlier badge maps
/// to the medal whose target it already proved.
enum PickyHubBadgeMigration {
    static let legacyDefaultsKey = "PickyHubEarnedBadges"

    static let legacyMedals: [String: PickyHubBadgeMedal] = [
        "firstPickle": .init(.pickleJar, .bronze),
        "hundredPickles": .init(.pickleJar, .silver),
        "pickleMaster": .init(.pickleJar, .gold),
        "weekStreak": .init(.streak, .bronze),
        "monthStreak": .init(.streak, .silver),
        "hundredDays": .init(.activeDays, .silver),
        "explorer": .init(.explorer, .bronze),
        "worldExplorer": .init(.explorer, .silver),
        "homeGround": .init(.homeGround, .silver),
        "renovator": .init(.renovator, .bronze),
        "majorRenovation": .init(.renovator, .silver),
        "nightOwl": .init(.nightOwl, .bronze),
        "earlyBird": .init(.earlyBird, .bronze),
        "lunchBreak": .init(.lunchBreak, .bronze),
        "weekend": .init(.weekend, .bronze),
        "aroundTheClock": .init(.aroundTheClock, .gold),
        "weekdayCollector": .init(.weekdayCollector, .gold),
        "busyDay": .init(.busyDay, .silver),
        "noFollowUp": .init(.noFollowUp, .silver),
        "conversation": .init(.conversation, .silver),
        "team": .init(.team, .silver),
        "toolMaster": .init(.toolMaster, .silver),
        "treasureHunter": .init(.treasureHunter, .bronze),
        "millionTokens": .init(.tokens, .bronze),
    ]

    /// Earlier badges as medals, lower medals of the same badge included at the
    /// same date. Keeps the earliest date when two earlier badges share a medal.
    static func medals(fromLegacy stored: [String: Double]) -> [PickyHubBadgeMedal: Date] {
        var result: [PickyHubBadgeMedal: Date] = [:]
        for (key, seconds) in stored {
            guard let medal = legacyMedals[key] else { continue }
            let date = Date(timeIntervalSince1970: seconds)
            for tier in medal.tier.below + [medal.tier] {
                let target = PickyHubBadgeMedal(medal.track, tier)
                result[target] = min(result[target] ?? date, date)
            }
        }
        return result
    }
}
