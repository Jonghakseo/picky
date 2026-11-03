//
//  PickyHubStatisticsModels.swift
//  Picky
//
//  Wire + view models for the hub's statistics. The daemon aggregates the
//  unfiltered snapshot (every Pickle, every day); period/project filtering is
//  a pure client-side policy so the dashboard summary and the statistics page
//  always agree.
//

import Foundation
import SwiftUI

/// Work type assigned to a Pickle by the daemon's background classifier.
enum PickyHubWorkCategory: String, Codable, CaseIterable, Identifiable {
    case fix
    case research
    case create
    case review
    case unclassified

    var id: String { rawValue }

    var titleKey: LocalizedStringKey {
        switch self {
        case .fix: "hub.stats.category.fix"
        case .research: "hub.stats.category.research"
        case .create: "hub.stats.category.create"
        case .review: "hub.stats.category.review"
        case .unclassified: "hub.stats.category.unclassified"
        }
    }

    var title: String {
        switch self {
        case .fix: L10n.t("hub.stats.category.fix")
        case .research: L10n.t("hub.stats.category.research")
        case .create: L10n.t("hub.stats.category.create")
        case .review: L10n.t("hub.stats.category.review")
        case .unclassified: L10n.t("hub.stats.category.unclassified")
        }
    }

    /// Display order for the distribution chart. `unclassified` always last.
    static let chartOrder: [PickyHubWorkCategory] = [.fix, .research, .create, .review, .unclassified]

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PickyHubWorkCategory(rawValue: raw) ?? .unclassified
    }
}

struct PickyHubPickleRecord: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    /// Project label derived from the Pickle cwd (last path component).
    let project: String
    let cwd: String?
    let createdAt: Date
    let lastActivityAt: Date
    /// User-authored messages after the first instruction.
    let followUpCount: Int
    /// Instructions the main Picky agent sent into this Pickle.
    let delegationCount: Int
    /// Reviewer/verifier style subagent passes.
    let reviewCount: Int
    let category: PickyHubWorkCategory
    /// Session status when last seen (`completed`, `failed`, ...). Older daemons omit it.
    var status: String? = nil
    /// Files the Pickle reported as changed. Older daemons omit the result
    /// fields below, which then decode as zero.
    var changedFileCount: Int = 0
    /// Reports, links, and files attached as Pickle results.
    var artifactCount: Int = 0
    var toolCallCount: Int = 0
    var subagentCount: Int = 0
    /// Time from each instruction to the last agent message of that turn.
    var activeDurationMs: Int = 0
    var totalTokens: Int = 0

    /// Finished successfully, or an older daemon that does not report status.
    var isCompleted: Bool { status == nil || status == "completed" }

    private enum CodingKeys: String, CodingKey {
        case id, title, project, cwd, createdAt, lastActivityAt, followUpCount, delegationCount, reviewCount, category, status
        case changedFileCount, artifactCount, toolCallCount, subagentCount, activeDurationMs, totalTokens
    }
}

extension PickyHubPickleRecord {
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try container.decode(String.self, forKey: .id),
            title: try container.decode(String.self, forKey: .title),
            project: try container.decode(String.self, forKey: .project),
            cwd: try container.decodeIfPresent(String.self, forKey: .cwd),
            createdAt: try container.decode(Date.self, forKey: .createdAt),
            lastActivityAt: try container.decode(Date.self, forKey: .lastActivityAt),
            followUpCount: try container.decode(Int.self, forKey: .followUpCount),
            delegationCount: try container.decode(Int.self, forKey: .delegationCount),
            reviewCount: try container.decode(Int.self, forKey: .reviewCount),
            category: try container.decode(PickyHubWorkCategory.self, forKey: .category),
            status: try container.decodeIfPresent(String.self, forKey: .status),
            changedFileCount: try container.decodeIfPresent(Int.self, forKey: .changedFileCount) ?? 0,
            artifactCount: try container.decodeIfPresent(Int.self, forKey: .artifactCount) ?? 0,
            toolCallCount: try container.decodeIfPresent(Int.self, forKey: .toolCallCount) ?? 0,
            subagentCount: try container.decodeIfPresent(Int.self, forKey: .subagentCount) ?? 0,
            activeDurationMs: try container.decodeIfPresent(Int.self, forKey: .activeDurationMs) ?? 0,
            totalTokens: try container.decodeIfPresent(Int.self, forKey: .totalTokens) ?? 0
        )
    }
}

