//
//  PickyOnboardingPermissionsStep.swift
//  Picky
//
//  Step 2: the Mac permissions every request needs. Each row requests its
//  permission only when the user presses its button. Screen Recording takes
//  effect after Picky reopens, so the restart suggestion appears only after the
//  user asked for that grant and it still reads as missing.
//

import AppKit
import SwiftUI

struct PickyOnboardingPermissionsStep: View {
    @ObservedObject var store: PickyOnboardingStore
    @ObservedObject var permissions: PickyPermissionMonitor
    let actions: PickyOnboardingActions

    private typealias Permission = PickyOnboardingReadiness.Permission

    private var readiness: PickyOnboardingReadiness { store.readiness }

    /// The first missing permission the user can act on now. Screen content has
    /// to wait for Screen Recording, so it never takes the primary button early.
    private var firstActionable: Permission? {
        readiness.requiredPermissions.first { !readiness.isGranted($0) && isActionable($0) }
    }

    /// True once Picky became active again after the Screen Recording request, that is, after
    /// the user was away in macOS's prompt or System Settings. Showing the panel at the press
    /// itself offered a restart before there was anything to apply and pushed Continue off screen.
    @State private var returnedAfterScreenRecordingRequest = false

    private var suggestsRestart: Bool {
        returnedAfterScreenRecordingRequest && !readiness.screenRecording
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            PickyOnboardingTitle(
                title: L10n.t("onboarding.permissions.title"),
                subtitle: L10n.t("onboarding.permissions.subtitle")
            )
            VStack(alignment: .leading, spacing: 8) {
                PickyOnboardingText(
                    text: L10n.t("onboarding.permissions.progress", readiness.grantedCount, readiness.requiredCount),
                    size: PickyOnboardingType.bodySmall,
                    weight: .semibold,
                    color: PickyOnboardingColors.textPrimary
                )
                PickyOnboardingCard {
                    ForEach(Array(readiness.requiredPermissions.enumerated()), id: \.offset) { index, permission in
                        if index > 0 { PickyOnboardingHairline() }
                        row(permission)
                    }
                }
            }
            if let error = permissions.screenContentError, !readiness.screenContent {
                PickyHubInlineStatus(
                    tone: .error,
                    message: error,
                    actionTitle: "onboarding.permission.check",
                    action: actions.requestScreenContent
                )
            }
            if suggestsRestart { restartPanel }
            HStack(spacing: 16) {
                PickyOnboardingText(text: footerHint)
                Spacer(minLength: 8)
                pickyOnboardingButton(
                    "onboarding.permissions.continue",
                    enabled: readiness.permissionsReady,
                    minWidth: 88
                ) { store.confirmPermissions() }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            if store.screenRecordingRequested { returnedAfterScreenRecordingRequest = true }
        }
    }

    private var footerHint: String {
        let missing = readiness.requiredCount - readiness.grantedCount
        return missing > 0
            ? L10n.t("onboarding.permissions.remaining", missing)
            : L10n.t("onboarding.permissions.allGranted")
    }

    // MARK: - Rows

    private func row(_ permission: Permission) -> some View {
        PickyOnboardingRow(
            icon: icon(permission),
            title: L10n.t(titleKey(permission)),
            detail: L10n.t(purposeKey(permission))
        ) {
            trailing(permission)
        }
    }

    @ViewBuilder
    private func trailing(_ permission: Permission) -> some View {
        if readiness.isGranted(permission) {
            PickyOnboardingStatusLabel(
                icon: "checkmark.circle.fill",
                text: L10n.t("common.granted"),
                tone: .success
            )
        } else if !isActionable(permission) {
            PickyOnboardingStatusLabel(
                icon: "lock",
                text: L10n.t("onboarding.permissions.screenRecordingFirst"),
                tone: .neutral
            )
        } else {
            pickyOnboardingButton(
                buttonKey(permission),
                role: permission == firstActionable ? .primary : .secondary,
                busy: permission == .screenContent && permissions.isRequestingScreenContent,
                minWidth: 112
            ) { perform(permission) }
        }
    }

    private func isActionable(_ permission: Permission) -> Bool {
        permission != .screenContent || readiness.screenRecording
    }

    private func perform(_ permission: Permission) {
        switch permission {
        case .microphone: actions.requestMicrophone()
        case .speechRecognition: actions.requestSpeechRecognition()
        case .accessibility: actions.requestAccessibility()
        case .screenRecording:
            store.noteScreenRecordingRequested()
            actions.requestScreenRecording()
        case .screenContent: actions.requestScreenContent()
        }
    }

    // MARK: - Restart suggestion

    private var restartPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            PickyOnboardingNotice(text: L10n.t("onboarding.restart.message"), icon: "arrow.clockwise")
            pickyOnboardingButton("onboarding.restart.button", minWidth: 140, action: actions.restart)
            PickyOnboardingText(text: L10n.t("onboarding.restart.note"))
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard()
    }

    // MARK: - Copy

    private func icon(_ permission: Permission) -> String {
        switch permission {
        case .microphone: "mic"
        case .speechRecognition: "waveform"
        case .accessibility: "keyboard"
        case .screenRecording: "record.circle"
        case .screenContent: "macwindow"
        }
    }

    private func titleKey(_ permission: Permission) -> String {
        switch permission {
        case .microphone: "onboarding.permission.microphone.title"
        case .speechRecognition: "onboarding.permission.speech.title"
        case .accessibility: WindowPositionManager.accessibilityPermissionTitleKey()
        case .screenRecording: WindowPositionManager.screenRecordingPermissionTitleKey()
        case .screenContent: "onboarding.permission.screenContent.title"
        }
    }

    private func purposeKey(_ permission: Permission) -> String {
        switch permission {
        case .microphone: "onboarding.permission.microphone.purpose"
        case .speechRecognition: "onboarding.permission.speech.purpose"
        case .accessibility: "onboarding.permission.accessibility.purpose"
        case .screenRecording: "onboarding.permission.screenRecording.purpose"
        case .screenContent: "onboarding.permission.screenContent.purpose"
        }
    }

    private func buttonKey(_ permission: Permission) -> String {
        switch permission {
        case .microphone: "common.grant"
        case .speechRecognition: readiness.speechAuthorizationDenied ? "onboarding.permission.openSettings" : "common.grant"
        case .accessibility, .screenRecording: "onboarding.permission.openSettings"
        case .screenContent: "onboarding.permission.check"
        }
    }
}
