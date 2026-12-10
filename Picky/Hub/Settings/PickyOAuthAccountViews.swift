//
//  PickyOAuthAccountViews.swift
//  Picky
//
//  Pieces the Settings account list and the Hub plan-limit cards share: how an
//  account's remaining limits are drawn in one line, and the bridge between the
//  sign-in provider ids and the plan-limit provider ids.
//

import SwiftUI

extension PickyPiOAuthLoginProvider {
    /// Nil for a provider whose plan limits Picky cannot read: Google reports no usage for the AI Ultra plan.
    var usageProvider: PickyUsageLimitsProviderID? {
        switch self {
        case .anthropic: .anthropic
        case .openAICodex: .openaiCodex
        case .googleAIUltra: nil
        }
    }
}

extension PickyUsageLimitsProviderID {
    var loginProvider: PickyPiOAuthLoginProvider {
        switch self {
        case .anthropic: .anthropic
        case .openaiCodex: .openAICodex
        }
    }
}

extension PickyUsageLimitsAccount {
    /// The session window is used up: the account cannot answer until it resets.
    var isSessionExhausted: Bool { session?.remainingPercent == 0 }
}

/// Rebuilds its content when plan limits change. The store is absent under unit tests and renders.
struct PickyUsageLimitsReader<Content: View>: View {
    @ObservedObject var store: PickyUsageLimitsStore
    @ViewBuilder let content: (PickyUsageLimitsSnapshot?, PickyUsageLimitDisplayMode) -> Content

    var body: some View {
        content(store.snapshot, store.displayMode)
    }
}

/// One limit window in a line: its name, a short bar, and the share left (or used).
struct PickyOAuthAccountMeter: View {
    let title: PickyL10nKey
    let window: PickyUsageLimitWindow?
    let mode: PickyUsageLimitDisplayMode
    /// The Settings list spells the share out ("62% left"); the narrower limit card shows the number.
    var spelledOut = true

    var body: some View {
        let tone = PickyUsageLimitTone(window: window)
        HStack(spacing: 6) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            PickyUsageLimitBar(
                fraction: window?.displayFraction(mode),
                fill: PickyHubUsageLimitRow.barColor(tone),
                track: PickyHubTheme.Colors.barTrack
            )
            .frame(width: spelledOut ? 48 : 36, height: 5)
            Text(verbatim: spelledOut
                ? PickyUsageLimitsPresentation.valueText(window, mode: mode)
                : PickyUsageLimitsPresentation.shortValueText(window, mode: mode))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .monospacedDigit()
                .foregroundColor(tone == .normal ? PickyHubTheme.Colors.textSecondary : PickyHubUsageLimitRow.textColor(tone))
        }
        .fixedSize()
        .accessibilityElement(children: .combine)
    }
}

/// The plan name beside an account ("Max 20x").
struct PickyOAuthPlanBadge: View {
    let plan: String

    var body: some View {
        Text(verbatim: plan)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.badgeText)
            .lineLimit(1)
            .padding(.horizontal, 7) // design-token-exception: badge inset sized to the 12pt caption, between space1 and space2
            .padding(.vertical, 2) // design-token-exception: keeps the badge no taller than the account name's line
            .background(Capsule().fill(PickyHubTheme.Colors.navHighlight))
            .fixedSize()
    }
}

/// The sentence the disconnect confirmation asks, for one stored account or for a provider's single sign-in.
struct PickyOAuthSignOutConfirmation: Equatable {
    let title: String
    let message: String

    init(target: PickyPiOAuthSignOutTarget?, accounts: [PickyPiOAuthAccount]) {
        guard let accountID = target?.accountID, let account = accounts.first(where: { $0.id == accountID }) else {
            title = L10n.t("settings.oauth.disconnect.confirmation.title")
            message = L10n.t("settings.oauth.disconnect.confirmation.message")
            return
        }
        title = L10n.t("settings.oauth.disconnect.confirmation.account.title", PickyPiOAuthLoginController.displayName(of: accountID, in: accounts))
        // Removing the account in use hands over to the next one; say so before it happens.
        message = account.active && accounts.count > 1
            ? L10n.t("settings.oauth.disconnect.confirmation.nextAccount")
            : L10n.t("settings.oauth.disconnect.confirmation.message")
    }
}
