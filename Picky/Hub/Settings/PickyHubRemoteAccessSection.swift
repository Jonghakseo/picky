//
//  PickyHubRemoteAccessSection.swift
//  Picky
//
//  The body of the "원격 접속" hub page (`PickyHubRemotePage`). Everything here reads from
//  `PickyRemoteAccessController`; the only state this file owns is the text the
//  user is still typing and the speech authorization it just asked for.
//

import AppKit
import Speech
import SwiftUI

enum PickyHubRemoteLayout {
    /// Matches the native popup width the rest of the settings page uses.
    static let menuWidth: CGFloat = 180
    static let qrSide: CGFloat = 176
    static let onlineDotSide: CGFloat = 7
}

struct PickyHubRemoteAccessSection: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    let controller: PickyRemoteAccessController?
    let modalHost: PickyHubModalHost
    /// The Mac's title for a Pickle, for the activity list.
    var roomTitle: (String) -> String? = { _ in nil }

    var body: some View {
        if let controller {
            PickyHubRemoteAccessControls(
                settingsViewModel: settingsViewModel,
                controller: controller,
                modalHost: modalHost,
                roomTitle: roomTitle
            )
        } else {
            PickyHubSettingsNotice(text: "settings.remote.unavailable")
        }
    }
}

private struct PickyHubRemoteAccessControls: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @ObservedObject var controller: PickyRemoteAccessController
    let modalHost: PickyHubModalHost
    let roomTitle: (String) -> String?
    @State private var speechAuthorization = SFSpeechRecognizer.authorizationStatus()
    @State private var isRequestingSpeech = false

    private var remote: PickyRemoteAccessSettings { settingsViewModel.settings.remoteAccess }

    private var status: PickyHubRemoteAccessStatus {
        PickyHubRemoteAccessStatus.resolve(
            isEnabled: remote.enabled,
            gatewayState: controller.gatewayState,
            entranceURL: controller.entranceURL,
            isEntranceAddressPending: controller.isEntranceAddressPending,
            isEntranceUnreachable: controller.isQuickTunnelUnreachable,
            isLocalOnly: remote.entrance == .localOnly
        )
    }

    private var speechPermission: PickyHubRemoteSpeechPermission {
        PickyHubRemoteSpeechPermission.resolve(
            readiness: controller.dictation,
            authorization: speechAuthorization
        )
    }

    private var overall: PickyHubRemoteOverallStatus {
        PickyHubRemoteOverallStatus.resolve(needsGateway: remote.needsGateway, gatewayState: controller.gatewayState)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            // Locked by a device or the Telegram owner: first, with the devices to check and "Turn Back On".
            PickyHubRemoteLockCard(controller: controller, lockState: controller.lockState, modalHost: modalHost)
            // The access server as a whole: it runs while the web or a messenger is on.
            overallLine
            // Quitting Picky no longer closes it (docs/host-background-mode.md U6): say so where it is turned on.
            if remote.needsGateway, controller.isRunByBackgroundHost {
                PickyHubSettingsNotice(text: "settings.remote.backgroundNotice")
            }
            PickyHubSettingsList {
                keepAwakeRow
            }
            webSection
            PickyHubRemoteMessengerSection(settingsViewModel: settingsViewModel, controller: controller, modalHost: modalHost)
            // What came in, from the gateway's own log; readable with remote access off too.
            PickyHubRemoteActivitySection(controller: controller, roomTitle: roomTitle)
        }
        .onAppear {
            speechAuthorization = SFSpeechRecognizer.authorizationStatus()
            controller.recheckEntranceTools()
        }
        // Coming back from installing Tailscale or cloudflared, or from signing
        // in, should not need a "check again" press.
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            controller.recheckEntranceTools()
        }
    }

    // MARK: - Web

    /// One web server, two ways in: this Mac's browser is always there, and
    /// "from other devices" only chooses the path a phone takes.
    private var webSection: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubSubsectionTitle(title: "settings.remote.web")
                PickyHubSettingsList {
                    toggleRow
                    if speechPermission != .hidden {
                        speechRow
                    }
                }
            }
            // A gateway failure is the line at the top; saying it twice adds nothing.
            if remote.enabled, overall.retryTitle == nil { statusLine }
            thisMacSection
                .disabled(!remote.enabled)
                .opacity(remote.enabled ? 1 : 0.45)
            entranceSection
            PickyHubRemoteDevicesSection(settingsViewModel: settingsViewModel, controller: controller, lockState: controller.lockState, modalHost: modalHost)
                .disabled(!remote.enabled)
                .opacity(remote.enabled ? 1 : 0.45)
            PickyHubSettingsNotice(text: "settings.remote.notice")
        }
    }

    @ViewBuilder
    private var overallLine: some View {
        let current = overall
        if let retryTitle = current.retryTitle {
            PickyHubInlineStatus(tone: current.tone, message: current.message, actionTitle: retryTitle, action: { controller.restartGateway() })
        } else {
            PickyHubInlineStatus(tone: current.tone, message: current.message)
        }
    }

    // MARK: - Switch and status

    private var toggleRow: some View {
        PickyHubSettingsRow(title: "settings.remote.toggle", detail: "settings.remote.toggle.detail") {
            Toggle(L10n.t("settings.remote.toggle"), isOn: Binding(
                get: { remote.enabled },
                set: { enabled in
                    settingsViewModel.settings.remoteAccess.enabled = enabled
                    settingsViewModel.save()
                }
            ))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
        }
    }

    private var keepAwakeRow: some View {
        PickyHubSettingsRow(title: "settings.remote.keepAwake", detail: "settings.remote.keepAwake.detail") {
            Toggle(L10n.t("settings.remote.keepAwake"), isOn: Binding(
                get: { remote.keepAwake },
                set: { keepAwake in
                    settingsViewModel.settings.remoteAccess.keepAwake = keepAwake
                    settingsViewModel.save()
                }
            ))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
        }
    }

    private var speechRow: some View {
        PickyHubSettingsRow(
            title: "settings.remote.speech",
            detail: speechPermission == .askOnThisMac
                ? "settings.remote.speech.detail"
                : "settings.remote.speech.blocked"
        ) {
            if speechPermission == .askOnThisMac {
                PickyHubButton(
                    title: "settings.remote.speech.request",
                    role: .secondary,
                    systemImage: "mic",
                    isBusy: isRequestingSpeech,
                    isEnabled: !isRequestingSpeech,
                    action: requestSpeechAuthorization
                )
            } else {
                PickyHubButton(
                    title: "settings.remote.speech.openSettings",
                    role: .secondary,
                    systemImage: "gear",
                    action: openSpeechPrivacySettings
                )
            }
        }
    }

    @ViewBuilder
    private var statusLine: some View {
        let current = status
        if let retryTitle = current.retryTitle {
            PickyHubInlineStatus(
                tone: current.tone,
                message: current.message,
                actionTitle: retryTitle,
                action: { controller.restartGateway() }
            )
        } else {
            PickyHubInlineStatus(tone: current.tone, message: current.message)
        }
    }

    // MARK: - This Mac

    private var thisMacSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "settings.remote.thisMac")
            PickyHubSettingsList {
                PickyHubSettingsRow(title: "settings.remote.openBrowser", detail: "settings.remote.openBrowser.detail") {
                    PickyHubButton(
                        title: "settings.remote.openBrowser",
                        role: .primary,
                        systemImage: "safari",
                        isBusy: controller.isOpeningBrowser,
                        isEnabled: controller.isRunning && controller.isHubConnected && !controller.isOpeningBrowser,
                        action: { controller.openInBrowser() }
                    )
                }
                PickyHubSettingsRow(title: "settings.remote.localOnly.address", detail: "settings.remote.localOnly.detail") {
                    PickyHubRemoteAddressLabel(address: controller.localURL)
                }
            }
        }
    }

    // MARK: - Remote access (the phone's path)

    private var entranceSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "settings.remote.remoteSection")
            PickyHubSettingsList {
                PickyHubSettingsRow(title: "settings.remote.entrance", detail: "settings.remote.entrance.detail") {
                    PickyHubMenuPicker(
                        title: L10n.t("settings.remote.entrance"),
                        selection: Binding(
                            get: { remote.entrance },
                            set: { entrance in
                                settingsViewModel.settings.remoteAccess.entrance = entrance
                                settingsViewModel.save()
                            }
                        ),
                        // "Off" first: remote access is the opt-in, this Mac is the default.
                        options: [PickyRemoteEntrance.localOnly, .tailscale, .cloudflare].map {
                            PickyNativeMenuOption(value: $0, title: L10n.t($0.titleKey))
                        }
                    )
                    .frame(width: PickyHubRemoteLayout.menuWidth)
                }
                switch remote.entrance {
                case .tailscale:
                    PickyHubRemoteTailscaleRows(controller: controller)
                case .cloudflare:
                    PickyHubRemoteCloudflareRows(settingsViewModel: settingsViewModel, controller: controller)
                case .localOnly:
                    // The address lives under "This Mac"; nothing else to set up.
                    EmptyView()
                }
            }
        }
    }

    // MARK: - Actions

    private func requestSpeechAuthorization() {
        guard !isRequestingSpeech else { return }
        isRequestingSpeech = true
        Task {
            let granted = try? await PickySystemPermissionGateway.shared.requestSpeechRecognitionAuthorization()
            isRequestingSpeech = false
            speechAuthorization = granted ?? SFSpeechRecognizer.authorizationStatus()
            controller.refreshDictation()
        }
    }

    private func openSpeechPrivacySettings() {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition") else { return }
        NSWorkspace.shared.open(url)
    }
}