struct PickyHubUsageDay: Codable, Equatable, Identifiable {
    /// `yyyy-MM-dd` in the local calendar of the machine that recorded it.
    let day: String
    let totalTokens: Int

    var id: String { day }
}

struct PickyHubModelUsage: Codable, Equatable, Identifiable {
    let provider: String
    let model: String
    let inputTokens: Int
    /// Output plus reasoning tokens.
    let outputTokens: Int
    /// Cache read plus cache write tokens.
    let cacheTokens: Int
    /// `yyyy-MM-dd` of the newest message that contributed.
    let lastUsedDay: String?
    /// Usage recorded with separate cache reads and writes; see `PickyHubCacheUsage`.
    var cache = PickyHubCacheUsage()

    var id: String { "\(provider)/\(model)" }
    var totalTokens: Int { inputTokens + outputTokens + cacheTokens }
}

/// Cache reads and writes from samples that record them separately. Pi reports
/// input without cached tokens for every provider, so the hit rate is
/// read / (input + read + write) of those samples. History recorded before the
/// split is not part of it.
struct PickyHubCacheUsage: Codable, Equatable {
    var inputTokens = 0
    var readTokens = 0
    var writeTokens = 0

    /// `nil` when nothing was read from or written to the cache: the provider
    /// does not report cache use, and 0% would claim it misses every time.
    var hitRate: Double? {
        guard readTokens + writeTokens > 0 else { return nil }
        return Double(readTokens) / Double(inputTokens + readTokens + writeTokens)
    }

    mutating func add(_ other: PickyHubCacheUsage) {
        inputTokens += other.inputTokens
        readTokens += other.readTokens
        writeTokens += other.writeTokens
    }
}

/// One day's cache hit rate, `nil` on days without usage that reports cache.
struct PickyHubCacheHitDay: Equatable, Identifiable {
    let day: String
    let hitRate: Double?

    var id: String { day }
}

enum PickyHubUsageOwner: String, Codable, Equatable {
    case main
    case pickle
}

/// Which usage the 사용량 tab shows.
enum PickyHubUsageScope: CaseIterable, Hashable {
    case all
    case main
    case pickles

    func includes(_ owner: PickyHubUsageOwner?) -> Bool {
        switch self {
        case .all: true
        case .main: owner == .main
        case .pickles: owner == .pickle
        }
    }
}

/// Tokens spent by the main agent and by Pickles over one window.
struct PickyHubUsageOwnerSplit: Equatable {
    var mainTokens = 0
    var pickleTokens = 0

    var totalTokens: Int { mainTokens + pickleTokens }
    var mainShare: Double { totalTokens == 0 ? 0 : Double(mainTokens) / Double(totalTokens) }
    var pickleShare: Double { totalTokens == 0 ? 0 : Double(pickleTokens) / Double(totalTokens) }
}

/// A single model turn's usage, day-stamped so the client can filter by period.
struct PickyHubUsageSample: Codable, Equatable {
    let day: String
    let provider: String
    let model: String
    let project: String?
    let inputTokens: Int
    let outputTokens: Int
    let cacheTokens: Int
    /// Parts of `cacheTokens`. Both are missing from history recorded before the split.
    var cacheReadTokens: Int? = nil
    var cacheWriteTokens: Int? = nil
    /// Main agent or Pickle. Missing from older daemons, so such samples
    /// count only toward the combined view.
    var owner: PickyHubUsageOwner? = nil

