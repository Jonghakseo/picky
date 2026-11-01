//
//  PickyHubDashboardSections.swift
//  Picky
//
//  Dashboard sections that summarize other Hub destinations: things waiting
//  on the user, the next scheduled runs, this week's Pickles, web access, and
//  the folded getting-started row. Each one links to the page it summarizes.
//

import SwiftUI

// MARK: - Needs attention

struct PickyHubDashboardAttentionCard: View {
    let items: [PickyHubDashboardAttention]
    let mainAgentName: String
    let onAction: (PickyHubDashboardAttention) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Text("hub.dashboard.attention.title")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                PickyHubBadgePill(text: "\(items.count)")
                    .accessibilityHidden(true)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.top, PickyHubTheme.Spacing.rowVertical + 2)
            .padding(.bottom, PickyHubTheme.Spacing.related)
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                if index > 0 { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
                row(item)
            }
        }
        .pickyHubCard()
        .accessibilityElement(children: .contain)
    }

    private func row(_ item: PickyHubDashboardAttention) -> some View {
        let presentation = PickyHubDashboardAttentionPresentation(item: item, mainAgentName: mainAgentName)
        return HStack(spacing: PickyHubTheme.Spacing.field) {
            Image(systemName: presentation.systemImage)
                .pickyFont(size: 14, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textOnAction)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(presentation.tint))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(presentation.title)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail = presentation.detail {
                    Text(detail)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .help(detail)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            PickyHubButton(title: presentation.actionTitle, role: .secondary) {
                onAction(item)
            }
            .accessibilityHint(Text(presentation.title))
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
    }
}

struct PickyHubDashboardAttentionPresentation: Equatable {
    let systemImage: String
    let tint: Color
    let title: String
    let detail: String?
    /// Localization key of the button that opens where the user can act.
    let actionTitle: String

    init(item: PickyHubDashboardAttention, mainAgentName: String) {
        switch item {
        case .questions(let count, let latest):
            systemImage = "questionmark.bubble.fill"
            tint = PickyHubTheme.Colors.action
            title = L10n.t("hub.dashboard.attention.questions", count)
            switch latest.owner {
            case .pickle(_, let pickleTitle): detail = pickleTitle
            case .mainAgent: detail = mainAgentName
            }
            actionTitle = "hub.dashboard.attention.questions.action"
        case .blockedJobs(let count, let firstName, let reason):
            systemImage = "calendar.badge.exclamationmark"
            tint = PickyHubTheme.Colors.danger
            title = L10n.t("hub.dashboard.attention.blockedJobs", count)
            let because = switch reason {
            case .missingFolder: L10n.t("hub.dashboard.attention.blockedJobs.missingFolder")
            case .failingGuard: L10n.t("hub.dashboard.attention.blockedJobs.failingGuard")
            }
            detail = "\(firstName) · \(because)"
            actionTitle = "hub.dashboard.attention.blockedJobs.action"
        case .memoryReview(let count, let summary):
            systemImage = "brain"
            tint = PickyHubTheme.Colors.warning
            title = L10n.t("hub.dashboard.attention.memory", count)
            detail = summary.isEmpty ? nil : summary
            actionTitle = "hub.dashboard.attention.memory.action"
        case .connectorNeedsSignIn(let id):
            systemImage = "link.badge.plus"
            tint = PickyHubTheme.Colors.warning
            title = L10n.t("hub.dashboard.attention.connector", id.title)
            detail = L10n.t("hub.dashboard.attention.connector.detail")
            actionTitle = "hub.dashboard.attention.connector.action"
        }
    }
}

// MARK: - Upcoming runs and this week

