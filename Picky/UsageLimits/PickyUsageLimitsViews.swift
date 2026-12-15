//
//  PickyUsageLimitsViews.swift
//  Picky
//
//  Plan-limit surfaces: the Hub "Plan limits" cards (Statistics > AI usage)
//  and the compact section inside the HUD conversation-context popover.
//

import AppKit
import SwiftUI

struct PickyUsageProviderLogo: View {
    let provider: PickyUsageLimitsProviderID
    let size: CGFloat
    var color: Color

    var body: some View {
        Image(provider.logoAssetName)
            .renderingMode(.template)
            .resizable()
            .interpolation(.high)
            .aspectRatio(contentMode: .fit)
            .frame(width: size, height: size)
            .foregroundColor(color)
            .accessibilityHidden(true)
    }

    /// Claude keeps its brand orange in the Hub; ChatGPT follows the text color.
    static func hubColor(for provider: PickyUsageLimitsProviderID) -> Color {
        switch provider {
        case .anthropic: Color(hex: "#D97757")
        case .openaiCodex: PickyHubTheme.Colors.textPrimary
        }
    }
}

// MARK: - Hub

struct PickyHubUsageLimitsSection: View {
    @ObservedObject var store: PickyUsageLimitsStore
    /// Switches the account in use from a card. Its account list is not read here: the cards draw the
    /// snapshot's accounts, so the limits and the names always come from the same check.
    @StateObject private var accounts: PickyPiOAuthLoginController
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    init(store: PickyUsageLimitsStore, accountRunner: PickyPiOAuthLoginRunning, onAccountsChanged: @escaping @MainActor () -> Void = {}) {
        self.store = store
        _accounts = StateObject(wrappedValue: PickyPiOAuthLoginController(
            runner: accountRunner,
            onAccountsChanged: { [weak store] in
                store?.refresh()
                onAccountsChanged()
            }
        ))
    }

    var body: some View {
        let providers = store.providers
        if !providers.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    PickyHubSubsectionTitle(title: "usageLimits.title")
                    Spacer(minLength: PickyHubTheme.Spacing.related)
                    Picker("usageLimits.display", selection: Binding(
                        get: { store.displayMode },
                        set: { store.setDisplayMode($0) }
                    )) {
                        Text("usageLimits.display.remaining").tag(PickyUsageLimitDisplayMode.remaining)
                        Text("usageLimits.display.used").tag(PickyUsageLimitDisplayMode.used)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .controlSize(.small)
                    .fixedSize()
                    PickyHubTextLink(title: "hub.stats.refresh") { store.refresh() }
                        .disabled(store.isRefreshing)
                }
                let columns = Array(
                    repeating: GridItem(.flexible(), spacing: PickyHubTheme.Spacing.field, alignment: .top),
                    count: PickyHubGridPolicy.columnCount(for: contentWidth / fontScale, maximum: 2, spacing: PickyHubTheme.Spacing.field)
                )
                TimelineView(.everyMinute) { context in
                    LazyVGrid(columns: columns, alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                        ForEach(providers) { provider in
                            let login = provider.provider.loginProvider
                            PickyHubUsageLimitCard(
                                provider: provider,
                                now: context.date,
                                mode: store.displayMode,
                                refreshFailed: store.lastErrorMessage != nil,
                                isPinned: Binding(
                                    get: { store.isPinned(provider.provider) },
                                    set: { store.setPinned($0, for: provider.provider) }
                                ),
                                accounts: PickyUsageAccountsPresentation(
                                    accounts: store.snapshot?.accounts(of: provider.provider) ?? [],
                                    notice: accounts.notices[login],
                                    isSwitching: accounts.switchingAccountIDs[login] != nil,
                                    isRefreshing: store.isRefreshing
                                ),
                                onSwitch: { accounts.switchAccount(provider: login, accountID: $0) },
                                onSignInAgain: { accounts.signIn(provider: login, accountID: $0) }
                            )
                        }
                    }
                }
                Text(store.displayMode == .used ? "usageLimits.caption.used" : "usageLimits.caption")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, PickyHubTheme.Spacing.related)
                if providers.contains(where: { (store.snapshot?.accounts(of: $0.provider).count ?? 0) > 1 }) {
                    Text("usageLimits.accounts.caption")
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.top, PickyHubTheme.Spacing.group)
            // The switch needs the stored accounts the daemon knows, which the limits snapshot does not carry.
            .onAppear { accounts.refreshAll() }
        }
    }
}