    var cacheUsage: PickyHubCacheUsage? {
        guard let cacheReadTokens, let cacheWriteTokens else { return nil }
        return PickyHubCacheUsage(inputTokens: inputTokens, readTokens: cacheReadTokens, writeTokens: cacheWriteTokens)
    }
}

struct PickyHubStatisticsSnapshot: Codable, Equatable {
    let generatedAt: Date
    let records: [PickyHubPickleRecord]
    let usageSamples: [PickyHubUsageSample]
    /// Present when the classifier is still catching up on some Pickles.
    let pendingClassificationCount: Int
    /// Missing from older daemons and therefore fail-closed for privacy.
    let classificationEnabled: Bool

    init(
        generatedAt: Date,
        records: [PickyHubPickleRecord],
        usageSamples: [PickyHubUsageSample],
        pendingClassificationCount: Int,
        classificationEnabled: Bool = false
    ) {
        self.generatedAt = generatedAt
        self.records = records
        self.usageSamples = usageSamples
        self.pendingClassificationCount = pendingClassificationCount
        self.classificationEnabled = classificationEnabled
    }

    private enum CodingKeys: String, CodingKey {
        case generatedAt, records, usageSamples, pendingClassificationCount, classificationEnabled
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        generatedAt = try container.decode(Date.self, forKey: .generatedAt)
        records = try container.decode([PickyHubPickleRecord].self, forKey: .records)
        usageSamples = try container.decode([PickyHubUsageSample].self, forKey: .usageSamples)
        pendingClassificationCount = try container.decode(Int.self, forKey: .pendingClassificationCount)
        classificationEnabled = try container.decodeIfPresent(Bool.self, forKey: .classificationEnabled) ?? false
    }

    static let empty = PickyHubStatisticsSnapshot(generatedAt: .distantPast, records: [], usageSamples: [], pendingClassificationCount: 0)
}

enum PickyHubStatisticsPeriod: String, CaseIterable, Identifiable {
    /// Today and the six days before it, so the chart never shows empty future days.
    case lastSevenDays
    case thisMonth
    case lastThreeMonths
    case all

    var id: String { rawValue }

    private var titleLocalizationKey: String {
        switch self {
        case .lastSevenDays: "hub.stats.period.lastSevenDays"
        case .thisMonth: "hub.stats.period.thisMonth"
        case .lastThreeMonths: "hub.stats.period.lastThreeMonths"
        case .all: "hub.stats.period.all"
        }
    }

    var titleKey: LocalizedStringKey { LocalizedStringKey(titleLocalizationKey) }
    var localizedTitle: String { L10n.t(titleLocalizationKey) }

    /// Inclusive lower bound, `nil` for all time.
    func startDate(now: Date, calendar: Calendar) -> Date? {
        switch self {
        case .lastSevenDays:
            return calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: now))
        case .thisMonth:
            return calendar.dateInterval(of: .month, for: now)?.start
        case .lastThreeMonths:
            return calendar.date(byAdding: .month, value: -3, to: calendar.startOfDay(for: now))
        case .all:
            return nil
        }
    }
}

/// Project filter. `nil` project means every project.
struct PickyHubStatisticsFilter: Equatable {
    var period: PickyHubStatisticsPeriod = .lastSevenDays
    var project: String?
}

// MARK: - Derived views

struct PickyHubCategoryShare: Identifiable, Equatable {
    let category: PickyHubWorkCategory
    let count: Int
    let share: Double

    var id: PickyHubWorkCategory { category }
}

struct PickyHubWorkInsights: Equatable {
    struct TopCategory: Equatable {
        let category: PickyHubWorkCategory
        let count: Int
        let share: Double
    }

    struct DeepestPickle: Equatable {
        let record: PickyHubPickleRecord
    }

    struct FocusedProject: Equatable {
        let project: String
        let count: Int
    }

    let topCategory: TopCategory?
    let deepestPickle: DeepestPickle?
    let focusedProject: FocusedProject?
    let distribution: [PickyHubCategoryShare]
    let totalCount: Int
}

