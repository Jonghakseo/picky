//
//  PickyRemoteLock.swift
//  Picky
//
//  The phone and web channel's emergency lock as this Mac sees it (docs/remote-pwa-plan.md decision 26). A paired device
//  or the Telegram owner locks; only this Mac turns it back on (`hub.remoteLock.release`). The state lives in its own small
//  object so the Hub sidebar can show a mark on the remote access row without observing the whole controller.
//

import Combine
import Foundation

@MainActor
final class PickyRemoteLockState: ObservableObject {
    /// Non-nil only while the gateway says the channel is locked.
    @Published var status: PickyRemoteLockStatus?
    /// Turned back on, but the gateway could not write that down: a restart of the Mac would lock it again.
    @Published var releaseUnsaved = false

    var isLocked: Bool { status?.locked == true }

    /// For a Hub without remote access (no controller): never locked.
    static let none = PickyRemoteLockState()
}

/// What the Hub's lock card says about who locked it, when, and from where.
enum PickyRemoteLockPresentation {
    /// "Locked from Galaxy Z Fold" / "Locked by the Telegram owner" / nil when nobody is known.
    static func who(_ status: PickyRemoteLockStatus) -> String? {
        switch status.by {
        case .device(_, let name, _, _): L10n.t("settings.remote.lock.by.device", name)
        case .messenger: L10n.t("settings.remote.lock.by.telegram")
        case .unknown, nil: nil
        }
    }

    /// "Tailscale · 100.101.4.22" for a device; nil otherwise.
    static func origin(_ status: PickyRemoteLockStatus) -> String? {
        guard case .device(_, _, let ingress, let ip) = status.by else { return nil }
        let entrance = ingress.map { L10n.t(PickyRemoteIngressLabel.key($0)) }
        return [entrance, ip].compactMap { $0 }.joined(separator: " · ")
    }

    /// What locked means here: phones and the web are blocked, Telegram goes on only when it is on, and what to do first.
    static func body(telegramOn: Bool, hasDevices: Bool) -> String {
        [
            L10n.t("settings.remote.lock.body.blocked"),
            telegramOn ? L10n.t("settings.remote.lock.body.telegram") : nil,
            L10n.t(hasDevices ? "settings.remote.lock.body.devices" : "settings.remote.lock.body.noDevices"),
        ].compactMap { $0 }.joined(separator: " ")
    }

    /// The whole line under the card's title, in reading order.
    static func detail(_ status: PickyRemoteLockStatus, locale: Locale, now: Date = Date()) -> String {
        if status.unreadable || (status.by == nil && status.lockedAt == nil) { return L10n.t("settings.remote.lock.detailsUnknown") }
        var parts: [String] = []
        if let who = who(status) { parts.append(who) }
        if let lockedAt = status.lockedAt { parts.append(PickyHubRemoteDeviceFormatter.lockedAt(lockedAt, locale: locale, now: now)) }
        if let origin = origin(status), !origin.isEmpty { parts.append(origin) }
        return parts.joined(separator: " · ")
    }
}

/// The entrance names the pairing request shows, shared with the lock card and the activity list.
enum PickyRemoteIngressLabel {
    static func key(_ ingress: PickyRemotePairingIngress) -> String {
        switch ingress {
        case .local: "settings.remote.pair.approval.ingress.local"
        case .tailscale: "settings.remote.entrance.tailscale"
        case .cloudflare: "settings.remote.entrance.cloudflare"
        }
    }
}
