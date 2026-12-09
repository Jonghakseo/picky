//
//  PickyHubStatisticsViews.swift
//  Picky
//

import Foundation
import SwiftUI

enum PickyHubStatisticsPresentation {
    /// Keep the first/last dates and enough space to read each intermediate label.
    static func usageAxisIndices(dayCount: Int, availableWidth: CGFloat, minimumSpacing: CGFloat) -> [Int] {
        guard dayCount > 0 else { return [] }
        guard dayCount > 1 else { return [0] }
        let stride = max(1, Int(ceil(CGFloat(dayCount - 1) * max(1, minimumSpacing) / max(1, availableWidth))))
        var indices = Array(Swift.stride(from: 0, to: dayCount - 1, by: stride))
        if let last = indices.last, last > 0, dayCount - 1 - last < stride { indices.removeLast() }
        indices.append(dayCount - 1)
        return indices
    }

    /// Whole percent for a 0...1 ratio, or an em dash when there is no rate.
    static func percent(_ ratio: Double?) -> String {
        guard let ratio else { return "\u{2014}" }
        return "\(Int((ratio * 100).rounded()))%"
    }

    static func relativeActivity(_ date: Date, now: Date = Date(), locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let calendar = Calendar.current
        let time = timeFormatter(locale: locale).string(from: date)
        if calendar.isDate(date, inSameDayAs: now) { return L10n.t("hub.stats.activity.today", time) }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return L10n.t("hub.stats.activity.yesterday", time)
        }
        let dateString = shortDateFormatter(locale: locale).string(from: date)
        return L10n.t("hub.stats.activity.date", dateString)
    }

    static func updatedDescription(_ date: Date, now: Date = Date(), locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = locale
        formatter.unitsStyle = .full
        return L10n.t("hub.stats.updated", formatter.localizedString(for: date, relativeTo: now))
    }

    private static func timeFormatter(locale: Locale) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateFormat = locale.language.languageCode?.identifier == "ko" ? "HH:mm" : "h:mm a"
        return formatter
    }

    private static func shortDateFormatter(locale: Locale) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateFormat = locale.language.languageCode?.identifier == "ko" ? "M월 d일" : "MMM d"
        return formatter
    }
}

/// What one point of a usage chart stands for.
enum PickyHubUsageGranularity {
    case day
    case hour

    /// Axis text for a bucket key (`PickyHubUsageDay.day`).
    func axisLabel(_ key: String, locale: Locale) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        switch self {
        case .day:
            guard let date = PickyHubStatisticsAggregator.date(fromDay: key) else { return key }
            formatter.dateFormat = "M/d"
            return formatter.string(from: date)
        case .hour:
            guard let date = PickyHubStatisticsAggregator.hourDate(fromKey: key) else { return key }
            // "15" in 24-hour locales, "3 PM" in 12-hour ones.
            formatter.setLocalizedDateFormatFromTemplate("j")
            return formatter.string(from: date)
        }
    }
}

struct PickyHubUsageLineChart: View {
    let days: [PickyHubUsageDay]
    var granularity: PickyHubUsageGranularity = .day
    @Environment(\.locale) private var locale
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        GeometryReader { proxy in
            let maximum = max(days.map(\.totalTokens).max() ?? 0, 1)
            let chartHeight = max(proxy.size.height - 30, 1)
            let labelWidth = DS.Spacing.space8 * 2 * fontScale
            let inset = labelWidth / 2
            let plotWidth = max(0, proxy.size.width - labelWidth)
            let step = days.count > 1 ? plotWidth / CGFloat(days.count - 1) : 0
            let labelIndices = PickyHubStatisticsPresentation.usageAxisIndices(
                dayCount: days.count, availableWidth: plotWidth, minimumSpacing: labelWidth
            )
            ZStack(alignment: .topLeading) {
                VStack(spacing: 0) {
                    ForEach(0..<3, id: \.self) { _ in
                        Divider().overlay(PickyHubTheme.Colors.borderSoft)
                        Spacer(minLength: 0)
                    }
                }
                Path { path in
                    for (index, day) in days.enumerated() {
                        let point = CGPoint(
                            x: inset + CGFloat(index) * step,
                            y: chartHeight * (1 - CGFloat(day.totalTokens) / CGFloat(maximum))
                        )
                        if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
                    }
                }
                .stroke(PickyHubTheme.Colors.action, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                ForEach(Array(days.enumerated()), id: \.element.id) { index, day in
                    let y = chartHeight * (1 - CGFloat(day.totalTokens) / CGFloat(maximum))
                    Circle()
                        .fill(PickyHubTheme.Colors.action)
                        .overlay(Circle().stroke(PickyHubTheme.Colors.canvas, lineWidth: 2))
                        .frame(width: 8, height: 8)
                        .position(x: inset + CGFloat(index) * step, y: y)
                }
                // Hovering anywhere in a point's column names its tokens and estimated cost.
                HStack(spacing: 0) {
                    ForEach(Array(days.enumerated()), id: \.element.id) { index, day in
                        Color.clear
                            .contentShape(Rectangle())
                            .frame(width: Self.hoverWidth(index: index, count: days.count, step: step, inset: inset, total: proxy.size.width))
                            .help(pointDescription(day))
                    }
                }
                .frame(height: chartHeight)
                ForEach(labelIndices, id: \.self) { index in
                    Text(granularity.axisLabel(days[index].day, locale: locale))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .frame(width: labelWidth)
                        .position(x: inset + CGFloat(index) * step, y: chartHeight + DS.Spacing.space5)
                }
            }
        }
        .frame(height: 160)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(granularity == .hour ? "hub.stats.usage.chart.accessibility.hour" : "hub.stats.usage.chart.accessibility"))
        .accessibilityValue(days.map(pointDescription).joined(separator: ", "))
    }

    private func pointDescription(_ day: PickyHubUsageDay) -> String {
        let label = granularity.axisLabel(day.day, locale: locale)
        let tokens = PickyHubTokenFormatter.string(day.totalTokens)
        guard let costUsd = day.costUsd else { return L10n.t("hub.stats.usage.chart.point", label, tokens) }
        return L10n.t("hub.stats.usage.chart.point.cost", label, tokens, PickyHubCostFormatter.string(costUsd))
    }

    /// Each point owns the span halfway to its neighbors; the first and last also take the edge inset.
    private static func hoverWidth(index: Int, count: Int, step: CGFloat, inset: CGFloat, total: CGFloat) -> CGFloat {
        guard count > 1 else { return max(total, 1) }
        let edge = index == 0 || index == count - 1
        return max(edge ? inset + step / 2 : step, 1)
    }
}

