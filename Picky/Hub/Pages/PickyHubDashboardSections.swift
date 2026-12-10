//
//  PickyHubDashboardSections.swift
//  Picky
//
//  Dashboard sections that summarize other Hub destinations: things waiting
//  on the user, the next scheduled runs, the medal highlight, and web access.
//  Each one links to the page it summarizes.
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

// MARK: - Coming up

struct PickyHubDashboardUpcomingCard: View {
    let upcoming: [PickyHubDashboardUpcomingRun]
    let now: Date
    let onShowCalendar: () -> Void
    @Environment(\.locale) private var locale

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: "calendar")
                    .pickyFont(size: 13, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .accessibilityHidden(true)
                Text("hub.dashboard.upcoming.title")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                PickyHubTextLink(title: "hub.dashboard.upcoming.showCalendar", action: onShowCalendar)
            }
            if upcoming.isEmpty {
                Text("hub.dashboard.upcoming.empty")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            } else {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: PickyHubTheme.Spacing.field, verticalSpacing: 10) {
                    ForEach(upcoming) { run in
                        row(run)
                    }
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .pickyHubCard()
    }

    private func row(_ run: PickyHubDashboardUpcomingRun) -> some View {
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
}

// MARK: - Medal highlight

/// The medal earned this week, or the badge closest to its next medal, drawn
/// with the same medal disc as the badges tab. Opens the badges tab.
struct PickyHubDashboardBadgeStrip: View {
    let board: PickyHubBadgeBoard
    let onOpen: () -> Void
    @Environment(\.pickyMainAgentName) private var mainAgentName
    @State private var isHovering = false

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                PickyHubMedalDisc(symbol: highlight.symbol, tier: highlight.tier, size: 44)
                    .padding(4)
                VStack(alignment: .leading, spacing: 4) {
                    Text(highlight.eyebrow)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        Text(highlight.name)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                        if let tier = highlight.chipTier {
                            Text(L10n.t("hub.dashboard.badge.tier", PickyHubBadgePresentation.tierName(tier)))
                                .pickyFont(size: 11, weight: .semibold)
                                .foregroundColor(PickyHubMedalStyle.label(tier))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(Capsule(style: .continuous).fill(PickyHubMedalStyle.tint(tier)))
                                .fixedSize()
                        }
                    }
                    if let rule = highlight.rule {
                        Text(rule)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if let progress = highlight.progress {
                    VStack(alignment: .trailing, spacing: 6) {
                        Text(progress.text)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                            .monospacedDigit()
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        Capsule(style: .continuous)
                            .fill(PickyHubTheme.Colors.barTrack)
                            .frame(width: 120, height: 6)
                            .overlay(alignment: .leading) {
                                Capsule(style: .continuous)
                                    .fill(PickyHubMedalStyle.fill(progress.tier))
                                    .frame(width: max(6, 120 * progress.fraction), height: 6)
                            }
                    }
                    .fixedSize()
                }
                Image(systemName: "chevron.right")
                    .pickyFont(size: 12, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.cardInset)
            .padding(.vertical, PickyHubTheme.Spacing.field)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
                .fill(PickyHubMedalStyle.tint(highlight.tier).opacity(0.55))
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
                .stroke(isHovering ? PickyHubTheme.Colors.action : PickyHubMedalStyle.fill(highlight.tier).opacity(0.45), lineWidth: 1)
        )
        .onHover { isHovering = $0 }
        .accessibilityElement(children: .combine)
        .accessibilityHint(Text("hub.dashboard.badge.open"))
    }

    private var highlight: PickyHubDashboardBadgeHighlight { PickyHubDashboardBadgeHighlight(board: board, mainAgentName: mainAgentName) }
}

struct PickyHubDashboardBadgeHighlight: Equatable {
    struct Progress: Equatable {
        let text: String
        let fraction: Double
        let tier: PickyHubBadgeTier
    }

    let symbol: String
    /// Medal color of the disc.
    let tier: PickyHubBadgeTier
    let eyebrow: String
    let name: String
    let chipTier: PickyHubBadgeTier?
    let rule: String?
    let progress: Progress?

    init(board: PickyHubBadgeBoard, mainAgentName: String) {
        if let recent = board.recentlyEarned, let tier = recent.tier {
            symbol = recent.track.systemImage
            self.tier = tier
            eyebrow = L10n.t("hub.dashboard.badge.recent")
            name = PickyHubBadgePresentation.name(recent.track, mainAgentName: mainAgentName)
            chipTier = tier
            rule = PickyHubBadgePresentation.rule(recent.track, tier: tier, mainAgentName: mainAgentName)
            progress = nil
        } else if let next = board.nextGoal, let tier = next.nextTier {
            symbol = next.track.systemImage
            self.tier = tier
            eyebrow = L10n.t("hub.dashboard.badge.next")
            name = PickyHubBadgePresentation.name(next.track, mainAgentName: mainAgentName)
            chipTier = tier
            rule = PickyHubBadgePresentation.rule(next.track, tier: tier, mainAgentName: mainAgentName)
            progress = Progress(
                text: PickyHubBadgePresentation.progress(next, toward: tier),
                fraction: next.fraction,
                tier: tier
            )
        } else {
            symbol = "trophy.fill"
            tier = .gold
            eyebrow = L10n.t("hub.dashboard.badge.recent")
            name = L10n.t("hub.stats.badges.allEarned")
            chipTier = nil
            rule = nil
            progress = nil
        }
    }
}

// MARK: - Remote access

/// Shown only while remote access runs (the web or a messenger), so the dashboard never advertises it.
struct PickyHubDashboardRemoteRow: View {
    @ObservedObject var controller: PickyRemoteAccessController
    let onManage: () -> Void

    var body: some View {
        if controller.settings.needsGateway {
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
                    Text(detail)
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

    /// Paired devices for the web, and whether Telegram is on: what the page below holds.
    private var detail: String {
        var parts: [String] = []
        if controller.settings.enabled {
            parts.append(L10n.t("hub.dashboard.remote.devices", controller.devices.count, controller.onlineDeviceCount))
        }
        if controller.settings.telegram.enabled {
            parts.append(L10n.t("hub.dashboard.remote.telegram"))
        }
        return parts.joined(separator: " · ")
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
