//
//  PickyHubRemoteMessengerSection.swift
//  Picky
//
//  The "메신저" part of the remote access page: the Telegram row
//  (docs/remote-messenger-plan.md). Everything reads from
//  `PickyRemoteAccessController`; the view owns only what the user is still
//  typing (a token, a connection code). The owner link (a QR code and a
//  t.me link) is the first way to connect an account, the code the bot sends
//  the second.
//

import SwiftUI

struct PickyHubRemoteMessengerSection: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @ObservedObject var controller: PickyRemoteAccessController
    let modalHost: PickyHubModalHost

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "settings.remote.messenger")
            PickyHubRemoteTelegramCard(settingsViewModel: settingsViewModel, controller: controller, modalHost: modalHost)
        }
    }
}

private struct PickyHubRemoteTelegramCard: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @ObservedObject var controller: PickyRemoteAccessController
    let modalHost: PickyHubModalHost
    /// The confirmation shown for `picky telegram-connect`, so it can be closed when the request ends.
    @State private var enableRequestPresentation: UUID?

    private var telegram: PickyRemoteMessengerSettings { settingsViewModel.settings.remoteAccess.telegram }

    private var line: PickyHubRemoteMessengerLine {
        PickyHubRemoteMessengerLine.resolve(
            isEnabled: telegram.enabled,
            hasToken: controller.hasTelegramToken,
            gatewayState: controller.gatewayState,
            status: controller.telegramStatus
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubSettingsList {
                toggleRow
                PickyHubRemoteTelegramTokenRow(controller: controller, modalHost: modalHost)
                statusRow
                ownerRows
                notificationRows
            }
            PickyHubSettingsNotice(text: "settings.remote.messenger.notice")
        }
        .onAppear { followEnableRequest(controller.telegramEnableRequest) }
        .onChange(of: controller.telegramEnableRequest) { _, request in followEnableRequest(request) }
    }

    private var toggleRow: some View {
        PickyHubSettingsRow(title: "settings.remote.telegram", detail: "settings.remote.telegram.detail") {
            Toggle(L10n.t("settings.remote.telegram"), isOn: Binding(
                get: { telegram.enabled },
                set: { enabled in
                    if enabled {
                        confirmEnable()
                    } else {
                        update { $0.enabled = false }
                    }
                }
            ))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
        }
    }

    @ViewBuilder
    private var statusRow: some View {
        let current = line
        PickyHubSettingsRowContent {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                if let retry = current.retryTitle {
                    PickyHubInlineStatus(tone: current.tone, message: current.message, actionTitle: retry, action: { controller.restartGateway() })
                } else {
                    PickyHubInlineStatus(tone: current.tone, message: current.message)
                }
                if current.suggestsAskingPicky {
                    Text(l10n: "settings.remote.telegram.askPicky")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder
    private var ownerRows: some View {
        if let owner = controller.telegramStatus?.owner, telegram.enabled {
            PickyHubSettingsRow(
                titleText: Text(l10n: "settings.remote.telegram.owner"),
                detailText: Text(L10n.t(
                    "settings.remote.telegram.owner.detail",
                    PickyHubRemoteMessengerLine.handle(PickyRemoteMessengerPerson(name: owner.name, username: owner.username))
                ))
            ) {
                // Only the gateway can drop the owner; while its socket is down the press would do nothing.
                PickyHubButton(
                    title: "settings.remote.telegram.owner.disconnect",
                    role: .secondary,
                    isEnabled: controller.isHubConnected,
                    action: { confirmDisconnect(owner) }
                )
            }
        } else if line.acceptsConnectionCode {
            PickyHubRemoteTelegramOwnerLinkRow(controller: controller)
            PickyHubRemoteTelegramCodeRow(controller: controller, bot: botHandle)
        }
    }

    private var notificationRows: some View {
        Group {
            PickyHubSettingsRow(title: "settings.remote.telegram.notifyPickles", detail: "settings.remote.telegram.notifyPickles.detail") {
                Toggle(L10n.t("settings.remote.telegram.notifyPickles"), isOn: Binding(
                    get: { telegram.notifyPickles },
                    set: { value in update { $0.notifyPickles = value } }
                ))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
            }
            PickyHubSettingsRow(
                title: "settings.remote.telegram.notifyWhileMacInUse",
                detail: "settings.remote.telegram.notifyWhileMacInUse.detail",
                showsDivider: false
            ) {
                Toggle(L10n.t("settings.remote.telegram.notifyWhileMacInUse"), isOn: Binding(
                    get: { telegram.notifyWhileMacInUse },
                    set: { value in update { $0.notifyWhileMacInUse = value } }
                ))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
                .disabled(!telegram.notifyPickles)
            }
        }
    }

    private var botHandle: String {
        controller.telegramStatus?.account.map(PickyHubRemoteMessengerLine.handle) ?? L10n.t("settings.remote.telegram.botFallback")
    }

    private func update(_ change: (inout PickyRemoteMessengerSettings) -> Void) {
        change(&settingsViewModel.settings.remoteAccess.telegram)
        settingsViewModel.save()
    }

    /// Turning it on hands this Mac to a Telegram account, so the user reads what that means every time.
    private func confirmEnable() {
        modalHost.present(width: 460, accessibilityLabel: L10n.t("settings.remote.telegram.confirm.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("settings.remote.telegram.confirm.title"),
                message: L10n.t("settings.remote.telegram.confirm.message"),
                confirmTitle: "settings.remote.telegram.confirm.action",
                confirmRole: .primary,
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    update { $0.enabled = true }
                    modalHost.dismiss()
                }
            )
        }
    }

    /// `picky telegram-connect` asks the user here: turning on with the same dialog the switch shows,
    /// replacing the bot of a channel that is on with its own.
    private func followEnableRequest(_ request: PickyTelegramConfirmationRequest?) {
        guard let request else {
            modalHost.dismiss(ifPresenting: enableRequestPresentation)
            enableRequestPresentation = nil
            return
        }
        guard enableRequestPresentation == nil || modalHost.presentationID != enableRequestPresentation else { return }
        let copy: (title: String, message: String, action: String) = switch request.kind {
        case .turnOn:
            (
                L10n.t("settings.remote.telegram.confirm.title"),
                L10n.t("settings.remote.telegram.confirm.message"),
                "settings.remote.telegram.confirm.action"
            )
        case .replaceBot:
            (
                L10n.t("settings.remote.telegram.replaceBot.title"),
                L10n.t("settings.remote.telegram.replaceBot.message"),
                "settings.remote.telegram.replaceBot.action"
            )
        }
        enableRequestPresentation = modalHost.present(
            width: 460,
            accessibilityLabel: copy.title,
            onDismiss: { controller.answerTelegramEnableRequest(confirmed: false) }
        ) {
            PickyHubConfirmDialog(
                title: copy.title,
                message: copy.message,
                confirmTitle: copy.action,
                confirmRole: .primary,
                onCancel: {
                    controller.answerTelegramEnableRequest(confirmed: false)
                    modalHost.dismiss()
                },
                onConfirm: {
                    controller.answerTelegramEnableRequest(confirmed: true)
                    modalHost.dismiss()
                }
            )
        }
    }

    private func confirmDisconnect(_ owner: PickyRemoteMessengerOwner) {
        let name = PickyHubRemoteMessengerLine.handle(PickyRemoteMessengerPerson(name: owner.name, username: owner.username))
        modalHost.present(width: 430, accessibilityLabel: L10n.t("settings.remote.telegram.owner.disconnect.title", name)) {
            PickyHubConfirmDialog(
                title: L10n.t("settings.remote.telegram.owner.disconnect.title", name),
                message: L10n.t("settings.remote.telegram.owner.disconnect.message"),
                confirmTitle: "settings.remote.telegram.owner.disconnect",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    controller.resetTelegramOwner()
                    modalHost.dismiss()
                }
            )
        }
    }
}

