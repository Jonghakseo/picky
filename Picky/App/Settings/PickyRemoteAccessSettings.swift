//
//  PickyRemoteAccessSettings.swift
//  Picky
//
//  Persisted configuration for remote phone access (docs/remote-pwa-plan.md).
//  Off by default: nothing listens and no process is launched until the user
//  turns it on in Settings.
//

import Foundation

/// How the phone reaches this Mac. Picky never operates a network of its own:
/// it points at the user's tailnet or tunnel, or runs the user's own
/// `cloudflared` for a temporary address.
enum PickyRemoteEntrance: String, Codable, CaseIterable, Identifiable {
    /// Tailscale Serve on the user's own tailnet. Picky can toggle the serve
    /// mapping with the Tailscale CLI, but only when the user presses a button.
    case tailscale
    /// Cloudflare, either a temporary address Picky opens with `cloudflared`
    /// or a tunnel on the user's domain (see `PickyRemoteCloudflareMode`).
    case cloudflare
    /// Loopback only. Useful for testing the PWA on this Mac's browser.
    case localOnly

    var id: String { rawValue }

    var titleKey: String {
        switch self {
        case .tailscale: "settings.remote.entrance.tailscale"
        case .cloudflare: "settings.remote.entrance.cloudflare"
        case .localOnly: "settings.remote.entrance.localOnly"
        }
    }
}

/// Where the Cloudflare entrance's address comes from.
enum PickyRemoteCloudflareMode: String, Codable, CaseIterable, Identifiable {
    /// Picky runs `cloudflared tunnel --url` (a Quick Tunnel) while remote access
    /// is on. No account or domain, but the `trycloudflare.com` address changes
    /// every time the tunnel starts, so phones have to pair again.
    case quick
    /// A named tunnel the user runs on their own domain; Picky stores the URL.
    case custom

    var id: String { rawValue }

    var titleKey: String {
        switch self {
        case .quick: "settings.remote.cloudflare.mode.quick"
        case .custom: "settings.remote.cloudflare.mode.custom"
        }
    }
}

/// Where Pickle notifications go while the phone app and Telegram could both send
/// them (docs/remote-pwa-plan.md "알림"). The gateway reads it from this file,
/// so a background Host follows it with the app closed. With only one channel
/// able to send, that one sends whatever this says.
enum PickyRemoteNotificationChannel: String, Codable, CaseIterable, Identifiable {
    case both
    /// The phone app's Web Push.
    case web
    case telegram

    var id: String { rawValue }

    var titleKey: String {
        switch self {
        case .both: "settings.remote.notificationChannel.both"
        case .web: "settings.remote.notificationChannel.web"
        case .telegram: "settings.remote.notificationChannel.telegram"
        }
    }
}

/// A messenger channel's settings (docs/remote-messenger-plan.md). The bot token
/// is not here: it lives in the Keychain (`PickySecretAccount.telegramBotToken`).
struct PickyRemoteMessengerSettings: Codable, Equatable {
    var enabled: Bool
    /// Pickle finished, stopped, or waiting for an answer.
    var notifyPickles: Bool
    /// Also while someone uses the Mac. Off follows the web push rule: only while nobody does.
    var notifyWhileMacInUse: Bool

    static let defaults = PickyRemoteMessengerSettings(enabled: false, notifyPickles: true, notifyWhileMacInUse: false)

    init(enabled: Bool = false, notifyPickles: Bool = true, notifyWhileMacInUse: Bool = false) {
        self.enabled = enabled
        self.notifyPickles = notifyPickles
        self.notifyWhileMacInUse = notifyWhileMacInUse
    }

    enum CodingKeys: String, CodingKey {
        case enabled, notifyPickles, notifyWhileMacInUse
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = Self.defaults
        enabled = (try? container.decodeIfPresent(Bool.self, forKey: .enabled)) ?? defaults.enabled
        notifyPickles = (try? container.decodeIfPresent(Bool.self, forKey: .notifyPickles)) ?? defaults.notifyPickles
        notifyWhileMacInUse = (try? container.decodeIfPresent(Bool.self, forKey: .notifyWhileMacInUse)) ?? defaults.notifyWhileMacInUse
    }
}

