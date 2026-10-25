//
//  PickyHubStatisticsHighlights.swift
//  Picky
//
//  Pure policies behind the Statistics tabs that go beyond plain totals:
//  activity rhythm (streaks, daily calendar, hour pattern) and the Pickle
//  hall of fame. Everything derives from the daemon snapshot, whose
//  statistics history keeps Pickles that were purged or deleted. Badges live
//  in PickyHubBadges.swift.
//

import Foundation

// MARK: - Rhythm

struct PickyHubActivityDay: Equatable, Identifiable {
    let date: Date
    let count: Int

    var id: Date { date }
}

/// Daily Pickle starts laid out as calendar weeks, plus streaks. Streaks and
/// the calendar ignore the page filter: they describe the whole habit.
struct PickyHubActivityCalendar: Equatable {
    /// Oldest first. Each week holds seven slots starting at the calendar's
    /// first weekday; slots after today are `nil`.
    let weeks: [[PickyHubActivityDay?]]
    let currentStreak: Int
    let longestStreak: Int
    /// All Pickles and active days ever recorded.
    let pickleCount: Int
    let activeDayCount: Int
    /// Busiest day among the shown weeks; scales the colour levels.
    let maximumDailyCount: Int

    /// 0 for no activity, then 1...4 relative to the busiest day shown.
    func level(for day: PickyHubActivityDay) -> Int {
        guard day.count > 0, maximumDailyCount > 0 else { return 0 }
        return min(4, max(1, Int((Double(day.count) / Double(maximumDailyCount) * 4).rounded(.up))))
    }
}

/// Hour-of-day pattern for the filtered records.
struct PickyHubHourPattern: Equatable {
    static let peakWindowLength = 3
    /// Hours treated as late night (00:00 to 04:59).
    static let lateNightHours = 0..<5

    let hourCounts: [Int]
    let total: Int
    /// First hour of the busiest three-hour window, `nil` without records.
    let peakStartHour: Int?
    let peakCount: Int
    let lateNightCount: Int
    let weekendCount: Int

    func share(_ count: Int) -> Int {
        total == 0 ? 0 : Int((Double(count) / Double(total) * 100).rounded())
    }
}