struct PickyHubDashboardGlance: View {
    let upcoming: [PickyHubDashboardUpcomingRun]
    let now: Date
    let statistics: PickyHubStatisticsStore.State
    let week: PickyHubDashboardWeek?
    let badgeLine: String?
    let onShowCalendar: () -> Void
    let onShowStatistics: () -> Void
    let onShowQuickStart: () -> Void
    let onRetryStatistics: () -> Void
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.locale) private var locale

    /// Two cards side by side need room for a run name next to its time.
    private var isSideBySide: Bool { contentWidth / fontScale >= 600 }

    var body: some View {
        if isSideBySide {
            HStack(alignment: .top, spacing: PickyHubTheme.Layout.cardGap) {
                upcomingCard
                weekCard
            }
            .fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(spacing: PickyHubTheme.Layout.cardGap) {
                upcomingCard
                weekCard
            }
        }
    }

    private func header(_ title: LocalizedStringKey, systemImage: String, link: PickyL10nKey, action: @escaping () -> Void) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: systemImage)
                .pickyFont(size: 13, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .accessibilityHidden(true)
            Text(title)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            PickyHubTextLink(title: link, action: action)
        }
    }

    private var upcomingCard: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            header("hub.dashboard.upcoming.title", systemImage: "calendar", link: "hub.dashboard.upcoming.showCalendar", action: onShowCalendar)
            if upcoming.isEmpty {
                Text("hub.dashboard.upcoming.empty")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            } else {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: PickyHubTheme.Spacing.field, verticalSpacing: 10) {
                    ForEach(upcoming) { run in
                        upcomingRow(run)
                    }
                }
            }
            if isSideBySide { Spacer(minLength: 0) }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, maxHeight: isSideBySide ? .infinity : nil, alignment: .topLeading)
        .pickyHubCard()
    }

    private func upcomingRow(_ run: PickyHubDashboardUpcomingRun) -> some View {
        let time = PickyHubDashboardSummaryPolicy.runTime(run.date, now: now, locale: locale)
        let repeatLabel = L10n.t(run.repeats ? "hub.dashboard.upcoming.repeats" : "hub.dashboard.upcoming.once")
        return GridRow {
            Text(time)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .fixedSize()
            Text(run.name)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .help(run.name)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(repeatLabel)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize()
        }
        .accessibilityElement(children: .combine)
    }

    private var weekCard: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            header("hub.dashboard.week.title", systemImage: "chart.bar.fill", link: "hub.dashboard.habit.showStatistics", action: onShowStatistics)
            weekContent
            if isSideBySide { Spacer(minLength: 0) }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, maxHeight: isSideBySide ? .infinity : nil, alignment: .topLeading)
        .pickyHubCard()
    }

    @ViewBuilder private var weekContent: some View {
        switch statistics {
        case .idle, .loading:
            HStack(spacing: PickyHubTheme.Spacing.related) {
                ProgressView().controlSize(.small)
                Text("hub.stats.loading")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        case .failed(let message):
            PickyHubInlineStatus(tone: .error, message: message, actionTitle: "hub.common.retry", action: onRetryStatistics)
        case .loaded(let snapshot):
            if snapshot.records.isEmpty || week == nil {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text("hub.dashboard.work.empty.message")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    PickyHubTextLink(title: "hub.dashboard.work.empty.action", action: onShowQuickStart)
                }
            } else if let week {
                weekSummary(week)
            }
        }
    }

    private func weekSummary(_ week: PickyHubDashboardWeek) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(alignment: .bottom, spacing: PickyHubTheme.Spacing.group) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(week.total)")
                        .pickyFont(size: 28, weight: .semibold)
                        .monospacedDigit()
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text("hub.dashboard.week.caption")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                    if week.currentStreak > 1 {
                        Text(L10n.t("hub.dashboard.week.streak", week.currentStreak))
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(weekAccessibilityLabel(week)))
                Spacer(minLength: 0)
                PickyHubDashboardWeekBars(days: week.days)
            }
            if let badgeLine {
                Text(badgeLine)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
        }
    }

    private func weekAccessibilityLabel(_ week: PickyHubDashboardWeek) -> String {
        var parts = [L10n.t("hub.dashboard.week.caption"), L10n.t("hub.dashboard.week.accessibility", week.total)]
        if week.currentStreak > 1 { parts.append(L10n.t("hub.dashboard.week.streak", week.currentStreak)) }
        return parts.joined(separator: ", ")
    }
}