struct PickyHubUsageSummary: Equatable {
    let totalTokens: Int
    let inputTokens: Int
    let outputTokens: Int
    let cacheTokens: Int
    let days: [PickyHubUsageDay]
    let models: [PickyHubModelUsage]
    /// Split usage of models that report cache use. Models without a hit rate
    /// are left out so they do not dilute everyone else's.
    var cache = PickyHubCacheUsage()
    var cacheHitDays: [PickyHubCacheHitDay] = []
    /// Cached tokens from history that predates the read/write split, which
    /// the hit rate leaves out.
    var excludesUnsplitCache = false

    var cacheHitRate: Double? { cache.hitRate }
}

/// Pure filtering + aggregation shared by the dashboard and statistics page.
enum PickyHubStatisticsAggregator {
    static func records(
        in snapshot: PickyHubStatisticsSnapshot,
        filter: PickyHubStatisticsFilter,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> [PickyHubPickleRecord] {
        let start = filter.period.startDate(now: now, calendar: calendar)
        return snapshot.records
            .filter { record in
                if record.lastActivityAt > now { return false }
                if let start, record.lastActivityAt < start { return false }
                if let project = filter.project, record.project != project { return false }
                return true
            }
            .sorted { $0.lastActivityAt > $1.lastActivityAt }
    }

    /// Records started within the filter. Hour-of-day patterns use start time,
    /// so their period must match on `createdAt`, not on last activity.
    static func startedRecords(
        in snapshot: PickyHubStatisticsSnapshot,
        filter: PickyHubStatisticsFilter,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> [PickyHubPickleRecord] {
        let start = filter.period.startDate(now: now, calendar: calendar)
        return snapshot.records.filter { record in
            if record.createdAt > now { return false }
            if let start, record.createdAt < start { return false }
            if let project = filter.project, record.project != project { return false }
            return true
        }
    }

    static func projects(in snapshot: PickyHubStatisticsSnapshot) -> [String] {
        var counts: [String: Int] = [:]
        for record in snapshot.records { counts[record.project, default: 0] += 1 }
        for project in snapshot.usageSamples.compactMap(\.project) where counts[project] == nil {
            counts[project] = 0
        }
        return counts.keys.sorted { lhs, rhs in
            let lc = counts[lhs] ?? 0
            let rc = counts[rhs] ?? 0
            return lc != rc ? lc > rc : lhs.localizedCaseInsensitiveCompare(rhs) == .orderedAscending
        }
    }

    static func workInsights(for records: [PickyHubPickleRecord]) -> PickyHubWorkInsights {
        let total = records.count
        var counts: [PickyHubWorkCategory: Int] = [:]
        for record in records { counts[record.category, default: 0] += 1 }
        let distribution = PickyHubWorkCategory.chartOrder.compactMap { category -> PickyHubCategoryShare? in
            let count = counts[category] ?? 0
            guard count > 0 else { return nil }
            return PickyHubCategoryShare(category: category, count: count, share: total == 0 ? 0 : Double(count) / Double(total))
        }
        let top = distribution
            .filter { $0.category != .unclassified }
            .max { lhs, rhs in lhs.count != rhs.count ? lhs.count < rhs.count : chartIndex(lhs.category) > chartIndex(rhs.category) }
        let deepest = records.max { lhs, rhs in
            let l = lhs.followUpCount + lhs.delegationCount
            let r = rhs.followUpCount + rhs.delegationCount
            if l != r { return l < r }
            if lhs.lastActivityAt != rhs.lastActivityAt { return lhs.lastActivityAt < rhs.lastActivityAt }
            return lhs.id > rhs.id
        }
        var projectCounts: [String: Int] = [:]
        for record in records { projectCounts[record.project, default: 0] += 1 }
        let focused = projectCounts.max { lhs, rhs in
            lhs.value != rhs.value ? lhs.value < rhs.value : lhs.key > rhs.key
        }
        return PickyHubWorkInsights(
            topCategory: top.map { .init(category: $0.category, count: $0.count, share: $0.share) },
            deepestPickle: deepest.map { .init(record: $0) },
            focusedProject: focused.map { .init(project: $0.key, count: $0.value) },
            distribution: distribution,
            totalCount: total
        )
    }

    static func usageSummary(
        in snapshot: PickyHubStatisticsSnapshot,
        filter: PickyHubStatisticsFilter,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubUsageSummary {
        usageSummary(
            in: snapshot,
            start: filter.period.startDate(now: now, calendar: calendar),
            project: filter.project,
            now: now,
            calendar: calendar
        )
    }

    /// Usage from `start` (inclusive, `nil` for all time) through `now`.
    static func usageSummary(
        in snapshot: PickyHubStatisticsSnapshot,
        start: Date?,
        project: String? = nil,
        scope: PickyHubUsageScope = .all,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubUsageSummary {
        let samples = usageSamples(in: snapshot, start: start, now: now, calendar: calendar).filter { sample in
            if let project, sample.project != project { return false }
            return scope.includes(sample.owner)
        }
        var input = 0, output = 0, cache = 0
        var excludesUnsplitCache = false
        var byDay: [String: Int] = [:]
        var byModel: [String: PickyHubModelUsage] = [:]
        for sample in samples {
            input += sample.inputTokens
            output += sample.outputTokens
            cache += sample.cacheTokens
            if sample.cacheUsage == nil, sample.cacheTokens > 0 { excludesUnsplitCache = true }
            byDay[sample.day, default: 0] += sample.inputTokens + sample.outputTokens + sample.cacheTokens
            let key = modelKey(sample)
            let previous = byModel[key]
            var modelCache = previous?.cache ?? PickyHubCacheUsage()
            if let split = sample.cacheUsage { modelCache.add(split) }
            byModel[key] = PickyHubModelUsage(
                provider: sample.provider,
                model: sample.model,
                inputTokens: (previous?.inputTokens ?? 0) + sample.inputTokens,
                outputTokens: (previous?.outputTokens ?? 0) + sample.outputTokens,
                cacheTokens: (previous?.cacheTokens ?? 0) + sample.cacheTokens,
                lastUsedDay: max(previous?.lastUsedDay ?? sample.day, sample.day),
                cache: modelCache
            )
        }
        let days = byDay.keys.sorted().map { PickyHubUsageDay(day: $0, totalTokens: byDay[$0] ?? 0) }
        let models = byModel.values.sorted { $0.totalTokens > $1.totalTokens }
        let reportingModels = Set(byModel.filter { $0.value.cache.hitRate != nil }.keys)
        var totalCache = PickyHubCacheUsage()
        var cacheByDay: [String: PickyHubCacheUsage] = [:]
        for sample in samples where reportingModels.contains(modelKey(sample)) {
            guard let split = sample.cacheUsage else { continue }
            totalCache.add(split)
            cacheByDay[sample.day, default: PickyHubCacheUsage()].add(split)
        }
        let cacheHitDays = cacheByDay.keys.sorted().map { PickyHubCacheHitDay(day: $0, hitRate: cacheByDay[$0]?.hitRate) }
        return PickyHubUsageSummary(
            totalTokens: input + output + cache,
            inputTokens: input,
            outputTokens: output,
            cacheTokens: cache,
            days: days,
            models: models,
            cache: totalCache,
            cacheHitDays: cacheHitDays,
            excludesUnsplitCache: excludesUnsplitCache
        )
    }

    /// Main-agent and Pickle tokens from `start` through `now`. Samples
    /// without an owner belong to neither side.
    static func usageOwnerSplit(
        in snapshot: PickyHubStatisticsSnapshot,
        start: Date?,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> PickyHubUsageOwnerSplit {
        var split = PickyHubUsageOwnerSplit()
        for sample in usageSamples(in: snapshot, start: start, now: now, calendar: calendar) {
            let tokens = sample.inputTokens + sample.outputTokens + sample.cacheTokens
            switch sample.owner {
            case .main: split.mainTokens += tokens
            case .pickle: split.pickleTokens += tokens
            case nil: break
            }
        }
        return split
    }

    private static func usageSamples(
        in snapshot: PickyHubStatisticsSnapshot,
        start: Date?,
        now: Date,
        calendar: Calendar
    ) -> [PickyHubUsageSample] {
        let startDay = start.map { dayString($0, calendar: calendar) }
        let endDay = dayString(now, calendar: calendar)
        return snapshot.usageSamples.filter { sample in
            if sample.day > endDay { return false }
            if let startDay, sample.day < startDay { return false }
            return true
        }
    }

    private static func modelKey(_ sample: PickyHubUsageSample) -> String {
        "\(sample.provider)/\(sample.model)"
    }

    /// Every day from `start` through `now`, with `nil` where no rate was recorded.
    static func continuousCacheHitDays(
        _ days: [PickyHubCacheHitDay],
        start periodStart: Date,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> [PickyHubCacheHitDay] {
        let byDay = Dictionary(days.map { ($0.day, $0.hitRate) }, uniquingKeysWith: { lhs, _ in lhs })
        let end = calendar.startOfDay(for: now)
        var cursor = calendar.startOfDay(for: periodStart)
        var result: [PickyHubCacheHitDay] = []
        while cursor <= end {
            let key = dayString(cursor, calendar: calendar)
            result.append(PickyHubCacheHitDay(day: key, hitRate: byDay[key] ?? nil))
            guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
            cursor = next
        }
        return result
    }

    /// Fills the gap days between `start` and `now` with zero so the line chart
    /// keeps a continuous x-axis. Unbounded periods use the observed range.
    static func continuousDays(
        _ days: [PickyHubUsageDay],
        period: PickyHubStatisticsPeriod,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> [PickyHubUsageDay] {
        continuousDays(days, start: period.startDate(now: now, calendar: calendar), now: now, calendar: calendar)
    }

    static func continuousDays(
        _ days: [PickyHubUsageDay],
        start periodStart: Date?,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> [PickyHubUsageDay] {
        let byDay = Dictionary(days.map { ($0.day, $0.totalTokens) }, uniquingKeysWith: +)
        let end = calendar.startOfDay(for: now)
        var start = periodStart
        if start == nil {
            guard let first = days.map(\.day).min(), let parsed = date(fromDay: first, calendar: calendar) else { return days }
            start = parsed
        }
        guard var cursor = start, cursor <= end else { return days }
        var result: [PickyHubUsageDay] = []
        while cursor <= end {
            let key = dayString(cursor, calendar: calendar)
            result.append(PickyHubUsageDay(day: key, totalTokens: byDay[key] ?? 0))
            guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
            cursor = next
        }
        return result
    }

    private static func chartIndex(_ category: PickyHubWorkCategory) -> Int {
        PickyHubWorkCategory.chartOrder.firstIndex(of: category) ?? .max
    }

    static func dayString(_ date: Date, calendar: Calendar = .current) -> String {
        let components = wireCalendar(calendar).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", components.year ?? 0, components.month ?? 0, components.day ?? 0)
    }

    static func date(fromDay day: String, calendar: Calendar = .current) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let wire = wireCalendar(calendar)
        guard let date = wire.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
              dayString(date, calendar: wire) == day else { return nil }
        return date
    }

    private static func wireCalendar(_ calendar: Calendar) -> Calendar {
        var wire = Calendar(identifier: .gregorian)
        wire.timeZone = calendar.timeZone
        return wire
    }
}

/// Compact token formatting (`129.4K`, `1.2M`) shared by dashboard and stats.
enum PickyHubTokenFormatter {
    static func string(_ value: Int) -> String {
        let magnitude = Double(value)
        if magnitude >= 1_000_000 {
            return String(format: "%.1fM", magnitude / 1_000_000)
        }
        if magnitude >= 1_000 {
            return String(format: "%.1fK", magnitude / 1_000)
        }
        return "\(value)"
    }
}