enum PickyHubRhythmPolicy {
    /// Pickles started per local day. Computed once per snapshot; the calendar
    /// card re-lays out weeks from it as the window width changes.
    static func dailyCounts(
        records: [PickyHubPickleRecord],
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> [Date: Int] {
        var counts: [Date: Int] = [:]
        for record in records where record.createdAt <= now {
            counts[calendar.startOfDay(for: record.createdAt), default: 0] += 1
        }
        return counts
    }

    static func activityCalendar(
        records: [PickyHubPickleRecord],
        weekCount: Int,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubActivityCalendar {
        activityCalendar(dailyCounts: dailyCounts(records: records, now: now, calendar: calendar), weekCount: weekCount, now: now, calendar: calendar)
    }

    static func activityCalendar(
        dailyCounts countsByDay: [Date: Int],
        weekCount: Int,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubActivityCalendar {
        let today = calendar.startOfDay(for: now)
        let weekCount = max(1, weekCount)
        let currentWeekStart = calendar.dateInterval(of: .weekOfYear, for: today)?.start ?? today
        let firstWeekStart = calendar.date(byAdding: .weekOfYear, value: -(weekCount - 1), to: currentWeekStart) ?? currentWeekStart
        var weeks: [[PickyHubActivityDay?]] = []
        var maximum = 0
        for week in 0..<weekCount {
            guard let weekStart = calendar.date(byAdding: .weekOfYear, value: week, to: firstWeekStart) else { continue }
            weeks.append((0..<7).map { offset in
                guard let date = calendar.date(byAdding: .day, value: offset, to: weekStart), date <= today else { return nil }
                let count = countsByDay[date] ?? 0
                maximum = max(maximum, count)
                return PickyHubActivityDay(date: date, count: count)
            })
        }

        let streaks = streaks(activeDays: Set(countsByDay.keys), today: today, calendar: calendar)
        return PickyHubActivityCalendar(
            weeks: weeks,
            currentStreak: streaks.current,
            longestStreak: streaks.longest,
            // Totals cover the whole history, not only the weeks that fit on screen.
            pickleCount: countsByDay.values.reduce(0, +),
            activeDayCount: countsByDay.count,
            maximumDailyCount: maximum
        )
    }

    /// A streak still counts when today has no Pickle yet but yesterday did.
    static func streaks(activeDays: Set<Date>, today: Date, calendar: Calendar) -> (current: Int, longest: Int) {
        var longest = 0
        var run = 0
        var previous: Date?
        for day in activeDays.sorted() {
            if let previous, calendar.date(byAdding: .day, value: 1, to: previous) == day {
                run += 1
            } else {
                run = 1
            }
            longest = max(longest, run)
            previous = day
        }

        var current = 0
        var cursor = activeDays.contains(today) ? today : calendar.date(byAdding: .day, value: -1, to: today)
        while let day = cursor, activeDays.contains(day) {
            current += 1
            cursor = calendar.date(byAdding: .day, value: -1, to: day)
        }
        return (current, longest)
    }

    static func hourPattern(records: [PickyHubPickleRecord], calendar: Calendar = .current) -> PickyHubHourPattern {
        var hours = Array(repeating: 0, count: 24)
        var weekend = 0
        for record in records {
            let hour = calendar.component(.hour, from: record.createdAt)
            hours[hour] += 1
            if calendar.isDateInWeekend(record.createdAt) { weekend += 1 }
        }
        let total = hours.reduce(0, +)
        var peakStart: Int?
        var peakCount = 0
        if total > 0 {
            for start in 0...(24 - PickyHubHourPattern.peakWindowLength) {
                let count = hours[start..<(start + PickyHubHourPattern.peakWindowLength)].reduce(0, +)
                if count > peakCount {
                    peakCount = count
                    peakStart = start
                }
            }
        }
        return PickyHubHourPattern(
            hourCounts: hours,
            total: total,
            peakStartHour: peakStart,
            peakCount: peakCount,
            lateNightCount: PickyHubHourPattern.lateNightHours.reduce(0) { $0 + hours[$1] },
            weekendCount: weekend
        )
    }
}

// MARK: - Hall of fame

struct PickyHubResultTotals: Equatable {
    var changedFiles = 0
    var artifacts = 0
    var toolCalls = 0
    var subagents = 0

    var isEmpty: Bool { changedFiles + artifacts + toolCalls + subagents == 0 }

    mutating func add(_ record: PickyHubPickleRecord) {
        changedFiles += record.changedFileCount
        artifacts += record.artifactCount
        toolCalls += record.toolCallCount
        subagents += record.subagentCount
    }
}

enum PickyHubAwardKind: String, CaseIterable, Identifiable {
    case longestWork
    case mostChangedFiles
    case mostSubagents
    case mostFollowUps
    case mostTokens

    var id: String { rawValue }

    var systemImage: String {
        switch self {
        case .longestWork: "timer"
        case .mostChangedFiles: "doc.on.doc"
        case .mostSubagents: "person.3"
        case .mostFollowUps: "bubble.left.and.bubble.right"
        case .mostTokens: "bolt"
        }
    }

    func value(of record: PickyHubPickleRecord) -> Int {
        switch self {
        case .longestWork: record.activeDurationMs
        case .mostChangedFiles: record.changedFileCount
        case .mostSubagents: record.subagentCount
        case .mostFollowUps: record.followUpCount
        case .mostTokens: record.totalTokens
        }
    }
}

struct PickyHubAward: Equatable, Identifiable {
    let kind: PickyHubAwardKind
    let record: PickyHubPickleRecord
    let value: Int

    var id: PickyHubAwardKind { kind }
}

struct PickyHubHallOfFame: Equatable {
    let allTime: PickyHubResultTotals
    /// Results from Pickles started this calendar month.
    let thisMonth: PickyHubResultTotals
    /// All-time leaders. A category without any nonzero value is omitted.
    let awards: [PickyHubAward]
}

enum PickyHubHallOfFamePolicy {
    static func hallOfFame(
        records: [PickyHubPickleRecord],
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubHallOfFame {
        let monthStart = calendar.dateInterval(of: .month, for: now)?.start ?? now
        // Totals and awards share one set, so a leader always counts toward the totals.
        let eligible = records.filter { $0.createdAt <= now }
        var allTime = PickyHubResultTotals()
        var thisMonth = PickyHubResultTotals()
        for record in eligible {
            allTime.add(record)
            if record.createdAt >= monthStart { thisMonth.add(record) }
        }
        let awards = PickyHubAwardKind.allCases.compactMap { kind -> PickyHubAward? in
            let leader = eligible.max { lhs, rhs in
                let l = kind.value(of: lhs)
                let r = kind.value(of: rhs)
                if l != r { return l < r }
                if lhs.lastActivityAt != rhs.lastActivityAt { return lhs.lastActivityAt < rhs.lastActivityAt }
                return lhs.id > rhs.id
            }
            guard let leader, kind.value(of: leader) > 0 else { return nil }
            return PickyHubAward(kind: kind, record: leader, value: kind.value(of: leader))
        }
        return PickyHubHallOfFame(allTime: allTime, thisMonth: thisMonth, awards: awards)
    }
}