// MARK: - Entrance rows

private struct PickyHubRemoteTailscaleRows: View {
    @ObservedObject var controller: PickyRemoteAccessController

    private var magicDNSName: String? {
        guard let name = controller.tailscaleStatus?.magicDNSName, !name.isEmpty else { return nil }
        return name
    }

    private var recheckButton: some View {
        PickyHubButton(
            title: "settings.remote.tailscale.recheck",
            role: .secondary,
            systemImage: "arrow.clockwise",
            action: { Task { await controller.refreshTailscaleStatus() } }
        )
    }

    var body: some View {
        switch controller.tailscaleSetup {
        case .connected:
            PickyHubSettingsRow(title: "settings.remote.tailscale.name", detail: "settings.remote.tailscale.name.detail") {
                if let magicDNSName {
                    PickyHubRemoteAddressLabel(address: "https://\(magicDNSName)")
                } else {
                    recheckButton
                }
            }
            PickyHubSettingsRow(
                title: "settings.remote.tailscale.serve",
                detail: PickyL10nKey(
                    controller.tailscaleStatus?.isServing == true
                        ? "settings.remote.tailscale.serving"
                        : "settings.remote.tailscale.notServing"
                )
            ) {
                PickyHubButton(
                    title: controller.tailscaleStatus?.isServing == true
                        ? "settings.remote.tailscale.serve.off"
                        : "settings.remote.tailscale.serve.on",
                    role: .secondary,
                    isBusy: controller.isTailscaleBusy,
                    isEnabled: !controller.isTailscaleBusy,
                    action: {
                        let enable = controller.tailscaleStatus?.isServing != true
                        Task { await controller.setTailscaleServe(enabled: enable) }
                    }
                )
            }
        case .notConnected:
            PickyHubSettingsRow(
                title: "settings.remote.tailscale.name",
                detail: PickyL10nKey(
                    controller.canOpenTailscaleApp
                        ? "settings.remote.tailscale.notConnected.detail"
                        : "settings.remote.tailscale.notConnected.cli.detail"
                )
            ) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    recheckButton
                    if controller.canOpenTailscaleApp {
                        PickyHubButton(
                            title: "settings.remote.tailscale.openApp",
                            role: .primary,
                            action: { controller.openTailscaleApp() }
                        )
                    }
                }
            }
        case .notInstalled:
            PickyHubSettingsRow(
                title: "settings.remote.tailscale.name",
                detail: "settings.remote.tailscale.notInstalled.detail"
            ) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    recheckButton
                    PickyHubButton(
                        title: "settings.remote.tailscale.install",
                        role: .primary,
                        systemImage: "arrow.up.right.square",
                        action: { controller.openTailscaleDownload() }
                    )
                }
            }
        }
        if let error = controller.tailscaleError {
            // The CLI prints the admin link that enables HTTPS certificates, so
            // the raw message is more useful than a rewritten one.
            PickyHubRemoteRowMessage(tone: .error, message: error)
        }
    }
}

