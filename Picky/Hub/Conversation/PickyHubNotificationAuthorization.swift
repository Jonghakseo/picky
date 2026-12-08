//
//  PickyHubNotificationAuthorization.swift
//  Picky
//
//  The macOS notification permission behind a card's "completion notification"
//  switch. The per-session switch only records a preference; whether macOS will
//  show the banner is the system's decision. This boundary lets the card ask
//  once, on an explicit "turn on", and read the answer later without prompting.
//

import AppKit
import Foundation
import UserNotifications

struct PickyHubNotificationAuthorization {
    enum Status: Equatable {
        /// macOS will show Picky's notifications.
        case allowed
        /// The user has not been asked yet. Asking is the only thing that can change this.
        case notDetermined
        /// Refused in System Settings, or the request failed. Only System Settings can change it.
        case denied
    }

    /// Reads the current answer. Never prompts.
    var currentStatus: () async -> Status
    /// Shows the macOS prompt when the answer is still open, then reports the result.
    var requestAuthorization: () async -> Status
    var openSystemSettings: () -> Void

    /// The production boundary. Outside a real app bundle, and under unit tests,
    /// it touches nothing: it reports `notDetermined` and refuses a request, so
    /// no code path can prompt from a test, a snapshot or a render.
    static let live = PickyHubNotificationAuthorization(
        currentStatus: { @MainActor in
            guard Self.canUseSystemNotifications else { return .notDetermined }
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            return Self.status(for: settings.authorizationStatus)
        },
        requestAuthorization: { @MainActor in
            guard Self.canUseSystemNotifications else { return .denied }
            let center = UNUserNotificationCenter.current()
            do {
                let granted = try await center.requestAuthorization(options: [.alert, .sound])
                if granted { return .allowed }
            } catch {
                print("⚠️ Picky notification authorization failed: \(error.localizedDescription)")
            }
            // Re-read, so a provisional grant or an earlier answer is not misreported.
            let settings = await center.notificationSettings()
            let status = Self.status(for: settings.authorizationStatus)
            return status == .notDetermined ? .denied : status
        },
        openSystemSettings: {
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects,
                  let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension") else { return }
            NSWorkspace.shared.open(url)
        }
    )

    private static var canUseSystemNotifications: Bool {
        PickyRuntimeEnvironment.allowsUserEnvironmentEffects && Bundle.main.bundleURL.pathExtension == "app"
    }

    private static func status(for status: UNAuthorizationStatus) -> Status {
        switch status {
        case .authorized, .provisional: .allowed
        case .notDetermined: .notDetermined
        case .denied: .denied
        @unknown default: .denied
        }
    }
}