/// Seven bars, one per day of the current week. Days still ahead stay empty.
private struct PickyHubDashboardWeekBars: View {
    let days: [PickyHubDashboardWeek.Day]
    @Environment(\.locale) private var locale

    private static let maxBarHeight: CGFloat = 48

    var body: some View {
        let peak = max(1, days.map(\.count).max() ?? 1)
        HStack(alignment: .bottom, spacing: 6) {
            ForEach(days) { day in
                VStack(spacing: 4) {
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .fill(day.count > 0 ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.barTrack)
                        .frame(width: 14, height: max(4, Self.maxBarHeight * CGFloat(day.count) / CGFloat(peak)))
                    Text(weekday(day.date))
                        .pickyFont(size: 10, weight: day.isToday ? .semibold : .regular)
                        .foregroundColor(day.isToday ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                }
            }
        }
        .frame(height: Self.maxBarHeight + 18, alignment: .bottom)
        .accessibilityHidden(true)
    }

    private func weekday(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(locale: locale).weekday(.narrow))
    }
}

// MARK: - Web access

/// Shown only while web access is on, so the dashboard never advertises it.
struct PickyHubDashboardRemoteRow: View {
    @ObservedObject var controller: PickyRemoteAccessController
    let onManage: () -> Void

    var body: some View {
        if controller.settings.enabled {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                Image(systemName: "iphone.radiowaves.left.and.right")
                    .pickyFont(size: 15, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .frame(width: 30)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Circle().fill(statusColor).frame(width: 7, height: 7)
                            .accessibilityHidden(true)
                        Text(statusTitle)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    }
                    Text(L10n.t("hub.dashboard.remote.devices", controller.devices.count, controller.onlineDeviceCount))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
                PickyHubTextLink(title: "hub.dashboard.remote.manage", action: onManage)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .pickyHubCard()
            .padding(.top, PickyHubTheme.Layout.sectionSpacing)
        }
    }

    private var statusTitle: String {
        switch controller.gatewayState {
        case .running: L10n.t("hub.dashboard.remote.running")
        case .starting, .stopped: L10n.t("hub.dashboard.remote.starting")
        case .failed: L10n.t("hub.dashboard.remote.failed")
        }
    }

    private var statusColor: Color {
        switch controller.gatewayState {
        case .running: PickyHubTheme.Colors.success
        case .starting, .stopped: PickyHubTheme.Colors.muted
        case .failed: PickyHubTheme.Colors.danger
        }
    }
}

// MARK: - Getting started

struct PickyHubDashboardGettingStartedRow: View {
    let quickStartCount: Int
    let uninstalledPluginCount: Int
    @Binding var isExpanded: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button {
            withAnimation(reduceMotion ? nil : PickyHubTheme.Motion.page) { isExpanded.toggle() }
        } label: {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                Image(systemName: "bolt.fill")
                    .pickyFont(size: 15, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .frame(width: 30)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("hub.dashboard.gettingStarted.title")
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(detail)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.down")
                    .pickyFont(size: 12, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .rotationEffect(.degrees(isExpanded ? 180 : 0))
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .pickyHubCard()
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(isExpanded ? "hub.dashboard.gettingStarted.expanded" : "hub.dashboard.gettingStarted.collapsed"))
    }

    private var detail: String {
        let quickStarts = L10n.t("hub.dashboard.gettingStarted.quickStarts", quickStartCount)
        guard uninstalledPluginCount > 0 else { return quickStarts }
        return "\(quickStarts) · \(L10n.t("hub.dashboard.gettingStarted.plugins", uninstalledPluginCount))"
    }
}
