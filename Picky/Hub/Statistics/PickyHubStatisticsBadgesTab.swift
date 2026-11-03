//
//  PickyHubStatisticsBadgesTab.swift
//  Picky
//
//  배지 tab. Each badge has bronze, silver, and gold medals. Pickle badges
//  derive from the whole snapshot, so the page filter never hides one; Picky
//  badges come from the local activity ledger. The statistics store also
//  remembers earned medals, so a medal stays earned when later history no
//  longer proves it.
//

import SwiftUI

struct PickyHubStatisticsBadgesTab: View {
    let snapshot: PickyHubStatisticsSnapshot
    @EnvironmentObject private var statisticsStore: PickyHubStatisticsStore
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        let board = PickyHubBadgePolicy.board(
            snapshot: snapshot,
            activity: statisticsStore.activity,
            earned: statisticsStore.earnedMedals
        )
        let columnCount = contentWidth / fontScale >= 640 ? 4 : (contentWidth / fontScale >= 420 ? 3 : 2)
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubBadgeBanner(board: board)
            ForEach(PickyHubBadgeSection.allCases, id: \.self) { section in
                let badges = board.badges(in: section)
                PickyHubBadgeSectionHeader(section: section, badges: badges)
                LazyVGrid(
                    columns: Array(repeating: GridItem(.flexible(), spacing: PickyHubTheme.Spacing.field, alignment: .top), count: columnCount),
                    spacing: PickyHubTheme.Spacing.field
                ) {
                    ForEach(badges) { PickyHubBadgeTile(badge: $0, isNew: board.isRecent($0, now: Date())) }
                }
            }
        }
    }
}

// MARK: - Medal style

/// Hub-local medal colors. Each medal is a metal disc with a diagonal sheen;
/// bronze stays subtle, silver and gold catch more light.
enum PickyHubMedalStyle {
    private static func color(_ light: String, _ dark: String) -> Color {
        Color(light: Color(hex: light), dark: Color(hex: dark))
    }

    /// Flat medal color for bars, pips, and borders.
    static func fill(_ tier: PickyHubBadgeTier?) -> Color {
        switch tier {
        case nil: PickyHubTheme.Colors.barTrack
        case .bronze: color("#8A5530", "#9C6239")
        case .silver: color("#A3AEBB", "#C2CCD7")
        case .gold: color("#F2C200", "#FFD21F")
        }
    }

    static func sheen(_ tier: PickyHubBadgeTier) -> [Gradient.Stop] {
        switch tier {
        case .bronze: [
            .init(color: color("#764727", "#865230"), location: 0),
            .init(color: color("#A8714A", "#B57E55"), location: 0.4),
            .init(color: color("#8A5530", "#9C6239"), location: 0.62),
            .init(color: color("#6C4024", "#7B4A2C"), location: 1)]
        case .silver: [
            .init(color: color("#8B97A5", "#9EA9B6"), location: 0),
            .init(color: color("#F4F7FA", "#FFFFFF"), location: 0.38),
            .init(color: color("#B4BEC9", "#CDD5DE"), location: 0.62),
            .init(color: color("#8592A1", "#98A4B2"), location: 1)]
        case .gold: [
            .init(color: color("#D9A600", "#E8B400"), location: 0),
            .init(color: color("#FFF2A6", "#FFF6BF"), location: 0.38),
            .init(color: color("#F2C200", "#FFD21F"), location: 0.62),
            .init(color: color("#C99400", "#DDA800"), location: 1)]
        }
    }

    static func tint(_ tier: PickyHubBadgeTier?) -> Color {
        switch tier {
        case nil: PickyHubTheme.Colors.barTrack
        case .bronze: color("#F1E5DA", "#2C1F16")
        case .silver: color("#EEF1F4", "#2A2F35")
        case .gold: color("#FFF6C7", "#3A3210")
        }
    }

    /// Text-grade medal color, darker than the fill in light appearance.
    static func label(_ tier: PickyHubBadgeTier?) -> Color {
        switch tier {
        case nil: PickyHubTheme.Colors.textTertiary
        case .bronze: color("#6E4220", "#C98A5C")
        case .silver: color("#5E6873", "#C3CBD4")
        case .gold: color("#8A6D00", "#FFD84A")
        }
    }

    static func glyph(_ tier: PickyHubBadgeTier?) -> Color {
        switch tier {
        case nil: PickyHubTheme.Colors.textTertiary
        case .bronze: .white
        case .silver, .gold: Color(hex: "#1E1A12")
        }
    }
}