/// Daily cache hit rate on a fixed 0-100% scale, so a drop reads as a drop
/// rather than a rescaled wiggle. Days without a rate break the line.
struct PickyHubCacheHitRateChart: View {
    let days: [PickyHubCacheHitDay]
    var granularity: PickyHubUsageGranularity = .day
    @Environment(\.locale) private var locale
    @Environment(\.pickyAppFontScale) private var fontScale

    private static let levels: [Double] = [1, 0.5, 0]

    var body: some View {
        GeometryReader { proxy in
            // Fits "100%" in the caption face with room before the plot.
            let axisWidth = DS.Spacing.space8 * 1.5 * fontScale
            let labelWidth = DS.Spacing.space8 * 2 * fontScale
            let chartHeight = max(proxy.size.height - 30, 1)
            let plotStart = axisWidth + labelWidth / 2
            let plotWidth = max(0, proxy.size.width - plotStart - labelWidth / 2)
            let step = days.count > 1 ? plotWidth / CGFloat(days.count - 1) : 0
            let x = { (index: Int) in plotStart + CGFloat(index) * step }
            let y = { (rate: Double) in chartHeight * (1 - CGFloat(rate)) }
            let labelIndices = PickyHubStatisticsPresentation.usageAxisIndices(
                dayCount: days.count, availableWidth: plotWidth, minimumSpacing: labelWidth
            )
            ZStack(alignment: .topLeading) {
                ForEach(Self.levels, id: \.self) { level in
                    Text(PickyHubStatisticsPresentation.percent(level))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .monospacedDigit()
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .frame(width: axisWidth - DS.Spacing.space2, alignment: .trailing)
                        .position(x: (axisWidth - DS.Spacing.space2) / 2, y: y(level))
                    Rectangle()
                        .fill(PickyHubTheme.Colors.borderSoft)
                        .frame(width: max(0, proxy.size.width - axisWidth), height: 1)
                        .position(x: axisWidth + (proxy.size.width - axisWidth) / 2, y: y(level))
                }
                Path { path in
                    var drawing = false
                    for (index, day) in days.enumerated() {
                        guard let rate = day.hitRate else { drawing = false; continue }
                        let point = CGPoint(x: x(index), y: y(rate))
                        if drawing { path.addLine(to: point) } else { path.move(to: point) }
                        drawing = true
                    }
                }
                .stroke(PickyHubTheme.Colors.action, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                ForEach(Array(days.enumerated()), id: \.element.id) { index, day in
                    if let rate = day.hitRate {
                        Circle()
                            .fill(PickyHubTheme.Colors.action)
                            .overlay(Circle().stroke(PickyHubTheme.Colors.canvas, lineWidth: 2))
                            .frame(width: 8, height: 8)
                            .position(x: x(index), y: y(rate))
                    }
                }
                ForEach(labelIndices, id: \.self) { index in
                    Text(granularity.axisLabel(days[index].day, locale: locale))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .frame(width: labelWidth)
                        .position(x: x(index), y: chartHeight + DS.Spacing.space5)
                }
            }
        }
        .frame(height: 140)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("hub.stats.usage.cacheHitChart.title"))
        .accessibilityValue(days.compactMap { day in
            day.hitRate.map { "\(granularity.axisLabel(day.day, locale: locale)): \(PickyHubStatisticsPresentation.percent($0))" }
        }.joined(separator: ", "))
    }
}