struct PickyHubUsageLimitCard: View {
    let provider: PickyUsageLimitsProvider
    let now: Date
    let mode: PickyUsageLimitDisplayMode
    let refreshFailed: Bool
    @Binding var isPinned: Bool
    /// The provider's stored accounts. Empty for a daemon that keeps a single sign-in.
    var accounts = PickyUsageAccountsPresentation()
    var onSwitch: (String) -> Void = { _ in }
    var onSignInAgain: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 6) {
                header
                if let active = accounts.activeName { accountLine(active) }
            }
            if let notice = accounts.noticeLine {
                PickyHubInlineStatus(tone: notice.tone, message: notice.message)
            }
            PickyHubUsageLimitRow(title: "usageLimits.session", window: provider.session, kind: .session, now: now, mode: mode, dimmed: provider.isStale)
            PickyHubUsageLimitRow(title: "usageLimits.weekly", window: provider.weekly, kind: .weekly, now: now, mode: mode, dimmed: provider.isStale)
            ForEach(provider.models ?? []) { model in
                PickyHubUsageLimitRow(title: PickyL10nKey("usageLimits.model.weekly", argument: model.model), window: model.window, kind: .weekly, now: now, mode: mode, dimmed: provider.isStale)
            }
            if !accounts.others.isEmpty { otherAccounts }
            if provider.isStale {
                Text(provider.checkedAt == nil ? "usageLimits.error.unavailable" : "usageLimits.error.stale")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(provider.errorMessage ?? "")
            }
            Divider().overlay(PickyHubTheme.Colors.borderSoft)
            if let credits = provider.creditPresentation(refreshFailed: refreshFailed) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("usageLimits.credits.title")
                        Spacer(minLength: PickyHubTheme.Spacing.related)
                        Text(verbatim: credits.balanceText).monospacedDigit()
                    }
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(verbatim: credits.statusText)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
            resetsRow(title: "usageLimits.resets.title", resets: provider.resets)
            ForEach(provider.modelResets ?? []) { model in
                resetsRow(title: PickyL10nKey("usageLimits.model.resets", argument: model.model), resets: model.resets)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubUsageLinkButton(title: "usageLimits.link.status", url: provider.provider.statusURL)
                PickyHubUsageLinkButton(title: "usageLimits.link.dashboard", url: provider.provider.dashboardURL)
            }
            Toggle(isOn: $isPinned) {
                Text("usageLimits.menuBar.toggle")
                    .foregroundStyle(PickyHubTheme.Colors.textSecondary)
            }
            .toggleStyle(.pickyCheckbox(.hub))
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .pickyHubCard()
    }

    private var header: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            PickyUsageProviderLogo(provider: provider.provider, size: 18, color: PickyUsageProviderLogo.hubColor(for: provider.provider))
            Text(verbatim: provider.provider.displayName)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            if let plan = provider.plan {
                Text(verbatim: plan)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.badgeText)
                    .lineLimit(1)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Capsule().fill(PickyHubTheme.Colors.navHighlight))
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            Text(verbatim: PickyUsageLimitsPresentation.checkedText(provider, now: now))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: provider.isStale ? .medium : .regular)
                .foregroundColor(provider.isStale ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.textTertiary)
                .lineLimit(1)
        }
    }

    /// Which account the bars above belong to.
    private func accountLine(_ name: String) -> some View {
        HStack(spacing: 6) {
            Text(verbatim: name)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
            if !accounts.others.isEmpty {
                Text("settings.oauth.account.inUse")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .fixedSize()
            }
        }
    }

    private var otherAccounts: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("usageLimits.accounts.others")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .padding(.bottom, DS.Spacing.space1)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(accounts.others.enumerated()), id: \.element.id) { index, other in
                if index > 0 { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
                PickyHubUsageOtherAccountRow(
                    other: other,
                    now: now,
                    mode: mode,
                    isEnabled: !accounts.isSwitching,
                    onSwitch: { onSwitch(other.account.accountId) },
                    onSignInAgain: { onSignInAgain(other.account.accountId) }
                )
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowVertical)
        .padding(.top, PickyHubTheme.Spacing.rowVertical)
        .padding(.bottom, DS.Spacing.space1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous)
                .fill(PickyHubTheme.Colors.canvas)
        )
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous)
                .stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1)
        )
    }

    private func resetsRow(title: PickyL10nKey, resets: PickyUsageLimitResets?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Spacer(minLength: PickyHubTheme.Spacing.related)
            HStack(spacing: 6) {
                if let resets, resets.available > 0, let expiresAt = resets.nextExpiresAt {
                    Circle()
                        .fill(deadlineColor(PickyUsageResetDeadlineTone(expiresAt: expiresAt, now: now)))
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                }
                Text(verbatim: PickyUsageLimitsPresentation.resetsText(resets))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .monospacedDigit()
                    .foregroundColor((resets?.available ?? 0) > 0 ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
            }
            .help(resetsHelp(resets))
        }
        .accessibilityElement(children: .combine)
    }

    private func resetsHelp(_ resets: PickyUsageLimitResets?) -> String {
        guard let expiresAt = resets?.nextExpiresAt, (resets?.available ?? 0) > 0 else { return "" }
        return L10n.t("usageLimits.resets.expires", PickyUsageLimitsPresentation.durationText(until: expiresAt, now: now))
    }

    private func deadlineColor(_ tone: PickyUsageResetDeadlineTone) -> Color {
        switch tone {
        case .later: PickyHubTheme.Colors.action
        case .withinWeek: PickyHubTheme.Colors.warning
        case .within48Hours: PickyHubTheme.Colors.danger
        }
    }
}