struct PickyRemoteAccessSettings: Codable, Equatable {
    /// The web channel's switch (the PWA, this Mac's browser, paired phones). The
    /// key predates the messenger channels, which is why it is not called `web`.
    /// The gateway process runs while this or a messenger is on (`needsGateway`).
    var enabled: Bool
    var entrance: PickyRemoteEntrance
    var cloudflareMode: PickyRemoteCloudflareMode
    /// Public https origin for the Cloudflare entrance, without a trailing slash.
    var cloudflareURL: String
    /// Loopback port for the gateway process.
    var port: Int
    /// Holds a `ProcessInfo` activity so the Mac does not idle-sleep while the
    /// phone may need it. Only active while remote access is actually running.
    var keepAwake: Bool
    /// The Telegram channel (docs/remote-messenger-plan.md).
    var telegram: PickyRemoteMessengerSettings
    /// Where Pickle notifications go while the web and Telegram are both on.
    var notificationChannel: PickyRemoteNotificationChannel
    /// A pairing from the user's tailnet or this Mac's own browser connects without Connect on the Mac
    /// (docs/remote-pwa-plan.md decision 25). Off by default. The gateway reads it from this file and decides
    /// which requests count (`pairingTrust` in agentd/src/gateway/ingress.ts); the Cloudflare entrance always asks.
    var trustedNetworkPairing: Bool
    /// The phone and web may answer a Vault use approval with "Always allow" (docs/remote-pwa-plan.md decision 15). Off by
    /// default. The gateway reads it from this file, offers it on the phone's card and takes the answer only while it is
    /// on; Telegram never offers it.
    var webVaultAlwaysAllow: Bool

    static let defaultPort = 17640
    static let portRange: ClosedRange<Int> = 1024...65535

    static let defaults = PickyRemoteAccessSettings(
        enabled: false,
        entrance: .tailscale,
        cloudflareMode: .quick,
        cloudflareURL: "",
        port: defaultPort,
        keepAwake: false,
        telegram: .defaults,
        notificationChannel: .both,
        trustedNetworkPairing: false,
        webVaultAlwaysAllow: false
    )

    /// A saved tunnel address means the user already runs their own tunnel;
    /// otherwise the temporary address is the one that works without setup.
    static func defaultCloudflareMode(cloudflareURL: String) -> PickyRemoteCloudflareMode {
        cloudflareURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? .quick : .custom
    }

    init(
        enabled: Bool = false,
        entrance: PickyRemoteEntrance = .tailscale,
        cloudflareMode: PickyRemoteCloudflareMode? = nil,
        cloudflareURL: String = "",
        port: Int = PickyRemoteAccessSettings.defaultPort,
        keepAwake: Bool = false,
        telegram: PickyRemoteMessengerSettings = .defaults,
        notificationChannel: PickyRemoteNotificationChannel = .both,
        trustedNetworkPairing: Bool = false,
        webVaultAlwaysAllow: Bool = false
    ) {
        self.enabled = enabled
        self.entrance = entrance
        self.cloudflareMode = cloudflareMode ?? Self.defaultCloudflareMode(cloudflareURL: cloudflareURL)
        self.cloudflareURL = cloudflareURL
        self.port = PickyRemoteAccessSettings.clampedPort(port)
        self.keepAwake = keepAwake
        self.telegram = telegram
        self.notificationChannel = notificationChannel
        self.trustedNetworkPairing = trustedNetworkPairing
        self.webVaultAlwaysAllow = webVaultAlwaysAllow
    }

