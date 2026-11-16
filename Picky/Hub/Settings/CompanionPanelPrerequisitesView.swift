//
//  CompanionPanelPrerequisitesView.swift
//  Picky
//
//  Prerequisites copy and rows for the companion panel. Bundles the macOS
//  permission gates into a single "setup" surface that hides the rest of the
//  panel until everything is in place.
//

import AVFoundation
import SwiftUI

struct CompanionPanelPrerequisitesCopyView: View {
    @Environment(\.pickyHubTypographyEnabled) private var usesHubTypography
    /// The copy view is only embedded by the Status tab when prerequisites are
    /// still missing, so the body always renders the "setup needed" wording.
    /// Kept as its own view (rather than inlined) so the Status tab and any
    /// future entry point can share the same blurb without copy duplication.
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(l10n: "prereq.copy.runsLocally")
                .pickyFont(size: 12, weight: usesHubTypography ? .regular : .bold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickyHubSelectableText()

            Text(l10n: "prereq.copy.contextHandoff")
                .pickyFont(size: 11)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()

            Text(l10n: "prereq.copy.noAccount")
                .pickyFont(size: 11)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CompanionPanelPrerequisitesView: View {
    @ObservedObject var permissions: PickyPermissionMonitor
    @Environment(\.pickyHubTypographyEnabled) private var usesHubTypography

    var body: some View {
        VStack(spacing: 2) {
            if !usesHubTypography {
                Text(l10n: "prereq.heading")
                    .pickyFont(size: 10, weight: .semibold, design: .rounded)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 6)
            }

            microphonePermissionRow

            accessibilityPermissionRow

            screenRecordingPermissionRow

            if permissions.hasScreenRecording {
                screenContentPermissionRow
            }

        }
    }

    private var accessibilityPermissionRow: some View {
        let isGranted = permissions.hasAccessibility
        return HStack {
            HStack(spacing: 8) {
                Image(systemName: "hand.raised")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(isGranted ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.warning)
                    .frame(width: 16)

                Text(l10n: PickyL10nKey(WindowPositionManager.accessibilityPermissionTitleKey()))
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }

            Spacer()

            if isGranted {
                HStack(spacing: 4) {
                    Circle()
                        .fill(PickyHubTheme.Colors.success)
                        .frame(width: 6, height: 6)
                    Text(l10n: "common.granted")
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.success)
                }
            } else {
                HStack(spacing: 6) {
                    Button(action: {
                        // Triggers the system accessibility prompt (AXIsProcessTrustedWithOptions)
                        // on first attempt, then opens System Settings on subsequent attempts.
                        WindowPositionManager.requestAccessibilityPermission()
                    }) {
                        Text(l10n: "common.grant")
                            .pickyFont(size: 11, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textOnAction)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(
                                Capsule()
                                    .fill(PickyHubTheme.Colors.action)
                            )
                    }
                    .buttonStyle(.plain)
                    .hoverAffordance()

                    Button(action: {
                        // Reveals the app in Finder so the user can drag it into
                        // the Accessibility list if it doesn't appear automatically
                        // (common with unsigned dev builds).
                        WindowPositionManager.revealAppInFinder()
                        WindowPositionManager.openAccessibilitySettings()
                    }) {
                        Text(l10n: "common.findApp")
                            .pickyFont(size: 11, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(
                                Capsule()
                                    .stroke(PickyHubTheme.Colors.border, lineWidth: 0.8)
                            )
                    }
                    .buttonStyle(.plain)
                    .hoverAffordance()
                }
            }
        }
        .padding(.vertical, 6)
    }

    private var screenRecordingPermissionRow: some View {
        let isGranted = permissions.hasScreenRecording
        return HStack {
            HStack(spacing: 8) {
                Image(systemName: "rectangle.dashed.badge.record")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(isGranted ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.warning)
                    .frame(width: 16)

                VStack(alignment: .leading, spacing: 1) {
                    Text(l10n: PickyL10nKey(WindowPositionManager.screenRecordingPermissionTitleKey()))
                        .pickyFont(size: 13, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)

                    Text(isGranted ? "prereq.screenRecording.detail.granted" : "prereq.screenRecording.detail.missing")
                        .pickyFont(size: 10)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .pickyHubSelectableText()
                }
            }

            Spacer()

            if isGranted {
                HStack(spacing: 4) {
                    Circle()
                        .fill(PickyHubTheme.Colors.success)
                        .frame(width: 6, height: 6)
                    Text(l10n: "common.granted")
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.success)
                }
            } else {
                Button(action: {
                    // Triggers the native macOS screen recording prompt on first
                    // attempt (auto-adds app to the list), then opens System Settings
                    // on subsequent attempts.
                    WindowPositionManager.requestScreenRecordingPermission()
                }) {
                    Text(l10n: "common.grant")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textOnAction)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(PickyHubTheme.Colors.action)
                        )
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
        .padding(.vertical, 6)
    }

    private var screenContentPermissionRow: some View {
        let isGranted = permissions.hasScreenContent
        return HStack {
            HStack(spacing: 8) {
                Image(systemName: "eye")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(isGranted ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.warning)
                    .frame(width: 16)

                Text(l10n: "prereq.screenContent.title")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }

            Spacer()

            if isGranted {
                HStack(spacing: 4) {
                    Circle()
                        .fill(PickyHubTheme.Colors.success)
                        .frame(width: 6, height: 6)
                    Text(l10n: "common.granted")
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.success)
                }
            } else {
                Button(action: {
                    permissions.requestScreenContent()
                }) {
                    Text(l10n: "common.grant")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textOnAction)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(PickyHubTheme.Colors.action)
                        )
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
        .padding(.vertical, 6)
    }

    private var microphonePermissionRow: some View {
        let isGranted = permissions.hasMicrophone
        return HStack {
            HStack(spacing: 8) {
                Image(systemName: "mic")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(isGranted ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.warning)
                    .frame(width: 16)

                Text(l10n: "prereq.microphone.title")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }

            Spacer()

            if isGranted {
                HStack(spacing: 4) {
                    Circle()
                        .fill(PickyHubTheme.Colors.success)
                        .frame(width: 6, height: 6)
                    Text(l10n: "common.granted")
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.success)
                }
            } else {
                Button(action: {
                    // Triggers the native macOS microphone permission dialog on
                    // first attempt. If already denied, opens System Settings.
                    let status = AVCaptureDevice.authorizationStatus(for: .audio)
                    if status == .notDetermined {
                        Task {
                            do {
                                _ = try await PickySystemPermissionGateway.shared.requestMicrophoneAccess()
                            } catch {
                                PickyLog.notice(
                                    .permission,
                                    prefix: "🔐 Picky permission —",
                                    message: "capability=microphone requestFailed=true error=\(error.localizedDescription)"
                                )
                            }
                        }
                    } else {
                        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") {
                            NSWorkspace.shared.open(url)
                        }
                    }
                }) {
                    Text(l10n: "common.grant")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textOnAction)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(PickyHubTheme.Colors.action)
                        )
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
        .padding(.vertical, 6)
    }