/// The address source picker plus the rows of whichever source is chosen.
private struct PickyHubRemoteCloudflareRows: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @ObservedObject var controller: PickyRemoteAccessController

    private var mode: PickyRemoteCloudflareMode { settingsViewModel.settings.remoteAccess.cloudflareMode }

    var body: some View {
        PickyHubSettingsRow(
            title: "settings.remote.cloudflare.mode",
            detail: PickyL10nKey(
                mode == .quick
                    ? "settings.remote.cloudflare.mode.quick.detail"
                    : "settings.remote.cloudflare.mode.custom.detail"
            )
        ) {
            PickyHubMenuPicker(
                title: L10n.t("settings.remote.cloudflare.mode"),
                selection: Binding(
                    get: { mode },
                    set: { next in
                        settingsViewModel.settings.remoteAccess.cloudflareMode = next
                        settingsViewModel.save()
                    }
                ),
                options: PickyRemoteCloudflareMode.allCases.map {
                    PickyNativeMenuOption(value: $0, title: L10n.t($0.titleKey))
                }
            )
            .frame(width: PickyHubRemoteLayout.menuWidth)
        }
        switch mode {
        case .quick:
            PickyHubRemoteQuickTunnelRow(controller: controller, isEnabled: settingsViewModel.settings.remoteAccess.enabled)
        case .custom:
            PickyHubRemoteCloudflareRow(settingsViewModel: settingsViewModel)
        }
    }
}

