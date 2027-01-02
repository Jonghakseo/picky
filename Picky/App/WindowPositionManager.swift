//
//  WindowPositionManager.swift
//  Picky
//
//  Manages positioning the app window on the right edge of the screen
//  and shrinking overlapping windows from other apps via the Accessibility API.
//

import AppKit
import ApplicationServices

@MainActor
class WindowPositionManager {
    private static let hasPreviouslyConfirmedScreenRecordingPermissionUserDefaultsKey = "com.learningbuddy.hasPreviouslyConfirmedScreenRecordingPermission"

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

    // MARK: - Screen Recording Permission

    /// The catalog key for the permission's name as this Mac's System Settings shows it. Since
    /// macOS 15 the page is "Screen & System Audio Recording" (Korean "화면 및 시스템 오디오 녹음",
    /// read from System Settings on 27.0); earlier systems call it "Screen Recording".
    static func screenRecordingPermissionTitleKey(
        operatingSystem: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion
    ) -> String {
        operatingSystem.majorVersion >= 15 ? "permission.screenRecording.title.macOS15" : "permission.screenRecording.title"
    }

    /// Returns true if Screen Recording permission is granted, also right after the user allowed it
    /// while Picky was running.
    static func hasScreenRecordingPermission() -> Bool {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }
        let hasScreenRecordingPermissionNow = CGPreflightScreenCaptureAccess() || PickyScreenRecordingGrantEvidence.isVisible()
        if hasScreenRecordingPermissionNow {
            PickyRuntimeEnvironment.userDefaults.set(true, forKey: hasPreviouslyConfirmedScreenRecordingPermissionUserDefaultsKey)
        }
        return hasScreenRecordingPermissionNow
    }

    static func shouldTreatScreenRecordingPermissionAsGrantedForSessionLaunch(
        hasScreenRecordingPermissionNow: Bool,
        hasPreviouslyConfirmedScreenRecordingPermission: Bool
    ) -> Bool {
        hasScreenRecordingPermissionNow || hasPreviouslyConfirmedScreenRecordingPermission
    }
}
