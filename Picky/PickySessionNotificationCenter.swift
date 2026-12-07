//
//  PickySessionNotificationCenter.swift
//  Picky
//
//  Notification delivery implementations extracted from
//  PickySessionViewModel.swift to keep that file under the size limit.
//  Behavior is unchanged; both conform to PickyNotificationDelivering
//  (declared in PickySessionViewModel.swift).
//

import Foundation
import UserNotifications

nonisolated enum PickyNotificationPresentationPolicy {
    static let foregroundOptions: UNNotificationPresentationOptions = [.banner, .list, .sound]
}

final class PickyNoopNotificationCenter: PickyNotificationDelivering {
    private(set) var delivered: [(title: String, body: String, identifier: String)] = []

    func deliver(title: String, body: String, identifier: String) {
        delivered.append((title, body, identifier))
    }
}

final class PickySystemNotificationCenter: PickyNotificationDelivering {
    func deliver(title: String, body: String, identifier: String) {
        deliver(title: title, subtitle: nil, body: body, identifier: identifier, playsSound: true)
    }

    /// The inbox's arrival banner: a subtitle under the title, and no sound because mail arrives quietly.
    /// `replacing` names an earlier banner to take down just before this one is added, so the two never show together.
    func deliver(
        title: String, subtitle: String?, body: String, identifier: String, playsSound: Bool, replacing: String? = nil
    ) {
        let center = UNUserNotificationCenter.current()
        let request = makeRequest(title: title, subtitle: subtitle, body: body, identifier: identifier, playsSound: playsSound)
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional:
                Self.add(request, to: center, replacing: replacing)
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound]) { granted, error in
                    if let error {
                        print("⚠️ Picky notification authorization failed: \(error.localizedDescription)")
                    }
                    guard granted else {
                        print("⚠️ Picky notification skipped: authorization denied")
                        return
                    }
                    Self.add(request, to: center, replacing: replacing)
                }
            case .denied:
                print("⚠️ Picky notification skipped: authorization denied")
            @unknown default:
                print("⚠️ Picky notification skipped: unsupported authorization status")
            }
        }
    }

    private func makeRequest(
        title: String, subtitle: String?, body: String, identifier: String, playsSound: Bool
    ) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = title
        if let subtitle { content.subtitle = subtitle }
        content.body = body
        content.sound = playsSound ? .default : nil
        return UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    }

    private static func add(_ request: UNNotificationRequest, to center: UNUserNotificationCenter, replacing: String? = nil) {
        if let replacing {
            center.removeDeliveredNotifications(withIdentifiers: [replacing])
            center.removePendingNotificationRequests(withIdentifiers: [replacing])
        }
        center.add(request) { error in
            if let error {
                print("⚠️ Picky notification delivery failed: \(error.localizedDescription)")
            }
        }
    }
}