/// The temporary address Picky's own `cloudflared` received, or why there is
/// none. Errors keep `cloudflared`'s wording because it names the cause.
private struct PickyHubRemoteQuickTunnelRow: View {
    @ObservedObject var controller: PickyRemoteAccessController
    let isEnabled: Bool

    var body: some View {
        switch controller.quickTunnelState {
        case .notInstalled:
            PickyHubSettingsRow(
                title: "settings.remote.cloudflare.quick.address",
                detail: "settings.remote.cloudflare.quick.notInstalled"
            ) {
                PickyHubButton(
                    title: "settings.remote.tailscale.recheck",
                    role: .secondary,
                    systemImage: "arrow.clockwise",
                    action: { controller.restartQuickTunnel() }
                )
            }
        case .running(let url):
            if case .unreachable(let status) = controller.quickTunnelReachability {
                // Not the address itself: a phone shown it would only get Cloudflare's error page.
                PickyHubSettingsRow(
                    title: "settings.remote.cloudflare.quick.address",
                    detail: "settings.remote.cloudflare.quick.unreachable"
                ) {
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        PickyHubButton(
                            title: controller.isRecheckingAddress ? "settings.remote.cloudflare.quick.checking" : "settings.remote.tailscale.recheck",
                            role: .secondary,
                            systemImage: "arrow.clockwise",
                            action: { controller.recheckQuickTunnelAddress() }
                        )
                        PickyHubButton(
                            title: "settings.remote.cloudflare.quick.newAddress",
                            role: .secondary,
                            action: { controller.restartQuickTunnel() }
                        )
                    }
                    .disabled(controller.isRecheckingAddress)
                }
                PickyHubRemoteRowMessage(tone: .warning, message: L10n.t("settings.remote.cloudflare.quick.unreachable.answer", String(status)))
            } else {
                PickyHubSettingsRow(
                    title: "settings.remote.cloudflare.quick.address",
                    detail: "settings.remote.cloudflare.quick.address.detail"
                ) {
                    PickyHubRemoteAddressLabel(address: url)
                }
            }
        case .starting:
            PickyHubSettingsRow(
                title: "settings.remote.cloudflare.quick.address",
                detail: "settings.remote.cloudflare.quick.starting"
            ) {
                ProgressView().controlSize(.small)
            }
        case .stopped:
            PickyHubSettingsRow(
                title: "settings.remote.cloudflare.quick.address",
                detail: PickyL10nKey(
                    isEnabled ? "settings.remote.cloudflare.quick.starting" : "settings.remote.cloudflare.quick.off"
                )
            ) {
                EmptyView()
            }
        case .failed(let reason):
            PickyHubSettingsRow(
                title: "settings.remote.cloudflare.quick.address",
                detail: "settings.remote.cloudflare.quick.failed"
            ) {
                PickyHubButton(
                    title: "settings.remote.status.retry",
                    role: .secondary,
                    systemImage: "arrow.clockwise",
                    action: { controller.restartQuickTunnel() }
                )
            }
            PickyHubRemoteRowMessage(tone: .error, message: reason)
        }
        if controller.showsQuickTunnelAddressChange {
            PickyHubInlineStatus(
                tone: .warning,
                message: L10n.t("settings.remote.cloudflare.quick.changed"),
                actionTitle: "common.close",
                action: { controller.dismissQuickTunnelAddressChange() }
            )
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        }
    }
}