/// One stored account that is not the one in use: what it has left, and the button that switches to it.
private struct PickyHubUsageOtherAccountRow: View {
    let other: PickyUsageAccountsPresentation.Other
    let now: Date
    let mode: PickyUsageLimitDisplayMode
    let isEnabled: Bool
    let onSwitch: () -> Void
    let onSignInAgain: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(spacing: 6) {
                    Text(verbatim: other.name)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if let plan = other.account.plan {
                        Text(verbatim: plan)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.badgeText)
                            .lineLimit(1)
                            .fixedSize()
                    }
                }
                detail
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            if other.account.needsLogin {
                PickyHubButton(title: "settings.oauth.account.signInAgain", role: .secondary, isEnabled: isEnabled, action: onSignInAgain)
            } else {
                PickyHubButton(title: "usageLimits.accounts.switch", role: other.isSuggested ? .primary : .secondary, isEnabled: isEnabled, action: onSwitch)
                    .accessibilityLabel(Text(verbatim: L10n.t("usageLimits.accounts.switch.accessibility", other.name)))
            }
        }
        .padding(.vertical, PickyHubTheme.Spacing.related)
    }

    @ViewBuilder
    private var detail: some View {
        let account = other.account
        if account.needsLogin {
            Text("usageLimits.accounts.needsLogin")
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.warning)
        } else if account.session == nil, account.weekly == nil {
            if account.errorMessage != nil {
                Text("usageLimits.accounts.unavailable")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .help(account.errorMessage ?? "")
            }
        } else {
            PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
                if account.session != nil {
                    PickyOAuthAccountMeter(title: "usageLimits.session", window: account.session, mode: mode, spelledOut: false)
                }
                if account.weekly != nil {
                    PickyOAuthAccountMeter(title: "usageLimits.weekly", window: account.weekly, mode: mode, spelledOut: false)
                }
                ForEach(account.models ?? []) { model in
                    PickyOAuthAccountMeter(title: PickyL10nKey("usageLimits.model.weekly", argument: model.model), window: model.window, mode: mode, spelledOut: false)
                }
            }
            // An account that is nearly out is only worth switching to once it resets.
            if PickyUsageLimitTone(window: account.session) == .danger {
                Text(verbatim: L10n.t("usageLimits.accounts.sessionReset", PickyUsageLimitsPresentation.resetText(account.session, now: now)))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
    }
}

