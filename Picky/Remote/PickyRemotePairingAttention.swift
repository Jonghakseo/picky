//
//  PickyRemotePairingAttention.swift
//  Picky
//
//  A device asked to pair while the remote access page is not in front of the user: the phone already says "Confirm on
//  your Mac", so the Mac must say where. Nothing is brought forward on its own (a phone never moves the Mac's windows).
//  Instead the Dock icon asks for attention once and, when macOS banners are already allowed, a banner names the device;
//  clicking it opens Hub > Remote access (`PickyNotificationHubRoute`). The banner goes away when the request settles.
//  No permission prompt is ever opened for this: a request that came from a phone must not raise one.
//

import AppKit
import UserNotifications

@MainActor
protocol PickyRemotePairingAttending: AnyObject {
    /// A request waits for Connect.
    func requestArrived(_ request: PickyRemotePairingApprovalRequest)
    /// It was answered, ended, or the sheet closed.
    func requestSettled()
}

@MainActor
final class PickyRemotePairingAttention: PickyRemotePairingAttending {
    nonisolated static let bannerIdentifier = "remote-pairing-approval"

    /// True while the Hub (and with it the pairing sheet, a Hub-wide modal) is the window the user is looking at.
    private let isSheetInFront: () -> Bool
    private let postBanner: (_ title: String, _ body: String) -> Void
    private let removeBanner: () -> Void
    private var attentionRequest: Int?

    init(
        isSheetInFront: @escaping () -> Bool = PickyRemotePairingAttention.hubIsInFront,
        postBanner: @escaping (_ title: String, _ body: String) -> Void = PickyRemotePairingAttention.postBannerIfAllowed,
        removeBanner: @escaping () -> Void = PickyRemotePairingAttention.removeDeliveredBanner
    ) {
        self.isSheetInFront = isSheetInFront
        self.postBanner = postBanner
        self.removeBanner = removeBanner
    }

    func requestArrived(_ request: PickyRemotePairingApprovalRequest) {
        guard !isSheetInFront() else { return }
        postBanner(
            L10n.t("settings.remote.pair.approval.banner.title"),
            L10n.t("settings.remote.pair.approval.banner.body", request.deviceName, request.confirmCode)
        )
        if let attentionRequest { NSApp.cancelUserAttentionRequest(attentionRequest) }
        // Bounces the Dock icon once while Picky is not the active app; a no-op otherwise.
        attentionRequest = NSApp.requestUserAttention(.informationalRequest)
    }

    func requestSettled() {
        removeBanner()
        if let attentionRequest { NSApp.cancelUserAttentionRequest(attentionRequest) }
        attentionRequest = nil
    }

    static func hubIsInFront() -> Bool {
        guard NSApp.isActive, let window = NSApp.keyWindow as? PickyHubWindow else { return false }
        return window.isVisible && !window.isMiniaturized && window.occlusionState.contains(.visible)
    }

    nonisolated static func postBannerIfAllowed(title: String, body: String) {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            center.add(UNNotificationRequest(identifier: bannerIdentifier, content: content, trigger: nil))
        }
    }

    nonisolated static func removeDeliveredBanner() {
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [bannerIdentifier])
        center.removePendingNotificationRequests(withIdentifiers: [bannerIdentifier])
    }
}
