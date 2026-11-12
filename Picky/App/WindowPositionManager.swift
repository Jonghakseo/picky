//
//  WindowPositionManager.swift
//  Picky
//
//  Manages positioning the app window on the right edge of the screen
//  and shrinking overlapping windows from other apps via the Accessibility API.
//

import AppKit
import ApplicationServices
import ScreenCaptureKit

enum PermissionRequestPresentationDestination: Equatable {
    case alreadyGranted
    case systemPrompt
    case systemSettings
}

@MainActor
class WindowPositionManager {
    private static var hasAttemptedAccessibilitySystemPromptDuringCurrentLaunch = false
    private static var hasAttemptedScreenRecordingSystemPromptDuringCurrentLaunch = false
    private static let hasPreviouslyConfirmedScreenRecordingPermissionUserDefaultsKey = "com.learningbuddy.hasPreviouslyConfirmedScreenRecordingPermission"
    /// macOS shows its Screen Recording prompt once per app, not once per launch. Remembering
    /// that it was shown keeps a later launch from spending the first press on a prompt that
    /// never appears (seen in a macOS 27.0 guest: the button did nothing until pressed twice).
    private static let hasPresentedScreenRecordingSystemPromptUserDefaultsKey = "picky.hasPresentedScreenRecordingSystemPrompt"

    // MARK: - Accessibility Permission

    /// The catalog key for the permission's name as this Mac's System Settings shows it.
    /// macOS 27 renamed the Privacy & Security page from "Accessibility" to "Device Control and
    /// Data Access" (`ACCESSIBILITY` in SecurityPrivacyExtension's string table, read on 27.0);
    /// a row that still says Accessibility sends the user looking for a page that is not there.
    static func accessibilityPermissionTitleKey(
        operatingSystem: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion
    ) -> String {
        operatingSystem.majorVersion >= 27 ? "permission.accessibility.title.macOS27" : "permission.accessibility.title"
    }