/// The bot token: a secure field until one is saved, then "saved" with replace and remove.
private struct PickyHubRemoteTelegramTokenRow: View {
    @ObservedObject var controller: PickyRemoteAccessController
    let modalHost: PickyHubModalHost
    @State private var draft = ""
    @State private var isEditing = false
    @State private var error: PickyL10nKey?
    @FocusState private var isFocused: Bool

    var body: some View {
        PickyHubSettingsRow(title: "settings.remote.telegram.token", detail: "settings.remote.telegram.token.detail") {
            if controller.hasTelegramToken && !isEditing {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Label(L10n.t("settings.remote.telegram.token.saved"), systemImage: "checkmark.seal")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    PickyHubButton(title: "settings.remote.telegram.token.replace", role: .secondary, action: {
                        draft = ""
                        error = nil
                        isEditing = true
                    })
                    PickyHubButton(title: "settings.remote.telegram.token.remove", role: .secondary, action: confirmRemove)
                }
            } else {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    SecureField(L10n.t("settings.remote.telegram.token.placeholder"), text: $draft)
                        .textFieldStyle(.plain)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .focused($isFocused)
                        .pickyHubInputChrome(isFocused: isFocused, isInvalid: error != nil)
                        .onSubmit(save)
                        .onChange(of: draft) { _, _ in error = nil }
                        .accessibilityLabel(Text(l10n: "settings.remote.telegram.token"))
                    PickyHubButton(
                        title: "settings.remote.telegram.token.save",
                        role: .primary,
                        isEnabled: !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                        action: save
                    )
                    .fixedSize()
                    if isEditing {
                        PickyHubButton(title: "common.cancel", role: .secondary, action: {
                            draft = ""
                            error = nil
                            isEditing = false
                        })
                        .fixedSize()
                    }
                }
            }
        }
        if let error {
            PickyHubRemoteRowMessage(tone: .error, message: error.resolved)
        }
    }

    private func save() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard PickyTelegramBotToken.isPlausible(trimmed) else {
            error = "settings.remote.telegram.token.invalid"
            return
        }
        guard controller.saveTelegramToken(trimmed) else {
            error = "settings.remote.telegram.token.saveFailed"
            return
        }
        // The field never keeps the value once the Keychain has it.
        draft = ""
        isEditing = false
    }

    private func confirmRemove() {
        modalHost.present(width: 430, accessibilityLabel: L10n.t("settings.remote.telegram.token.remove.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("settings.remote.telegram.token.remove.title"),
                message: L10n.t("settings.remote.telegram.token.remove.message"),
                confirmTitle: "settings.remote.telegram.token.remove",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    controller.removeTelegramToken()
                    modalHost.dismiss()
                }
            )
        }
    }
}

