//
//  PickyOnboardingAccountStep.swift
//  Picky
//
//  Step 1: connect an AI account. Account status comes from the existing Pi
//  OAuth controller and the model check comes from the store's readiness, so
//  "no account", "checking", and "could not check" stay different screens.
//  Nothing here connects an account until the user presses a button.
//

import AppKit
import SwiftUI

struct PickyOnboardingAccountStep: View {
    @ObservedObject var store: PickyOnboardingStore
    @ObservedObject var oauth: PickyPiOAuthLoginController
    let actions: PickyOnboardingActions

    @State private var showsUnavailable = false
    @State private var didCopyCode = false
    @Environment(\.openURL) private var openURL

    private var signingInProvider: PickyPiOAuthLoginProvider? {
        PickyPiOAuthLoginProvider.allCases.first { oauth.status(for: $0) == .signingIn }
    }

    private var hasConnectedAccount: Bool {
        PickyPiOAuthLoginProvider.allCases.contains { provider in
            if case .configured = oauth.status(for: provider) { return true }
            return false
        }
    }

    var body: some View {
        if let provider = signingInProvider {
            waiting(provider)
        } else if showsUnavailable {
            unavailable
        } else {
            start
        }
    }

    // MARK: - Start

    private var start: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.account.title"),
                subtitle: L10n.t("onboarding.account.subtitle")
            )
            PickyOnboardingCard {
                ForEach(Array(PickyPiOAuthLoginProvider.onboardingCases.enumerated()), id: \.offset) { index, provider in
                    if index > 0 { PickyOnboardingHairline() }
                    providerRow(provider)
                }
            }
            modelStatus
            VStack(alignment: .leading, spacing: 6) {
                PickyOnboardingNotice(text: L10n.t("onboarding.account.disclosure"))
                HStack(spacing: 12) {
                    PickyHubTextLink(title: "onboarding.account.noAccountLink") { showsUnavailable = true }
                    if showsCodeLogin {
                        PickyHubTextLink(title: "onboarding.account.codeLink") {
                            oauth.signIn(provider: .openAICodex, method: .deviceCode)
                        }
                    }
                }
            }
        }
    }

    /// The code fallback is for a browser that cannot complete the callback.
    private var showsCodeLogin: Bool {
        if case .configured = oauth.status(for: .openAICodex) { return false }
        return true
    }

    @ViewBuilder
    private func providerRow(_ provider: PickyPiOAuthLoginProvider) -> some View {
        let status = oauth.status(for: provider)
        PickyOnboardingRow(title: title(for: provider), detail: detail(for: provider)) {
            providerTrailing(provider, status)
        }
        if case .failed(let message) = status {
            PickyOnboardingText(text: message, color: PickyHubTheme.Colors.danger)
                .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                .padding(.bottom, PickyHubTheme.Spacing.rowVertical)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private func providerTrailing(_ provider: PickyPiOAuthLoginProvider, _ status: PickyPiOAuthLoginStatus) -> some View {
        switch status {
        case .configured:
            PickyOnboardingStatusLabel(
                icon: "checkmark.circle.fill",
                text: L10n.t("onboarding.account.connected"),
                tone: .success
            )
        case .checking, .signingOut, .signingIn:
            ProgressView().controlSize(.small)
        case .unknown, .notConfigured, .failed:
            pickyOnboardingButton("onboarding.account.connect", role: .secondary, minWidth: 88) {
                oauth.signIn(provider: provider)
            }
        }
    }

    @ViewBuilder
    private var modelStatus: some View {
        switch store.readiness.modelState {
        case .ready:
            EmptyView()
        case .checking:
            PickyOnboardingProgressLine(text: L10n.t("onboarding.account.checkingModels"))
        case .missing:
            if hasConnectedAccount {
                PickyHubInlineStatus(
                    tone: .warning,
                    message: L10n.t("onboarding.account.noModel"),
                    actionTitle: "onboarding.account.recheck",
                    action: actions.refreshModels
                )
            }
        case .failed(let message):
            PickyHubInlineStatus(
                tone: .error,
                message: L10n.t("onboarding.account.checkFailed", message),
                actionTitle: "onboarding.account.recheck",
                action: actions.refreshModels
            )
        }
    }

    // MARK: - Waiting for the browser

    private func waiting(_ signingIn: PickyPiOAuthLoginProvider) -> some View {
        // Code sign-in opens no page by itself: the user opens it and types the code.
        let usesCode = oauth.inFlightMethods[signingIn] == .deviceCode
        let code = oauth.deviceCodes[signingIn]
        return VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t(usesCode ? "onboarding.waiting.code.title" : "onboarding.waiting.title"),
                subtitle: L10n.t("onboarding.waiting.subtitle")
            )
            PickyOnboardingCard {
                // A Google AI Ultra sign-in started from Settings joins the list setup offers.
                let listed = PickyPiOAuthLoginProvider.onboardingCases.contains(signingIn)
                    ? PickyPiOAuthLoginProvider.onboardingCases
                    : PickyPiOAuthLoginProvider.onboardingCases + [signingIn]
                ForEach(Array(listed.enumerated()), id: \.offset) { index, provider in
                    if index > 0 { PickyOnboardingHairline() }
                    if provider == signingIn {
                        PickyOnboardingRow(
                            icon: "circle.dotted",
                            iconTone: .info,
                            title: title(for: provider),
                            detail: L10n.t(usesCode ? "onboarding.waiting.code.detail" : "onboarding.waiting.detail")
                        ) {
                            PickyOnboardingStatusLabel(
                                icon: "circle.dotted",
                                text: L10n.t("onboarding.waiting.status"),
                                tone: .info
                            )
                        }
                    } else {
                        PickyOnboardingRow(
                            title: title(for: provider),
                            detail: L10n.t("onboarding.waiting.other", title(for: signingIn)),
                            dimmed: true
                        ) {
                            pickyOnboardingButton("onboarding.account.connect", role: .secondary, enabled: false, minWidth: 88) {}
                        }
                    }
                }
            }
            if let code {
                deviceCodePanel(code)
            }
            HStack(spacing: 12) {
                if usesCode {
                    // Restarting a code sign-in would replace the code the user may be typing.
                    pickyOnboardingButton("settings.oauth.deviceCode.openPage", enabled: code != nil) {
                        if let code { openURL(code.verificationURL) }
                    }
                } else {
                    pickyOnboardingButton("onboarding.waiting.reopen", role: .secondary) { reopen(signingIn) }
                }
                pickyOnboardingButton("common.cancel", role: .secondary) { oauth.cancel(provider: signingIn) }
            }
        }
    }

    /// Restarts the same sign-in so the runner opens the browser page again.
    private func reopen(_ provider: PickyPiOAuthLoginProvider) {
        let method = oauth.inFlightMethods[provider] ?? .browser
        oauth.cancel(provider: provider)
        oauth.signIn(provider: provider, method: method)
    }

    private func deviceCodePanel(_ code: PickyPiOAuthDeviceCode) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PickyOnboardingText(text: L10n.t("settings.oauth.deviceCode.instructions"))
            Text(verbatim: code.userCode)
                .pickyFont(size: 20, weight: .semibold, design: .monospaced)
                .foregroundColor(PickyOnboardingColors.textPrimary)
                .pickyHubSelectableText()
                .accessibilityLabel(L10n.t("settings.oauth.deviceCode.accessibility", code.userCode))
            PickyOnboardingText(text: code.verificationURL.absoluteString)
            HStack(spacing: 12) {
                PickyHubButton(
                    title: L10n.t(didCopyCode ? "settings.oauth.deviceCode.copied" : "settings.oauth.deviceCode.copy"),
                    role: .secondary,
                    titleIsLiteral: true
                ) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code.userCode, forType: .string)
                    didCopyCode = true
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard()
    }

    // MARK: - No supported account

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.unavailable.title"),
                subtitle: L10n.t("onboarding.unavailable.subtitle")
            )
            PickyOnboardingCard {
                PickyOnboardingRow(
                    title: L10n.t("onboarding.unavailable.chatgpt"),
                    detail: L10n.t("onboarding.unavailable.rowDetail")
                ) {
                    pickyOnboardingButton("onboarding.unavailable.open", role: .secondary, minWidth: 64) {
                        open("https://chatgpt.com/pricing")
                    }
                }
                PickyOnboardingHairline()
                PickyOnboardingRow(
                    title: L10n.t("onboarding.unavailable.claude"),
                    detail: L10n.t("onboarding.unavailable.rowDetail")
                ) {
                    pickyOnboardingButton("onboarding.unavailable.open", role: .secondary, minWidth: 64) {
                        open("https://claude.com/pricing")
                    }
                }
            }
            VStack(alignment: .leading, spacing: 14) {
                PickyOnboardingNotice(text: L10n.t("onboarding.unavailable.return"))
                HStack(spacing: 12) {
                    pickyOnboardingButton("onboarding.unavailable.later", minWidth: 140, action: actions.dismiss)
                    PickyHubTextLink(title: "onboarding.unavailable.back") { showsUnavailable = false }
                }
            }
        }
    }

    private func open(_ urlString: String) {
        if let url = URL(string: urlString) { openURL(url) }
    }

    // MARK: - Provider copy

    private func title(for provider: PickyPiOAuthLoginProvider) -> String {
        switch provider {
        case .openAICodex: L10n.t("onboarding.account.chatgpt.title")
        case .anthropic: L10n.t("onboarding.account.claude.title")
        case .googleAIUltra: L10n.t(provider.titleKey)
        }
    }

    private func detail(for provider: PickyPiOAuthLoginProvider) -> String {
        switch provider {
        case .openAICodex: L10n.t("onboarding.account.chatgpt.detail")
        case .anthropic: L10n.t("onboarding.account.claude.detail")
        case .googleAIUltra: L10n.t(provider.subtitleKey)
        }
    }
}