struct PickyHubUsageLimitRow: View {
    let title: PickyL10nKey
    let window: PickyUsageLimitWindow?
    let kind: PickyUsageLimitWindowKind
    let now: Date
    let mode: PickyUsageLimitDisplayMode
    let dimmed: Bool

    var body: some View {
        let tone = PickyUsageLimitTone(window: window)
        // Stale values have no trustworthy pace against the current clock.
        let pace = dimmed ? nil : PickyUsageLimitPace(window: window, kind: kind, now: now)
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            PickyUsageLimitBar(
                fraction: window?.displayFraction(mode),
                fill: Self.barColor(tone),
                track: PickyHubTheme.Colors.barTrack,
                marker: PickyUsageLimitsPresentation.paceMarker(pace, mode: mode),
                markerColor: PickyHubTheme.Colors.textPrimary.opacity(0.55)
            )
                .frame(height: 6)
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: PickyUsageLimitsPresentation.valueText(window, mode: mode))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .monospacedDigit()
                    .foregroundColor(Self.textColor(tone))
                if let pace, pace.isAhead {
                    Text("usageLimits.pace.ahead")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.warning)
                        .lineLimit(1)
                        .help(PickyUsageLimitsPresentation.paceHelp(pace, mode: mode))
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Text(verbatim: PickyUsageLimitsPresentation.resetText(window, now: now))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
            }
        }
        .opacity(dimmed ? 0.55 : 1)
        .accessibilityElement(children: .combine)
    }

    static func barColor(_ tone: PickyUsageLimitTone) -> Color {
        switch tone {
        case .normal: PickyHubTheme.Colors.action
        case .warning: PickyHubTheme.Colors.warning
        case .danger: PickyHubTheme.Colors.danger
        case .unknown: PickyHubTheme.Colors.muted
        }
    }

    static func textColor(_ tone: PickyUsageLimitTone) -> Color {
        switch tone {
        case .normal: PickyHubTheme.Colors.textPrimary
        case .warning: PickyHubTheme.Colors.warning
        case .danger: PickyHubTheme.Colors.danger
        case .unknown: PickyHubTheme.Colors.textTertiary
        }
    }
}