    enum CodingKeys: String, CodingKey {
        case enabled, entrance, cloudflareMode, cloudflareURL, port, keepAwake, telegram, notificationChannel, trustedNetworkPairing, webVaultAlwaysAllow
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = PickyRemoteAccessSettings.defaults
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? defaults.enabled
        // An unknown entrance (older or newer build) falls back to the default
        // rather than failing the whole settings file.
        entrance = (try? container.decodeIfPresent(PickyRemoteEntrance.self, forKey: .entrance)) ?? defaults.entrance
        cloudflareURL = try container.decodeIfPresent(String.self, forKey: .cloudflareURL) ?? defaults.cloudflareURL
        cloudflareMode = (try? container.decodeIfPresent(PickyRemoteCloudflareMode.self, forKey: .cloudflareMode))
            ?? Self.defaultCloudflareMode(cloudflareURL: cloudflareURL)
        port = Self.clampedPort(try container.decodeIfPresent(Int.self, forKey: .port) ?? defaults.port)
        keepAwake = try container.decodeIfPresent(Bool.self, forKey: .keepAwake) ?? defaults.keepAwake
        // A damaged messenger entry must not cost the user the rest of remote access.
        telegram = (try? container.decodeIfPresent(PickyRemoteMessengerSettings.self, forKey: .telegram)) ?? defaults.telegram
        // An unknown value (a newer build's) is the default, as the gateway reads it.
        notificationChannel = (try? container.decodeIfPresent(PickyRemoteNotificationChannel.self, forKey: .notificationChannel)) ?? defaults.notificationChannel
        // Anything but a saved `true` (missing, another type) is off, as the gateway reads it.
        trustedNetworkPairing = ((try? container.decodeIfPresent(Bool.self, forKey: .trustedNetworkPairing)) ?? nil) ?? false
        // The same rule: a missing, damaged or non-boolean value is off, as the gateway reads it.
        webVaultAlwaysAllow = ((try? container.decodeIfPresent(Bool.self, forKey: .webVaultAlwaysAllow)) ?? nil) ?? false
    }

    /// The entrance lets the switch mean something: the Cloudflare entrance always asks on the Mac.
    var offersTrustedNetworkPairing: Bool {
        entrance != .cloudflare
    }

    /// Both channels could send Pickle notifications, so the user picks where they go.
    var offersNotificationChannel: Bool {
        enabled && telegram.enabled && telegram.notifyPickles
    }

    /// Whether the gateway process has to run: for the web, a messenger, or both.
    var needsGateway: Bool {
        enabled || telegram.enabled
    }

    static func clampedPort(_ value: Int) -> Int {
        portRange.contains(value) ? value : defaultPort
    }

    /// Whether Picky itself has to run `cloudflared` for these settings.
    var usesQuickTunnel: Bool {
        enabled && entrance == .cloudflare && cloudflareMode == .quick
    }

    /// The https origin the phone opens, or `nil` when the entrance has no
    /// address yet. Drives pairing URLs and Web Push.
    func publicURL(tailscaleHostname: String?, quickTunnelURL: String? = nil) -> String? {
        switch entrance {
        case .tailscale:
            guard let host = tailscaleHostname?.trimmingCharacters(in: .whitespacesAndNewlines), !host.isEmpty else { return nil }
            return "https://\(host)"
        case .cloudflare:
            switch cloudflareMode {
            case .quick: return quickTunnelURL.flatMap { Self.normalizedPublicURL($0) }
            case .custom: return Self.normalizedPublicURL(cloudflareURL)
            }
        case .localOnly:
            return nil
        }
    }

    /// Accepts what a user realistically pastes (trailing slash, missing
    /// scheme) and returns a bare https origin, or `nil` when it is not usable.
    static func normalizedPublicURL(_ raw: String) -> String? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        guard !trimmed.isEmpty else { return nil }
        if !trimmed.contains("://") { trimmed = "https://\(trimmed)" }
        guard let components = URLComponents(string: trimmed),
              components.scheme == "https",
              let host = components.host,
              !host.isEmpty
        else { return nil }
        var normalized = "https://\(host)"
        if let port = components.port { normalized += ":\(port)" }
        let path = components.path
        if !path.isEmpty, path != "/" { normalized += path }
        return normalized
    }
}