    /// Returns true if the app has Accessibility permission.
    static func hasAccessibilityPermission() -> Bool {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }
        return AXIsProcessTrusted()
    }

    /// Presents exactly one permission path per tap: the system prompt on the first
    /// attempt, then System Settings on later attempts after macOS has already shown
    /// its one-time alert.
    @discardableResult
    static func requestAccessibilityPermission() -> PermissionRequestPresentationDestination {
        let presentationDestination = permissionRequestPresentationDestination(
            hasPermissionNow: hasAccessibilityPermission(),
            hasAttemptedSystemPrompt: hasAttemptedAccessibilitySystemPromptDuringCurrentLaunch
        )

        switch presentationDestination {
        case .alreadyGranted:
            return .alreadyGranted
        case .systemPrompt:
            hasAttemptedAccessibilitySystemPromptDuringCurrentLaunch = true
            do {
                _ = try PickySystemPermissionGateway.shared.requestAccessibilityAccess()
            } catch {
                PickyLog.notice(
                    .permission,
                    prefix: "🔐 Picky permission —",
                    message: "capability=accessibility requestFailed=true error=\(error.localizedDescription)"
                )
            }
        case .systemSettings:
            openAccessibilitySettings()
        }

        return presentationDestination
    }

    /// Opens System Settings to the Accessibility pane.
    static func openAccessibilitySettings() {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") else { return }
        NSWorkspace.shared.open(url)
    }

    /// Reveals the running app bundle in Finder so the user can drag it into
    /// the Accessibility list if it doesn't appear automatically.
    static func revealAppInFinder() {
        guard let appURL = Bundle.main.bundleURL as URL? else { return }
        NSWorkspace.shared.activateFileViewerSelecting([appURL])
    }

    // MARK: - Screen Recording Permission

    /// The catalog key for the permission's name as this Mac's System Settings shows it. Since
    /// macOS 15 the page is "Screen & System Audio Recording" (Korean "화면 및 시스템 오디오 녹음",
    /// read from System Settings on 27.0); earlier systems call it "Screen Recording".
    static func screenRecordingPermissionTitleKey(
        operatingSystem: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion
    ) -> String {
        operatingSystem.majorVersion >= 15 ? "permission.screenRecording.title.macOS15" : "permission.screenRecording.title"
    }

    /// Returns true if Screen Recording permission is granted.
    static func hasScreenRecordingPermission() -> Bool {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }
        let hasScreenRecordingPermissionNow = CGPreflightScreenCaptureAccess()
        if hasScreenRecordingPermissionNow {
            PickyRuntimeEnvironment.userDefaults.set(true, forKey: hasPreviouslyConfirmedScreenRecordingPermissionUserDefaultsKey)
        }
        return hasScreenRecordingPermissionNow
    }

    /// Returns true when the app should proceed with session launch without showing
    /// the permission gate again. This intentionally falls back to the last known
    /// granted state because CGPreflightScreenCaptureAccess() can sometimes return a
    /// false negative even though the user has already approved the app.
    static func shouldTreatScreenRecordingPermissionAsGrantedForSessionLaunch() -> Bool {
        shouldTreatScreenRecordingPermissionAsGrantedForSessionLaunch(
            hasScreenRecordingPermissionNow: hasScreenRecordingPermission(),
            hasPreviouslyConfirmedScreenRecordingPermission: PickyRuntimeEnvironment.userDefaults.bool(forKey: hasPreviouslyConfirmedScreenRecordingPermissionUserDefaultsKey)
        )
    }

    static func shouldTreatScreenRecordingPermissionAsGrantedForSessionLaunch(
        hasScreenRecordingPermissionNow: Bool,
        hasPreviouslyConfirmedScreenRecordingPermission: Bool
    ) -> Bool {
        hasScreenRecordingPermissionNow || hasPreviouslyConfirmedScreenRecordingPermission
    }

    /// Prompts the system dialog for Screen Recording permission.
    /// Uses the system prompt once, then opens System Settings on later attempts so
    /// the user never gets the prompt and the Settings pane at the same time.
    @discardableResult
    static func requestScreenRecordingPermission() -> PermissionRequestPresentationDestination {
        let defaults = PickyRuntimeEnvironment.userDefaults
        let promptedInAnEarlierLaunch = !hasAttemptedScreenRecordingSystemPromptDuringCurrentLaunch
            && defaults.bool(forKey: hasPresentedScreenRecordingSystemPromptUserDefaultsKey)
        let presentationDestination = permissionRequestPresentationDestination(
            hasPermissionNow: hasScreenRecordingPermission(),
            hasAttemptedSystemPrompt: hasAttemptedScreenRecordingSystemPromptDuringCurrentLaunch || promptedInAnEarlierLaunch
        )

        switch presentationDestination {
        case .alreadyGranted:
            return .alreadyGranted
        case .systemPrompt:
            hasAttemptedScreenRecordingSystemPromptDuringCurrentLaunch = true
            defaults.set(true, forKey: hasPresentedScreenRecordingSystemPromptUserDefaultsKey)
            do {
                _ = try PickySystemPermissionGateway.shared.requestScreenRecordingAccess()
            } catch {
                PickyLog.notice(
                    .permission,
                    prefix: "🔐 Picky permission —",
                    message: "capability=screenRecording requestFailed=true error=\(error.localizedDescription)"
                )
            }
        case .systemSettings:
            if promptedInAnEarlierLaunch {
                // Asking again keeps Picky in the Screen Recording list even if the earlier answer
                // was reset; macOS stays silent when it has already asked.
                hasAttemptedScreenRecordingSystemPromptDuringCurrentLaunch = true
                _ = try? PickySystemPermissionGateway.shared.requestScreenRecordingAccess()
            }
            openScreenRecordingSettings()
        }

        return presentationDestination
    }

    /// Opens System Settings to the Screen Recording pane.
    static func openScreenRecordingSettings() {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") else { return }
        NSWorkspace.shared.open(url)
    }

    static func permissionRequestPresentationDestination(
        hasPermissionNow: Bool,
        hasAttemptedSystemPrompt: Bool
    ) -> PermissionRequestPresentationDestination {
        if hasPermissionNow {
            return .alreadyGranted
        }

        if hasAttemptedSystemPrompt {
            return .systemSettings
        }

        return .systemPrompt
    }
}

// MARK: - NSScreen Extension

extension NSScreen {
    /// The CGDirectDisplayID for this screen.
    var displayID: CGDirectDisplayID {
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        return deviceDescription[key] as? CGDirectDisplayID ?? 0
    }
}