struct PickyHubMedalDisc: View {
    let symbol: String
    let tier: PickyHubBadgeTier?
    var size: CGFloat = 56

    var body: some View {
        Text(Image(systemName: symbol))
            .pickyFont(size: size * 0.43, weight: .semibold)
            .foregroundColor(PickyHubMedalStyle.glyph(tier))
            .frame(width: size, height: size)
            .background {
                if let tier {
                    Circle().fill(LinearGradient(stops: PickyHubMedalStyle.sheen(tier), startPoint: .topLeading, endPoint: .bottomTrailing))
                } else {
                    Circle().fill(PickyHubMedalStyle.fill(nil))
                }
            }
            .overlay(Circle().stroke(tier == nil ? .clear : PickyHubMedalStyle.fill(tier).opacity(0.35), lineWidth: 4).padding(-4))
            .accessibilityHidden(true)
    }
}

/// One pip per medal, filled up to the current one.
private struct PickyHubTierPips: View {
    let tier: PickyHubBadgeTier?

    var body: some View {
        HStack(spacing: 4) {
            ForEach(PickyHubBadgeTier.allCases, id: \.self) { pip in
                Capsule(style: .continuous)
                    .fill(tier.map { pip <= $0 } == true ? PickyHubMedalStyle.fill(pip) : PickyHubTheme.Colors.barTrack)
                    .frame(width: 14, height: 4)
            }
        }
        .accessibilityHidden(true)
    }
}

private struct PickyHubTierChip: View {
    let tier: PickyHubBadgeTier?
    let text: String

    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: 11, weight: .semibold)
            .monospacedDigit()
            .foregroundColor(PickyHubMedalStyle.label(tier))
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Capsule(style: .continuous).fill(PickyHubMedalStyle.tint(tier)))
            .fixedSize()
    }
}

// MARK: - Banner and sections

private struct PickyHubBadgeBanner: View {
    @Environment(\.pickyMainAgentName) private var mainAgentName
    let board: PickyHubBadgeBoard

    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.field) {
            PickyHubMedalDisc(
                symbol: highlighted?.track.systemImage ?? "trophy.fill",
                tier: highlighted.map(bannerTier) ?? .gold,
                size: 40
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            VStack(alignment: .trailing, spacing: 4) {
                Text(L10n.t("hub.stats.badges.medalCount", board.possibleMedalCount, board.medalCount))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                HStack(spacing: 6) {
                    ForEach(PickyHubBadgeTier.allCases.reversed(), id: \.self) { tier in
                        PickyHubTierChip(
                            tier: tier,
                            text: L10n.t("hub.stats.badges.tierCount", PickyHubBadgePresentation.tierName(tier), board.badgeCount(at: tier))
                        )
                    }
                }
            }
            .fixedSize()
        }
        .padding(PickyHubTheme.Spacing.field)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous).fill(PickyHubTheme.Colors.actionTint))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous).stroke(PickyHubTheme.Colors.action.opacity(0.35), lineWidth: 1))
        .accessibilityElement(children: .combine)
        .pickyHubSelectableText()
    }

    private var highlighted: PickyHubBadge? { board.recentlyEarned ?? board.nextGoal }

    /// A new medal shows the medal earned; a goal shows the medal it leads to.
    private func bannerTier(_ badge: PickyHubBadge) -> PickyHubBadgeTier? {
        board.recentlyEarned == badge ? badge.tier : badge.nextTier
    }

    private var title: String {
        if let recent = board.recentlyEarned, let tier = recent.tier {
            return L10n.t("hub.stats.badges.recentMedal", PickyHubBadgePresentation.name(recent.track, tier: tier, mainAgentName: mainAgentName))
        }
        if let next = board.nextGoal, let tier = next.nextTier {
            return L10n.t("hub.stats.badges.next.title", PickyHubBadgePresentation.name(next.track, tier: tier, mainAgentName: mainAgentName))
        }
        return L10n.t("hub.stats.badges.allEarned")
    }

    private var detail: String? {
        guard let next = board.nextGoal, let tier = next.nextTier else { return nil }
        let progress = PickyHubBadgePresentation.progress(next, toward: tier)
        if board.recentlyEarned != nil {
            return L10n.t("hub.stats.badges.next.detail", PickyHubBadgePresentation.name(next.track, tier: tier, mainAgentName: mainAgentName), progress)
        }
        return "\(PickyHubBadgePresentation.rule(next.track, tier: tier, mainAgentName: mainAgentName)) · \(progress)"
    }
}