/// Who got a code, and the field for the code the user's own Telegram shows.
private struct PickyHubRemoteTelegramCodeRow: View {
    @ObservedObject var controller: PickyRemoteAccessController
    let bot: String
    @State private var code = ""
    @FocusState private var isFocused: Bool

    private var candidates: [PickyRemoteMessengerCandidate] { controller.telegramStatus?.candidates ?? [] }

    var body: some View {
        PickyHubSettingsRow(
            titleText: Text(l10n: "settings.remote.telegram.pair"),
            detailText: Text(L10n.t("settings.remote.telegram.pair.detail", bot))
        ) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                TextField(L10n.t("settings.remote.telegram.pair.placeholder"), text: $code)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .monospaced()
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isFocused)
                    .pickyHubInputChrome(isFocused: isFocused, isInvalid: controller.telegramApproval.map { $0 != .approved } ?? false)
                    .onSubmit(approve)
                    .onChange(of: code) { _, _ in controller.dismissTelegramApproval() }
                    .accessibilityLabel(Text(l10n: "settings.remote.telegram.pair"))
                PickyHubButton(
                    title: "settings.remote.telegram.pair.approve",
                    role: .secondary,
                    isBusy: controller.isApprovingTelegram,
                    isEnabled: !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !controller.isApprovingTelegram,
                    action: approve
                )
                .fixedSize()
            }
        }
        if !candidates.isEmpty {
            PickyHubRemoteRowMessage(
                tone: .neutral,
                message: L10n.t(
                    "settings.remote.telegram.pair.candidates",
                    candidates.map { PickyHubRemoteMessengerLine.handle(PickyRemoteMessengerPerson(name: $0.name, username: $0.username)) }
                        .joined(separator: ", ")
                )
            )
        }
        if let result = controller.telegramApproval {
            PickyHubRemoteRowMessage(tone: result.tone, message: result.message)
        }
    }

    private func approve() {
        guard !controller.isApprovingTelegram else { return }
        if controller.approveTelegram(code: code) { code = "" }
    }
}

/// The first way to connect an account: a one-time link, as a QR code for the phone and a button for
/// Telegram on this Mac. Whoever opens it and presses Start becomes the owner, which the row says.
private struct PickyHubRemoteTelegramOwnerLinkRow: View {
    @ObservedObject var controller: PickyRemoteAccessController

    var body: some View {
        PickyHubSettingsRow(title: "settings.remote.telegram.link", detail: "settings.remote.telegram.link.detail") {
            PickyHubButton(
                title: controller.telegramOwnerLink == nil ? "settings.remote.telegram.link.create" : "settings.remote.telegram.link.renew",
                role: controller.telegramOwnerLink == nil ? .primary : .secondary,
                isBusy: controller.isRequestingTelegramOwnerLink,
                isEnabled: controller.isHubConnected && !controller.isRequestingTelegramOwnerLink,
                action: { controller.requestTelegramOwnerLink() }
            )
            .fixedSize()
        }
        if let link = controller.telegramOwnerLink {
            PickyHubSettingsRowContent {
                linkContent(link)
            }
        } else if let unavailable = controller.telegramOwnerLinkUnavailable {
            PickyHubRemoteRowMessage(tone: .warning, message: unavailable.message)
        }
    }

    @ViewBuilder
    private func linkContent(_ link: PickyRemoteMessengerOwnerLink) -> some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.cardInset) {
            if let image = PickyRemoteQRCode.image(for: link.url, sideLength: PickyHubRemoteLayout.qrSide) {
                Image(nsImage: image)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: PickyHubRemoteLayout.qrSide, height: PickyHubRemoteLayout.qrSide)
                    .background(Color.white)
                    .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact, fill: Color.white)
                    .accessibilityLabel(Text(l10n: "settings.remote.telegram.link.qr.accessibility"))
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(l10n: "settings.remote.telegram.link.steps")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                countdown(link)
                PickyHubInlineStatus(tone: .warning, message: L10n.t("settings.remote.telegram.link.warning"))
                PickyHubButton(
                    title: "settings.remote.telegram.link.openHere",
                    role: .secondary,
                    action: { controller.openTelegramOwnerLinkOnThisMac() }
                )
                .fixedSize()
            }
            Spacer(minLength: 0)
        }
    }

    private func countdown(_ link: PickyRemoteMessengerOwnerLink) -> some View {
        let now = Date()
        return HStack(spacing: PickyHubTheme.Spacing.related) {
            Text(l10n: "settings.remote.pair.expiresIn")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            Text(timerInterval: now...max(link.expiresAt, now), countsDown: true)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
    }
}