    private func permissionRow(
        label: String,
        iconName: String,
        isGranted: Bool,
        settingsURL: String
    ) -> some View {
        HStack {
            HStack(spacing: 8) {
                Image(systemName: iconName)
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(isGranted ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.warning)
                    .frame(width: 16)

                Text(label)
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }

            Spacer()

            if isGranted {
                HStack(spacing: 4) {
                    Circle()
                        .fill(PickyHubTheme.Colors.success)
                        .frame(width: 6, height: 6)
                    Text(l10n: "common.granted")
                        .pickyFont(size: 11, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.success)
                }
            } else {
                Button(action: {
                    if let url = URL(string: settingsURL) {
                        NSWorkspace.shared.open(url)
                    }
                }) {
                    Text(l10n: "common.grant")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textOnAction)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(PickyHubTheme.Colors.action)
                        )
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
        .padding(.vertical, 6)
    }




}

/// Shown in the setup card only after the daemon listed the models Pi can
/// authenticate and none came back: without a connected account every request
/// fails, so this is setup like the macOS permissions above.
struct CompanionPanelAIAccountPrerequisiteRow: View {
    /// Match the compact action and row insets of the adjacent permission prerequisites.
    private enum Metrics {
        static let actionHorizontalInset: CGFloat = 10
        static let rowVerticalInset: CGFloat = 6
    }

    let connectAccount: () -> Void

    var body: some View {
        HStack {
            HStack(spacing: 8) {
                Image(systemName: "person.crop.circle.badge.exclamationmark")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                    .frame(width: 16)

                VStack(alignment: .leading, spacing: 1) {
                    Text(l10n: "prereq.aiAccount.title")
                        .pickyFont(size: 13, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)

                    Text(l10n: "prereq.aiAccount.detail.missing")
                        .pickyFont(size: 10)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
            }

            Spacer()

            Button(action: connectAccount) {
                Text(l10n: "hud.error.connectAccount")
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textOnAction)
                    .padding(.horizontal, Metrics.actionHorizontalInset)
                    .padding(.vertical, DS.Spacing.space1)
                    .background(
                        Capsule()
                            .fill(PickyHubTheme.Colors.action)
                    )
            }
            .buttonStyle(.plain)
            .hoverAffordance()
            .accessibilityLabel(Text(l10n: "hud.error.connectAccount.accessibilityLabel"))
        }
        .padding(.vertical, Metrics.rowVerticalInset)
    }
}
