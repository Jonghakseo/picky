//
//  PickySettingsOAuthProviderRow.swift
//  Picky
//
//  Contents of one Settings > Connected accounts block: the provider, its
//  stored accounts with the one in use, the sign-in methods, and the device
//  code panel shown while a code sign-in is in flight. The surrounding card
//  chrome and the disconnect confirmation stay with the settings section that
//  owns the list.
//

import AppKit
import SwiftUI

struct PickySettingsOAuthProviderRow: View {
    @ObservedObject var controller: PickyPiOAuthLoginController
    let provider: PickyPiOAuthLoginProvider
    /// Plan limits per account, when the app has them.
    var usage: PickyUsageLimitsSnapshot? = nil
    var usageMode: PickyUsageLimitDisplayMode = .remaining

    @State private var didCopyCode = false
    @State private var copyFeedbackGeneration = 0
    @State private var renamingAccountID: String?
    @State private var renameDraft = ""

    var body: some View {
        let status = controller.status(for: provider)
        let accounts = controller.accounts(for: provider)
        let deviceCode: PickyPiOAuthDeviceCode? = {
            if case .signingIn = status { return controller.deviceCodes[provider] }
            return nil
        }()
        let failure: String? = {
            if case .failed(let message) = status { return message }
            return nil
        }()
        let notices = noticeLines(status: status, accounts: accounts)
        let planNotes = PickyOAuthProviderPlanNote.notes(for: provider)
        let hasDetails = deviceCode != nil || failure != nil || !notices.isEmpty || !planNotes.isEmpty
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsRow(
                titleText: Text(L10n.t(provider.titleKey)),
                detailText: Text(L10n.t(provider.subtitleKey)),
                controlMaxWidth: 420,
                showsDivider: !hasDetails && accounts.isEmpty
            ) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    if accounts.isEmpty || isBusy(status) { statusText(status) }
                    actions(status, hasAccounts: !accounts.isEmpty)
                }
            }
            if hasDetails {
                PickyHubSettingsRowContent(showsDivider: accounts.isEmpty) {
                    ForEach(planNotes) { note in
                        PickyHubInlineStatus(
                            tone: .neutral,
                            message: L10n.t(note.messageKey),
                            actionTitle: note.link.map { PickyL10nKey($0.titleKey) },
                            action: note.link.map { link in { NSWorkspace.shared.open(link.url) } }
                        )
                    }
                    ForEach(Array(notices.enumerated()), id: \.offset) { _, notice in
                        PickyHubInlineStatus(tone: notice.tone, message: notice.message)
                    }
                    if let deviceCode {
                        deviceCodePanel(deviceCode)
                    }
                    if let failure {
                        Text(failure)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.danger)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                    }
                }
            }
            if !accounts.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(accounts) { account in
                        accountRow(account, in: accounts, isBusy: isBusy(status))
                    }
                }
                .padding(.bottom, PickyHubTheme.Spacing.related)
                .overlay(alignment: .bottom) { PickyHubSettingsRowDivider() }
            }
        }
        .alert(
            L10n.t("settings.oauth.account.rename.title"),
            isPresented: Binding(get: { renamingAccountID != nil }, set: { if !$0 { renamingAccountID = nil } })
        ) {
            TextField(renamePlaceholder(in: accounts), text: $renameDraft)
            Button(L10n.t("settings.oauth.cancel"), role: .cancel) { renamingAccountID = nil }
            Button(L10n.t("settings.oauth.account.rename.save")) {
                if let accountID = renamingAccountID {
                    controller.renameAccount(provider: provider, accountID: accountID, name: renameDraft)
                }
                renamingAccountID = nil
            }
        } message: {
            Text(L10n.t("settings.oauth.account.rename.message"))
        }
    }

    // MARK: - Accounts

    private func accountRow(_ account: PickyPiOAuthAccount, in accounts: [PickyPiOAuthAccount], isBusy: Bool) -> some View {
        let limits = provider.usageProvider.flatMap { usage?.account(account.id, of: $0) }
        let name = PickyPiOAuthLoginController.displayName(of: account.id, in: accounts)
        let presentation = PickyOAuthAccountRowPresentation(
            account: account,
            limits: limits,
            readsLimits: provider.usageProvider != nil,
            accountCount: accounts.count,
            isSwitching: controller.switchingAccountIDs[provider] != nil,
            isBusy: isBusy
        )
        return HStack(alignment: .center, spacing: PickyHubTheme.Spacing.rowVertical) {
            Button {
                // Hit testing is off for a row that cannot be chosen; the keyboard and VoiceOver still reach it.
                guard presentation.canSwitch else { return }
                controller.switchAccount(provider: provider, accountID: account.id)
            } label: {
                HStack(alignment: .center, spacing: PickyHubTheme.Spacing.rowVertical) {
                    if presentation.showsChoice {
                        choiceMark(isActive: account.active)
                            .opacity(presentation.canSwitch || account.active ? 1 : PickyHubTheme.Control.disabledOpacity)
                    }
                    VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                        HStack(spacing: PickyHubTheme.Spacing.related) {
                            Text(verbatim: name)
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            if let plan = limits?.plan { PickyOAuthPlanBadge(plan: plan) }
                            if presentation.showsInUse {
                                Text(l10n: "settings.oauth.account.inUse")
                                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                                    .foregroundColor(PickyHubTheme.Colors.action)
                                    .fixedSize()
                            }
                        }
                        accountDetail(limits)
                    }
                    Spacer(minLength: PickyHubTheme.Spacing.related)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            // Not `.disabled`: that greys out the account in use, which is the row the user reads first.
            .allowsHitTesting(presentation.canSwitch)
            .accessibilityLabel(Text(verbatim: L10n.t("settings.oauth.account.use.accessibility", name)))
            .accessibilityAddTraits(account.active ? .isSelected : [])

            if presentation.showsSignInAgain {
                PickyHubButton(title: "settings.oauth.account.signInAgain", role: .secondary, isEnabled: !isBusy) {
                    controller.signIn(provider: provider, accountID: account.id)
                }
            }
            PickyHubEllipsisMenu(title: L10n.t("settings.oauth.account.options")) {
                Button(L10n.t("settings.oauth.account.rename")) {
                    renameDraft = account.name ?? ""
                    renamingAccountID = account.id
                }
                Button(L10n.t("settings.oauth.account.signInAgain")) {
                    controller.signIn(provider: provider, accountID: account.id)
                }
                .disabled(isBusy)
                Divider()
                Button(L10n.t("settings.oauth.disconnect"), role: .destructive) {
                    controller.requestSignOut(provider: provider, accountID: account.id)
                }
                .disabled(isBusy)
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.related)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(presentation.showsInUse ? PickyHubTheme.Colors.actionTint : Color.clear)
                .padding(.horizontal, PickyHubTheme.Spacing.related)
        )
    }

    private func choiceMark(isActive: Bool) -> some View {
        ZStack {
            Circle()
                .stroke(isActive ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1.5)
            if isActive {
                Circle().fill(PickyHubTheme.Colors.action).padding(DS.Spacing.space1)
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func accountDetail(_ limits: PickyUsageLimitsAccount?) -> some View {
        if let limits, limits.needsLogin {
            Text(l10n: "settings.oauth.account.needsLogin")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.warning)
                .fixedSize(horizontal: false, vertical: true)
        } else if let limits, limits.session != nil || limits.weekly != nil {
            PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.rowVertical) {
                if limits.session != nil {
                    PickyOAuthAccountMeter(title: "usageLimits.session", window: limits.session, mode: usageMode)
                }
                if limits.weekly != nil {
                    PickyOAuthAccountMeter(title: "usageLimits.weekly", window: limits.weekly, mode: usageMode)
                }
                ForEach(limits.models ?? []) { model in
                    PickyOAuthAccountMeter(title: PickyL10nKey("usageLimits.model.weekly", argument: model.model), window: model.window, mode: usageMode)
                }
                if limits.isSessionExhausted {
                    Text(verbatim: PickyUsageLimitsPresentation.resetText(limits.session, now: Date()))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize()
                }
            }
        }
    }

    private func renamePlaceholder(in accounts: [PickyPiOAuthAccount]) -> String {
        guard let accountID = renamingAccountID, let index = accounts.firstIndex(where: { $0.id == accountID }) else { return "" }
        return accounts[index].label ?? L10n.t("settings.oauth.account.numbered", index + 1)
    }

    /// What the last action did, and what the user should know before the next one.
    private func noticeLines(
        status: PickyPiOAuthLoginStatus,
        accounts: [PickyPiOAuthAccount]
    ) -> [(tone: PickyHubInlineStatusTone, message: String)] {
        var lines: [(tone: PickyHubInlineStatusTone, message: String)] = []
        if case .signingIn = status, !accounts.isEmpty, controller.inFlightMethods[provider] != .deviceCode {
            lines.append((.neutral, L10n.t("settings.oauth.account.browserHint")))
        }
        switch controller.notices[provider] {
        case .switched(let name): lines.append((.success, L10n.t("settings.oauth.account.switched", name)))
        case .alreadyConnected(let name): lines.append((.neutral, L10n.t("settings.oauth.account.alreadyConnected", name)))
        case .failed(let message): lines.append((.error, message))
        case nil: break
        }
        let limits = provider.usageProvider.flatMap { usage?.accounts(of: $0) } ?? []
        if accounts.count > 1, limits.first(where: { $0.active })?.isSessionExhausted == true {
            lines.append((.warning, L10n.t("settings.oauth.account.limitReached")))
        }
        return lines
    }

    // MARK: - Provider actions

    @ViewBuilder
    private func actions(_ status: PickyPiOAuthLoginStatus, hasAccounts: Bool) -> some View {
        if case .signingIn = status {
            PickyHubButton(title: "settings.oauth.cancel", role: .secondary) {
                controller.cancel(provider: provider)
            }
        } else if hasAccounts {
            if provider.supportedLoginMethods.contains(.deviceCode) {
                PickyHubButton(title: "settings.oauth.account.addWithCode", role: .secondary, isEnabled: !isBusy(status)) {
                    controller.signIn(provider: provider, method: .deviceCode)
                }
            }
            PickyHubButton(title: "settings.oauth.account.add", role: .secondary, systemImage: "plus", isEnabled: !isBusy(status)) {
                controller.signIn(provider: provider)
            }
        } else if case .configured = status {
            // A sign-in Picky does not list as an account: an API key, or a daemon that keeps a single one.
            PickyHubButton(title: "settings.oauth.reconnect", role: .secondary) {
                controller.signIn(provider: provider)
            }
            PickyHubButton(title: "settings.oauth.disconnect", role: .secondary) {
                controller.requestSignOut(provider: provider)
            }
        } else {
            if provider.supportedLoginMethods.contains(.deviceCode) {
                PickyHubButton(title: "settings.oauth.signInWithCode", role: .secondary, isEnabled: !isBusy(status)) {
                    controller.signIn(provider: provider, method: .deviceCode)
                }
            }
            PickyHubButton(title: "settings.oauth.signIn", role: .primary, isEnabled: !isBusy(status)) {
                controller.signIn(provider: provider)
            }
        }
    }

    private func deviceCodePanel(_ deviceCode: PickyPiOAuthDeviceCode) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(l10n: "settings.oauth.deviceCode.instructions")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            Text(deviceCode.userCode)
                .pickyFont(size: 18, weight: .semibold, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .pickyHubSelectableText()
                .accessibilityLabel(L10n.t("settings.oauth.deviceCode.accessibility", deviceCode.userCode))

            Text(deviceCode.verificationURL.absoluteString)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .pickyHubSelectableText()

            HStack(spacing: 8) {
                Button(action: { copyCode(deviceCode.userCode) }) {
                    Label(
                        didCopyCode ? "settings.oauth.deviceCode.copied" : "settings.oauth.deviceCode.copy",
                        systemImage: didCopyCode ? "checkmark" : "doc.on.doc"
                    )
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(didCopyCode ? PickyHubTheme.Colors.success : PickyHubTheme.Colors.textSecondary)
                    .padding(.horizontal, DS.Spacing.space3)
                    .padding(.vertical, DS.Spacing.space2)
                }
                .buttonStyle(.plain)
                .hoverAffordance()

                Button(action: { NSWorkspace.shared.open(deviceCode.verificationURL) }) {
                    Label(L10n.t("settings.oauth.deviceCode.openPage"), systemImage: "arrow.up.right.square")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .padding(.horizontal, DS.Spacing.space3)
                        .padding(.vertical, DS.Spacing.space2)
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .fill(PickyHubTheme.Colors.action.opacity(0.06))
                .overlay(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(PickyHubTheme.Colors.action.opacity(0.2), lineWidth: 0.5)
                )
        )
    }

    private func copyCode(_ userCode: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(userCode, forType: .string)
        didCopyCode = true
        copyFeedbackGeneration &+= 1
        let feedbackGeneration = copyFeedbackGeneration
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard copyFeedbackGeneration == feedbackGeneration else { return }
            didCopyCode = false
        }
    }

    private func statusText(_ status: PickyPiOAuthLoginStatus) -> some View {
        let display = statusDisplay(status)
        return Text(display.text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(display.foreground)
            .lineLimit(1)
            .truncationMode(.middle)
            .help(display.text)
    }

    private func statusDisplay(
        _ status: PickyPiOAuthLoginStatus
    ) -> (text: String, icon: String, foreground: Color, background: Color) {
        switch status {
        case .unknown, .checking:
            return (L10n.t("settings.oauth.status.checking"), "clock", PickyHubTheme.Colors.textTertiary, PickyHubTheme.Colors.textTertiary)
        case .notConfigured:
            return (L10n.t("settings.oauth.status.notConfigured"), "circle", PickyHubTheme.Colors.textTertiary, PickyHubTheme.Colors.textTertiary)
        case .configured(let source):
            let sourceText = source?.isEmpty == false ? source! : L10n.t("settings.oauth.status.stored")
            return (L10n.t("settings.oauth.status.configured", sourceText), "checkmark.circle.fill", PickyHubTheme.Colors.success, PickyHubTheme.Colors.success)
        case .signingIn:
            if controller.deviceCodes[provider] != nil {
                return (L10n.t("settings.oauth.status.waitingForCode"), "key", PickyHubTheme.Colors.action, PickyHubTheme.Colors.action)
            }
            if controller.inFlightMethods[provider] == .deviceCode {
                return (L10n.t("settings.oauth.status.preparingCode"), "key", PickyHubTheme.Colors.action, PickyHubTheme.Colors.action)
            }
            return (L10n.t("settings.oauth.status.signingIn"), "arrow.triangle.2.circlepath", PickyHubTheme.Colors.action, PickyHubTheme.Colors.action)
        case .signingOut:
            return (L10n.t("settings.oauth.status.signingOut"), "arrow.triangle.2.circlepath", PickyHubTheme.Colors.textSecondary, PickyHubTheme.Colors.textSecondary)
        case .failed:
            return (L10n.t("settings.oauth.status.failed"), "exclamationmark.triangle.fill", PickyHubTheme.Colors.danger, PickyHubTheme.Colors.danger)
        }
    }

    private func isBusy(_ status: PickyPiOAuthLoginStatus) -> Bool {
        switch status {
        case .signingIn, .signingOut:
            return true
        case .checking:
            // A status check with accounts on screen keeps them usable; without any, the buttons wait for the answer.
            return controller.accounts(for: provider).isEmpty
        default:
            return false
        }
    }
}

/// What a provider's plan asks the user to know before and after signing in, shown under its row.
struct PickyOAuthProviderPlanNote: Identifiable, Equatable {
    struct Link: Equatable {
        let titleKey: String
        let url: URL
    }

    let messageKey: String
    var link: Link? = nil

    var id: String { messageKey }

    /// Google's terms for the plan ask for the logging notice at sign-in; the 7-day sign-in and the shared monthly
    /// allowance, which Picky cannot read, explain what the user will meet later.
    static func notes(for provider: PickyPiOAuthLoginProvider) -> [PickyOAuthProviderPlanNote] {
        switch provider {
        case .googleAIUltra:
            [
                PickyOAuthProviderPlanNote(
                    messageKey: "settings.oauth.googleAiUltra.terms",
                    link: Link(titleKey: "settings.oauth.googleAiUltra.terms.link", url: URL(string: "https://ai.google.dev/gemini-api/terms#unpaid-services")!)
                ),
                PickyOAuthProviderPlanNote(messageKey: "settings.oauth.googleAiUltra.signInExpiry"),
                PickyOAuthProviderPlanNote(messageKey: "settings.oauth.googleAiUltra.allowance"),
            ]
        case .anthropic, .openAICodex:
            []
        }
    }
}

/// What one account row shows and allows, apart from how it is drawn.
struct PickyOAuthAccountRowPresentation: Equatable {
    /// With a single account there is nothing to choose, so the row has no radio mark.
    let showsChoice: Bool
    let showsInUse: Bool
    let needsLogin: Bool
    /// The row's own sign-in-again button. Shown when the limits check found the sign-in expired, and always for a
    /// provider Picky cannot check (the Google AI Ultra plan, whose sign-in Google ends every 7 days).
    let showsSignInAgain: Bool
    let canSwitch: Bool

    init(account: PickyPiOAuthAccount, limits: PickyUsageLimitsAccount?, readsLimits: Bool = true, accountCount: Int, isSwitching: Bool, isBusy: Bool) {
        needsLogin = limits?.needsLogin == true
        showsSignInAgain = needsLogin || !readsLimits
        showsChoice = accountCount > 1
        showsInUse = account.active && accountCount > 1
        canSwitch = !account.active && !needsLogin && !isSwitching && !isBusy
    }
}