private struct PickyHubBadgeSectionHeader: View {
    @Environment(\.pickyMainAgentName) private var mainAgentName
    let section: PickyHubBadgeSection
    let badges: [PickyHubBadge]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: section == .picky ? mainAgentName : L10n.t("common.pickle"))
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Text(L10n.t(
                    "hub.stats.badges.medalCount",
                    badges.count * PickyHubBadgeTier.allCases.count,
                    badges.reduce(0) { $0 + $1.medalCount }
                ))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            if section == .picky {
                Text(L10n.t("hub.stats.badges.pickyNote", mainAgentName))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.top, DS.Spacing.space2)
    }
}

// MARK: - Tile and detail

private struct PickyHubBadgeTile: View {
    @Environment(\.pickyMainAgentName) private var mainAgentName
    let badge: PickyHubBadge
    let isNew: Bool
    @Environment(\.locale) private var locale
    @State private var showsDetail = false

    var body: some View {
        Button { showsDetail = true } label: { content }
            .buttonStyle(.plain)
            .help(L10n.t("hub.stats.badge.showTiers"))
            .pickyInstantPopover(isPresented: $showsDetail, arrowEdge: .bottom) {
                PickyHubBadgeDetail(badge: badge)
            }
    }

    private var content: some View {
        VStack(spacing: PickyHubTheme.Spacing.related) {
            PickyHubMedalDisc(symbol: badge.track.systemImage, tier: badge.tier)
                .overlay(alignment: .topTrailing) {
                    if isNew {
                        Text(L10n.t("hub.stats.badge.new"))
                            .pickyFont(size: 10, weight: .bold)
                            .foregroundColor(PickyHubTheme.Colors.textOnAction)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Capsule().fill(PickyHubTheme.Colors.action))
                            .fixedSize()
                            .offset(x: 18, y: -4)
                    }
                }
                .padding(.top, DS.Spacing.space1)
            Text(verbatim: PickyHubBadgePresentation.name(badge.track, mainAgentName: mainAgentName))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(badge.tier == nil ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
                .multilineTextAlignment(.center)
            PickyHubTierPips(tier: badge.tier)
            Text(verbatim: PickyHubBadgePresentation.rule(badge.track, tier: badge.nextTier ?? .gold, mainAgentName: mainAgentName))
                .pickyFont(size: 11, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let next = badge.nextTier {
                VStack(spacing: DS.Spacing.space1) {
                    PickyHubProgressBar(fraction: badge.fraction, color: PickyHubMedalStyle.fill(next), height: 5)
                    Text(verbatim: L10n.t(
                        "hub.stats.badge.toNext",
                        PickyHubBadgePresentation.tierName(next),
                        PickyHubBadgePresentation.progress(badge, toward: next)
                    ))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            } else if let earnedAt = badge.tierEarnedAt {
                Text(verbatim: L10n.t(
                    "hub.stats.badge.topTier",
                    PickyHubBadgePresentation.tierName(.gold),
                    PickyHubBadgePresentation.shortDate(earnedAt, locale: locale)
                ))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubMedalStyle.label(.gold))
            }
        }
        .padding(PickyHubTheme.Spacing.field)
        .frame(maxWidth: .infinity, minHeight: 196)
        .pickyHubCard(
            fill: badge.tier == .gold ? PickyHubMedalStyle.tint(.gold) : PickyHubTheme.Colors.surface,
            border: badge.tier == .gold ? PickyHubMedalStyle.fill(.gold).opacity(0.45) : PickyHubTheme.Colors.border
        )
        .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(PickyHubBadgePresentation.accessibilityLabel(badge, mainAgentName: mainAgentName))
    }
}

/// Every medal of one badge: its requirement and when it was earned.
struct PickyHubBadgeDetail: View {
    @Environment(\.pickyMainAgentName) private var mainAgentName
    let badge: PickyHubBadge
    @Environment(\.locale) private var locale

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                PickyHubMedalDisc(symbol: badge.track.systemImage, tier: badge.tier, size: 48)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: PickyHubBadgePresentation.name(badge.track, mainAgentName: mainAgentName))
                        .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    PickyHubTierChip(
                        tier: badge.tier,
                        text: badge.tier.map { L10n.t("hub.stats.badge.current", PickyHubBadgePresentation.tierName($0)) }
                            ?? L10n.t("hub.stats.badge.noMedal")
                    )
                }
            }
            VStack(spacing: 0) {
                ForEach(PickyHubBadgeTier.allCases, id: \.self) { tier in
                    row(tier)
                    if tier != .gold { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
                }
            }
            if let next = badge.nextTier {
                PickyHubProgressBar(fraction: badge.fraction, color: PickyHubMedalStyle.fill(next), height: 6)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(width: 400)
        .pickyHubSelectableText()
    }

    private func row(_ tier: PickyHubBadgeTier) -> some View {
        let earnedAt = badge.earned[tier]
        return HStack(spacing: PickyHubTheme.Spacing.related) {
            Circle()
                .fill(earnedAt == nil ? PickyHubTheme.Colors.barTrack : PickyHubMedalStyle.fill(tier))
                .frame(width: 18, height: 18)
                .overlay(
                    Text(Image(systemName: earnedAt == nil ? "lock.fill" : "checkmark"))
                        .pickyFont(size: 9, weight: .bold)
                        .foregroundColor(earnedAt == nil ? PickyHubTheme.Colors.textTertiary : PickyHubMedalStyle.glyph(tier))
                )
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: PickyHubBadgePresentation.tierName(tier))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(earnedAt == nil ? PickyHubTheme.Colors.textSecondary : PickyHubMedalStyle.label(tier))
                Text(verbatim: PickyHubBadgePresentation.rule(badge.track, tier: tier, mainAgentName: mainAgentName))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            Text(verbatim: status(tier, earnedAt: earnedAt))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .monospacedDigit()
                .foregroundColor(earnedAt == nil ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textSecondary)
        }
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .accessibilityElement(children: .combine)
    }

    private func status(_ tier: PickyHubBadgeTier, earnedAt: Date?) -> String {
        if let earnedAt { return PickyHubBadgePresentation.earnedDescription(earnedAt, locale: locale) }
        return tier == badge.nextTier ? PickyHubBadgePresentation.progress(badge, toward: tier) : "—"
    }
}