struct PickyUsageLimitBar: View {
    /// Filled share in the current display mode; `nil` draws an empty track.
    let fraction: Double?
    let fill: Color
    let track: Color
    /// Even-pace share in the same mode, drawn as a thin tick across the bar.
    var marker: Double? = nil
    var markerColor: Color = .clear

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(track)
                if let fraction {
                    Capsule()
                        .fill(fill)
                        .frame(width: geometry.size.width * CGFloat(max(0, min(1, fraction))))
                }
                if let marker {
                    Rectangle()
                        .fill(markerColor)
                        .frame(width: 1.5, height: geometry.size.height + 6)
                        .offset(x: geometry.size.width * CGFloat(max(0, min(1, marker))) - 0.75)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

private struct PickyHubUsageLinkButton: View {
    let title: LocalizedStringKey
    let url: URL
    @State private var isHovering = false

    var body: some View {
        Button {
            NSWorkspace.shared.open(url)
        } label: {
            HStack(spacing: 4) {
                Text(title)
                Image(systemName: "arrow.up.right")
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .frame(maxWidth: .infinity, minHeight: 30)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isHovering ? PickyHubTheme.Colors.border : PickyHubTheme.Colors.navHighlight)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .onHover { isHovering = $0 }
        .help(url.absoluteString)
    }
}

// MARK: - HUD context popover

/// Plan limits for the provider the Pickle's model runs on. Hidden when that
/// provider is not a subscription Picky is signed in to.
struct PickyHUDUsageLimitsSection: View {
    @ObservedObject var store: PickyUsageLimitsStore
    let providerID: PickyUsageLimitsProviderID
    var onOpenHub: () -> Void

    var body: some View {
        if let provider = store.provider(providerID) {
            TimelineView(.everyMinute) { context in
                VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                    HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                        Text("usageLimits.title")
                            .font(PickyHUDTypography.labelSemibold)
                            .foregroundColor(DS.Colors.textPrimary)
                        Spacer(minLength: DS.Spacing.space1)
                        Text(verbatim: [provider.provider.displayName, provider.plan].compactMap { $0 }.joined(separator: " "))
                            .font(PickyHUDTypography.meta)
                            .foregroundColor(DS.Colors.textTertiary)
                            .lineLimit(1)
                    }
                    row("usageLimits.session", provider.session, mode: store.displayMode, now: context.date)
                    row("usageLimits.weekly", provider.weekly, mode: store.displayMode, now: context.date)
                    ForEach(provider.models ?? []) { model in
                        row(PickyL10nKey("usageLimits.model.weekly", argument: model.model), model.window, mode: store.displayMode, now: context.date)
                    }
                    resetsRow("usageLimits.resets.title", provider.resets)
                    ForEach(provider.modelResets ?? []) { model in
                        resetsRow(PickyL10nKey("usageLimits.model.resets", argument: model.model), model.resets)
                    }
                    if provider.isStale {
                        Text(provider.checkedAt == nil ? "usageLimits.error.unavailable" : "usageLimits.error.stale")
                            .font(PickyHUDTypography.meta)
                            .foregroundColor(DS.Colors.warningText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack {
                        Spacer(minLength: 0)
                        Button(action: onOpenHub) {
                            Text("usageLimits.openHub")
                                .font(PickyHUDTypography.statusSemibold)
                                .foregroundColor(DS.Colors.accentText)
                                .padding(.horizontal, DS.Spacing.space2)
                                .padding(.vertical, DS.Spacing.space1)
                                .contentShape(Capsule())
                        }
                        .buttonStyle(PickyHUDCompactChipButtonStyle())
                    }
                }
            }
        }
    }

    private func resetsRow(_ title: PickyL10nKey, _ resets: PickyUsageLimitResets?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(l10n: title)
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textSecondary)
            Spacer(minLength: DS.Spacing.space1)
            Text(verbatim: PickyUsageLimitsPresentation.resetsText(resets))
                .font(PickyHUDTypography.metaMonospacedSemibold)
                .foregroundColor(DS.Colors.textPrimary)
        }
        .accessibilityElement(children: .combine)
    }

    private func row(_ title: PickyL10nKey, _ window: PickyUsageLimitWindow?, mode: PickyUsageLimitDisplayMode, now: Date) -> some View {
        let tone = PickyUsageLimitTone(window: window)
        return VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline) {
                Text(l10n: title)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textSecondary)
                Spacer(minLength: DS.Spacing.space1)
                Text(verbatim: PickyUsageLimitsPresentation.valueText(window, mode: mode))
                    .font(PickyHUDTypography.metaMonospacedSemibold)
                    .foregroundColor(Self.textColor(tone))
            }
            PickyUsageLimitBar(fraction: window?.displayFraction(mode), fill: Self.barColor(tone), track: DS.Colors.surface2.opacity(0.85))
                .frame(height: DS.Spacing.space1)
            Text(verbatim: PickyUsageLimitsPresentation.resetText(window, now: now))
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
        }
        .accessibilityElement(children: .combine)
    }

    private static func barColor(_ tone: PickyUsageLimitTone) -> Color {
        switch tone {
        case .normal: DS.Colors.info
        case .warning: DS.Colors.warning
        case .danger: DS.Colors.destructive
        case .unknown: DS.Colors.textTertiary
        }
    }

    private static func textColor(_ tone: PickyUsageLimitTone) -> Color {
        switch tone {
        case .normal: DS.Colors.textPrimary
        case .warning: DS.Colors.warningText
        case .danger: DS.Colors.destructiveText
        case .unknown: DS.Colors.textTertiary
        }
    }
}

// MARK: - Environment

private struct PickyUsageLimitsStoreKey: EnvironmentKey {
    static let defaultValue: PickyUsageLimitsStore? = nil
}

extension EnvironmentValues {
    /// Optional so HUD previews, galleries, and tests render without plan limits.
    var pickyUsageLimitsStore: PickyUsageLimitsStore? {
        get { self[PickyUsageLimitsStoreKey.self] }
        set { self[PickyUsageLimitsStoreKey.self] = newValue }
    }
}