private struct PickyHubRemoteCloudflareRow: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @State private var draft: String = ""
    @State private var hasLoadedDraft = false
    /// The address this visit saved. The field shows a stored address by itself, so the line appears only after a save.
    @State private var justSaved: String?
    @FocusState private var isFocused: Bool

    private var saved: String { settingsViewModel.settings.remoteAccess.cloudflareURL }

    private var normalizedDraft: String? {
        PickyRemoteAccessSettings.normalizedPublicURL(draft)
    }

    /// The same condition shows the error line and the field's danger border.
    private var isDraftInvalid: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && normalizedDraft == nil
    }

    /// The field also commits on Return and when it loses focus, but neither is
    /// visible, so an unsaved edit shows an explicit save button.
    private var hasUnsavedChange: Bool {
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return !saved.isEmpty
        }
        return normalizedDraft != saved
    }

    var body: some View {
        PickyHubSettingsRow(
            title: "settings.remote.cloudflare.url",
            detail: "settings.remote.cloudflare.url.detail"
        ) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                TextField(L10n.t("settings.remote.cloudflare.url.placeholder"), text: $draft)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isFocused)
                    .pickyHubInputChrome(isFocused: isFocused, isInvalid: isDraftInvalid)
                    .onSubmit(commit)
                    .onChange(of: isFocused) { _, focused in
                        if !focused { commit() }
                    }
                if hasUnsavedChange {
                    PickyHubButton(
                        title: "settings.remote.cloudflare.url.save",
                        role: .primary,
                        isEnabled: !isDraftInvalid,
                        action: commit
                    )
                    .fixedSize()
                }
            }
        }
        .onAppear {
            guard !hasLoadedDraft else { return }
            hasLoadedDraft = true
            draft = saved
        }
        if isDraftInvalid {
            PickyHubRemoteRowMessage(tone: .error, message: L10n.t("settings.remote.cloudflare.url.invalid"))
        } else if let normalizedDraft, normalizedDraft == saved, justSaved == saved {
            PickyHubRemoteRowMessage(tone: .success, message: L10n.t("settings.remote.cloudflare.url.saved"))
        }
    }

    private func commit() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            draft = ""
            guard saved != "" else { return }
            settingsViewModel.settings.remoteAccess.cloudflareURL = ""
            settingsViewModel.save()
            return
        }
        // An address Picky cannot normalize is kept in the field so the user can
        // fix it; persisting it would only publish an entrance that never works.
        guard let normalized = normalizedDraft else { return }
        draft = normalized
        guard normalized != saved else { return }
        settingsViewModel.settings.remoteAccess.cloudflareURL = normalized
        settingsViewModel.save()
        justSaved = normalized
    }
}

// MARK: - Small shared pieces

/// Selectable monospaced address with a copy affordance in the context menu.
struct PickyHubRemoteAddressLabel: View {
    let address: String

    var body: some View {
        Text(address)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
            .monospaced()
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .lineLimit(2)
            .truncationMode(.middle)
            .pickyHubSelectableText()
            .frame(maxWidth: .infinity, alignment: .trailing)
            .help(Text(address))
            .accessibilityLabel(Text(address))
    }
}

/// A message that belongs to the row above it, inset to the same gutter.
struct PickyHubRemoteRowMessage: View {
    let tone: PickyHubInlineStatusTone
    let message: String

    var body: some View {
        PickyHubInlineStatus(tone: tone, message: message)
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .overlay(alignment: .bottom) { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
    }
}