// MARK: - Presentation

enum PickyHubBadgePresentation {
    /// Every badge string gets the main agent's name. Names take it as their only argument; rules take it after the
    /// target (`%2$@`), so a rule without a name still reads the target first. Strings that do not name it ignore it.
    static func name(_ track: PickyHubBadgeTrack, mainAgentName: String) -> String {
        L10n.t("hub.stats.badge.\(track.rawValue).name", mainAgentName)
    }

    static func name(_ track: PickyHubBadgeTrack, tier: PickyHubBadgeTier, mainAgentName: String) -> String {
        L10n.t("hub.stats.badge.nameWithTier", name(track, mainAgentName: mainAgentName), tierName(tier))
    }

    static func tierName(_ tier: PickyHubBadgeTier) -> String {
        switch tier {
        case .bronze: L10n.t("hub.stats.badge.tier.bronze")
        case .silver: L10n.t("hub.stats.badge.tier.silver")
        case .gold: L10n.t("hub.stats.badge.tier.gold")
        }
    }

    static func rule(_ track: PickyHubBadgeTrack, tier: PickyHubBadgeTier, mainAgentName: String) -> String {
        let key = "hub.stats.badge.\(track.rawValue).rule"
        if track == .tokens { return L10n.t(key, PickyHubTokenFormatter.string(track.target(tier)), mainAgentName) }
        return L10n.t(key, track.target(tier), mainAgentName)
    }

    static func progress(_ badge: PickyHubBadge, toward tier: PickyHubBadgeTier) -> String {
        let target = badge.track.target(tier)
        if badge.track == .tokens {
            return "\(PickyHubTokenFormatter.string(badge.progress)) / \(PickyHubTokenFormatter.string(target))"
        }
        return "\(badge.progress) / \(target)"
    }

    static func accessibilityLabel(_ badge: PickyHubBadge, mainAgentName: String) -> String {
        let medal = badge.tier.map { L10n.t("hub.stats.badge.a11y.medal", tierName($0)) } ?? L10n.t("hub.stats.badge.noMedal")
        var parts = [name(badge.track, mainAgentName: mainAgentName), medal]
        if let next = badge.nextTier {
            parts.append(L10n.t("hub.stats.badge.toNext", tierName(next), progress(badge, toward: next)))
        }
        return parts.joined(separator: ", ")
    }

    static func shortDate(_ date: Date, locale: Locale, now: Date = Date()) -> String {
        if Calendar.current.isDate(date, inSameDayAs: now) { return L10n.t("hub.stats.badge.today") }
        return date.formatted(.dateTime.month().day().locale(locale))
    }

    static func earnedDescription(_ date: Date, locale: Locale, now: Date = Date()) -> String {
        if Calendar.current.isDate(date, inSameDayAs: now) { return L10n.t("hub.stats.badges.earnedToday") }
        return L10n.t("hub.stats.badges.earned", date.formatted(.dateTime.month().day().locale(locale)))
    }
}
