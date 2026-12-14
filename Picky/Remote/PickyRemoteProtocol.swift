//
//  PickyRemoteProtocol.swift
//  Picky
//
//  Swift mirror of the hub <-> gateway wire contract defined in
//  `agentd/src/remote/hub-protocol.ts`. Example messages for both directions
//  live in `contracts/remote/hub/`; `PickyRemoteProtocolTests` decodes the
//  gateway direction and round-trips the hub direction against those files.
//
//  Keep this file free of UI and process concerns: it is pure wire shape.
//

import Foundation

enum PickyRemoteHubProtocol {
    /// Must match `HUB_PROTOCOL_VERSION` in `agentd/src/remote/hub-protocol.ts`.
    static let version = 3
}

// MARK: - Messenger channels (docs/remote-messenger-plan.md)

/// Must match `MessengerChannelIdSchema` in `agentd/src/remote/hub-protocol.ts`.
enum PickyRemoteMessengerChannel: String, Codable, Equatable, CaseIterable {
    case telegram
}

/// What the app hands the gateway for one channel. `credential` is the bot token
/// from the Keychain; it travels only over the loopback hub socket.
struct PickyRemoteMessengerConfig: Equatable {
    var channel: PickyRemoteMessengerChannel
    var enabled: Bool
    var credential: String?
    var notifyPickles: Bool
    var notifyWhileMacInUse: Bool
}

enum PickyRemoteMessengerState: String, Decodable, Equatable {
    case off
    case tokenRequired
    case connecting
    case awaitingOwner
    case connected
    case reconnecting
    case failed
}

/// Why a channel is reconnecting or failed. An unknown code from a newer gateway reads as `failed`.
enum PickyRemoteMessengerFailureCode: String, Decodable, Equatable {
    case unauthorized
    case conflict
    case rateLimited
    case network
    case invalidCredential
    case failed

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PickyRemoteMessengerFailureCode(rawValue: raw) ?? .failed
    }
}

struct PickyRemoteMessengerPerson: Decodable, Equatable {
    var name: String
    var username: String?
}

struct PickyRemoteMessengerOwner: Decodable, Equatable {
    var name: String
    var username: String?
    var approvedAt: Date
}

struct PickyRemoteMessengerCandidate: Decodable, Equatable {
    var name: String
    var username: String?
    var expiresAt: Date
}

struct PickyRemoteMessengerFailure: Decodable, Equatable {
    var code: PickyRemoteMessengerFailureCode
    var retryAt: Date?
}

struct PickyRemoteMessengerStatus: Decodable, Equatable {
    var channel: PickyRemoteMessengerChannel
    var state: PickyRemoteMessengerState
    var account: PickyRemoteMessengerPerson?
    var owner: PickyRemoteMessengerOwner?
    var candidates: [PickyRemoteMessengerCandidate]
    var failure: PickyRemoteMessengerFailure?
}

/// The gateway's answer to a typed connection code.
enum PickyRemoteMessengerApprovalResult: String, Decodable, Equatable {
    case approved
    case wrongCode
    case expired
    case exhausted
    case noCandidate
    case unavailable

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PickyRemoteMessengerApprovalResult(rawValue: raw) ?? .unavailable
    }
}

/// Why the gateway made no owner link: the channel already has an owner, or it is not running with a known bot.
/// An unknown reason from a newer gateway reads as `notConnected`.
enum PickyRemoteMessengerOwnerLinkUnavailable: String, Decodable, Equatable {
    case hasOwner
    case notConnected

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PickyRemoteMessengerOwnerLinkUnavailable(rawValue: raw) ?? .notConnected
    }
}

/// A one-time `https://t.me/<bot>?start=<code>` link: whoever opens it and presses Start becomes the owner.
struct PickyRemoteMessengerOwnerLink: Decodable, Equatable {
    var url: String
    var expiresAt: Date
}

/// The gateway's answer to `hub.messenger.ownerLink`.
enum PickyRemoteMessengerOwnerLinkAnswer: Equatable {
    case link(PickyRemoteMessengerOwnerLink)
    case unavailable(PickyRemoteMessengerOwnerLinkUnavailable)
}

// MARK: - Shared payloads

struct PickyRemoteDictationAvailability: Equatable, Codable {
    enum Reason: String, Equatable, Codable {
        case macPermission
        case macService
        case macUnavailable
    }

    var available: Bool
    /// Present only when `available == false`.
    var reason: Reason?

    static let availableNow = PickyRemoteDictationAvailability(available: true, reason: nil)

    static func unavailable(_ reason: Reason) -> PickyRemoteDictationAvailability {
        PickyRemoteDictationAvailability(available: false, reason: reason)
    }

    private enum CodingKeys: String, CodingKey {
        case available
        case reason
    }

    init(available: Bool, reason: Reason?) {
        self.available = available
        self.reason = available ? nil : reason
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        available = try container.decode(Bool.self, forKey: .available)
        reason = available ? nil : try container.decodeIfPresent(Reason.self, forKey: .reason)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(available, forKey: .available)
        if !available {
            try container.encode(reason ?? .macUnavailable, forKey: .reason)
        }
    }
}

struct PickyRemoteOverlayGroup: Equatable, Codable {
    var id: String
    var name: String
    var color: String
    var memberIds: [String]
}

struct PickyRemoteOverlayFolders: Equatable, Codable {
    var pinned: [String]
    var recent: [String]
    /// Most often started in lately first, never pinned (the Host's frequent folders).
    var frequent: [String] = []

    static let empty = PickyRemoteOverlayFolders(pinned: [], recent: [])
}

/// An upcoming run of a session-scoped Cron job, for the phone's room list
/// and scheduled line. The phone words the rule in its own language.
struct PickyRemoteCronSchedule: Equatable, Codable {
    var id: String
    var name: String
    /// ISO 8601 instant.
    var nextRunAt: String
    /// Cron expression; absent for a one-time run.
    var schedule: String?
    var once: Bool?
}

/// App-owned room state the session projection does not carry.
struct PickyRemoteOverlaySnapshot: Equatable, Codable {
    var activeSessionIds: [String]
    var archivedSessionIds: [String]
    var groups: [PickyRemoteOverlayGroup]
    var folders: PickyRemoteOverlayFolders
    /// Upcoming session Cron runs by Pickle id. Omitted on the wire when empty.
    var cronSchedules: [String: [PickyRemoteCronSchedule]] = [:]

    static let empty = PickyRemoteOverlaySnapshot(
        activeSessionIds: [],
        archivedSessionIds: [],
        groups: [],
        folders: .empty
    )
}

struct PickyRemoteDevice: Equatable, Codable, Identifiable {
    var id: String
    var name: String
    var createdAt: Date
    var lastSeenAt: Date?
    var online: Bool
    var pushEnabled: Bool
    /// Paired from a browser on this Mac. Absent on the wire for every other device.
    var local: Bool?
    /// Where its last connection came from; absent before it connected once, or from an older gateway.
    var lastIp: String?
    var lastIngress: String?
    /// The earliest the gateway revokes it for inactivity if the Mac stays reachable (docs/remote-pwa-plan.md decision 28);
    /// time with the Mac off, remote access off or locked moves it later. Absent from an older gateway.
    var autoRevokeAt: Date?

    var isLocal: Bool { local == true }
    /// "Tailscale Serve · 100.101.4.22", for the device list.
    var lastOrigin: String? {
        guard let lastIp else { return nil }
        guard let ingress = lastIngress.flatMap(PickyRemotePairingIngress.init(rawValue:)) else { return lastIp }
        return "\(L10n.t(PickyRemoteIngressLabel.key(ingress))) · \(lastIp)"
    }
}

// MARK: - Hub -> gateway

/// Reply to `gateway.request`. Two shapes share one `type`.
enum PickyRemoteHubResponse: Equatable {
    case ok(requestId: String, data: JSONValue?)
    case failure(requestId: String, code: String, message: String)
}

enum PickyHubToGatewayMessage: Equatable {
    /// `features`: what this app can do beyond its protocol version (`PickyRemoteHubFeature`), so a gateway from another
    /// build uses only what both know. Not encoded when empty, the way an app from before the list said nothing.
    case hello(protocolVersion: Int, appVersion: String, macName: String, features: [String] = [])
    /// Where the Host's session endpoint is; `url` is nil while the app knows no Host endpoint.
    case host(token: String, url: String?)
    case overlay(PickyRemoteOverlaySnapshot)
    /// `mainAgentDisplayName` is display data for the phone (room title, push title).
    /// It is optional on the wire so a gateway or app from before the rename still interoperates.
    case config(publicUrl: String?, dictation: PickyRemoteDictationAvailability, mainAgentDisplayName: String?)
    case pairingStart
    case pairingCancel
    /// The Mac's answer to `gateway.pairing.approval`: Connect or Decline.
    case pairingDecision(requestId: String, approve: Bool)
    /// "Open in browser": asks for a one-time loopback sign-in link (`gateway.localOpen`).
    case localOpenStart
    case devicesRevoke(deviceId: String)
    case devicesRename(deviceId: String, name: String)
    case messengerConfig(PickyRemoteMessengerConfig)
    case messengerApprove(channel: PickyRemoteMessengerChannel, code: String)
    case messengerResetOwner(channel: PickyRemoteMessengerChannel)
    /// Asks for a one-time owner link (`gateway.messenger.ownerLink`).
    case messengerOwnerLink(channel: PickyRemoteMessengerChannel)
    /// "Turn back on" for a phone and web channel a device or the messenger owner locked (`gateway.remoteLock`).
    case remoteLockRelease
    case response(PickyRemoteHubResponse)

    var type: String {
        switch self {
        case .hello: "hub.hello"
        case .host: "hub.host"
        case .overlay: "hub.overlay"
        case .config: "hub.config"
        case .pairingStart: "hub.pairing.start"
        case .pairingCancel: "hub.pairing.cancel"
        case .pairingDecision: "hub.pairing.decision"
        case .localOpenStart: "hub.localOpen.start"
        case .devicesRevoke: "hub.devices.revoke"
        case .devicesRename: "hub.devices.rename"
        case .messengerConfig: "hub.messenger.config"
        case .messengerApprove: "hub.messenger.approve"
        case .messengerResetOwner: "hub.messenger.resetOwner"
        case .messengerOwnerLink: "hub.messenger.ownerLink"
        case .remoteLockRelease: "hub.remoteLock.release"
        case .response: "hub.response"
        }
    }
}

extension PickyHubToGatewayMessage: Codable {
    private enum Key: String, CodingKey {
        case type
        case protocolVersion, appVersion, macName, features
        case approve
        case token, url
        case activeSessionIds, archivedSessionIds, groups, folders, cronSchedules
        case publicUrl, dictation, mainAgentDisplayName
        case deviceId, name
        case requestId, ok, data, error
        case channel, enabled, credential, notifications, code
    }

    private struct NotificationsPayload: Codable, Equatable {
        var pickles: Bool
        var whileMacInUse: Bool
    }

    private struct ErrorPayload: Codable, Equatable {
        var code: String
        var message: String
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "hub.hello":
            self = .hello(
                protocolVersion: try container.decode(Int.self, forKey: .protocolVersion),
                appVersion: try container.decode(String.self, forKey: .appVersion),
                macName: try container.decode(String.self, forKey: .macName),
                features: try container.decodeIfPresent([String].self, forKey: .features) ?? []
            )
        case "hub.host":
            self = .host(
                token: try container.decode(String.self, forKey: .token),
                url: try container.decodeIfPresent(String.self, forKey: .url)
            )
        case "hub.overlay":
            self = .overlay(PickyRemoteOverlaySnapshot(
                activeSessionIds: try container.decode([String].self, forKey: .activeSessionIds),
                archivedSessionIds: try container.decode([String].self, forKey: .archivedSessionIds),
                groups: try container.decode([PickyRemoteOverlayGroup].self, forKey: .groups),
                folders: try container.decode(PickyRemoteOverlayFolders.self, forKey: .folders),
                cronSchedules: try container.decodeIfPresent([String: [PickyRemoteCronSchedule]].self, forKey: .cronSchedules) ?? [:]
            ))
        case "hub.config":
            self = .config(
                publicUrl: try container.decodeIfPresent(String.self, forKey: .publicUrl),
                dictation: try container.decode(PickyRemoteDictationAvailability.self, forKey: .dictation),
                // A malformed name is dropped on its own; it must not fail the whole config.
                mainAgentDisplayName: (try? container.decodeIfPresent(String.self, forKey: .mainAgentDisplayName)) ?? nil
            )
        case "hub.pairing.start":
            self = .pairingStart
        case "hub.pairing.cancel":
            self = .pairingCancel
        case "hub.pairing.decision":
            self = .pairingDecision(
                requestId: try container.decode(String.self, forKey: .requestId),
                approve: try container.decode(Bool.self, forKey: .approve)
            )
        case "hub.localOpen.start":
            self = .localOpenStart
        case "hub.devices.revoke":
            self = .devicesRevoke(deviceId: try container.decode(String.self, forKey: .deviceId))
        case "hub.devices.rename":
            self = .devicesRename(
                deviceId: try container.decode(String.self, forKey: .deviceId),
                name: try container.decode(String.self, forKey: .name)
            )
        case "hub.messenger.config":
            let notifications = try container.decode(NotificationsPayload.self, forKey: .notifications)
            self = .messengerConfig(PickyRemoteMessengerConfig(
                channel: try container.decode(PickyRemoteMessengerChannel.self, forKey: .channel),
                enabled: try container.decode(Bool.self, forKey: .enabled),
                credential: try container.decodeIfPresent(String.self, forKey: .credential),
                notifyPickles: notifications.pickles,
                notifyWhileMacInUse: notifications.whileMacInUse
            ))
        case "hub.messenger.approve":
            self = .messengerApprove(
                channel: try container.decode(PickyRemoteMessengerChannel.self, forKey: .channel),
                code: try container.decode(String.self, forKey: .code)
            )
        case "hub.messenger.resetOwner":
            self = .messengerResetOwner(channel: try container.decode(PickyRemoteMessengerChannel.self, forKey: .channel))
        case "hub.messenger.ownerLink":
            self = .messengerOwnerLink(channel: try container.decode(PickyRemoteMessengerChannel.self, forKey: .channel))
        case "hub.remoteLock.release":
            self = .remoteLockRelease
        case "hub.response":
            let requestId = try container.decode(String.self, forKey: .requestId)
            if try container.decode(Bool.self, forKey: .ok) {
                self = .response(.ok(requestId: requestId, data: try container.decodeIfPresent(JSONValue.self, forKey: .data)))
            } else {
                let error = try container.decode(ErrorPayload.self, forKey: .error)
                self = .response(.failure(requestId: requestId, code: error.code, message: error.message))
            }
        default:
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "Unknown hub message type: \(type)"
            ))
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: Key.self)
        try container.encode(type, forKey: .type)
        switch self {
        case .hello(let protocolVersion, let appVersion, let macName, let features):
            try container.encode(protocolVersion, forKey: .protocolVersion)
            try container.encode(appVersion, forKey: .appVersion)
            try container.encode(macName, forKey: .macName)
            if !features.isEmpty { try container.encode(features, forKey: .features) }
        case .host(let token, let url):
            try container.encode(token, forKey: .token)
            try container.encodeIfPresent(url, forKey: .url)
        case .overlay(let overlay):
            try container.encode(overlay.activeSessionIds, forKey: .activeSessionIds)
            try container.encode(overlay.archivedSessionIds, forKey: .archivedSessionIds)
            try container.encode(overlay.groups, forKey: .groups)
            try container.encode(overlay.folders, forKey: .folders)
            if !overlay.cronSchedules.isEmpty {
                try container.encode(overlay.cronSchedules, forKey: .cronSchedules)
            }
        case .config(let publicUrl, let dictation, let mainAgentDisplayName):
            try container.encodeIfPresent(publicUrl, forKey: .publicUrl)
            try container.encode(dictation, forKey: .dictation)
            try container.encodeIfPresent(mainAgentDisplayName.map(PickyMainAgentNamePolicy.displayName), forKey: .mainAgentDisplayName)
        case .pairingStart, .pairingCancel, .localOpenStart, .remoteLockRelease:
            break
        case .pairingDecision(let requestId, let approve):
            try container.encode(requestId, forKey: .requestId)
            try container.encode(approve, forKey: .approve)
        case .devicesRevoke(let deviceId):
            try container.encode(deviceId, forKey: .deviceId)
        case .devicesRename(let deviceId, let name):
            try container.encode(deviceId, forKey: .deviceId)
            try container.encode(name, forKey: .name)
        case .messengerConfig(let config):
            try container.encode(config.channel, forKey: .channel)
            try container.encode(config.enabled, forKey: .enabled)
            try container.encodeIfPresent(config.credential, forKey: .credential)
            try container.encode(
                NotificationsPayload(pickles: config.notifyPickles, whileMacInUse: config.notifyWhileMacInUse),
                forKey: .notifications
            )
        case .messengerApprove(let channel, let code):
            try container.encode(channel, forKey: .channel)
            try container.encode(code, forKey: .code)
        case .messengerResetOwner(let channel), .messengerOwnerLink(let channel):
            try container.encode(channel, forKey: .channel)
        case .response(.ok(let requestId, let data)):
            try container.encode(requestId, forKey: .requestId)
            try container.encode(true, forKey: .ok)
            try container.encodeIfPresent(data, forKey: .data)
        case .response(.failure(let requestId, let code, let message)):
            try container.encode(requestId, forKey: .requestId)
            try container.encode(false, forKey: .ok)
            try container.encode(ErrorPayload(code: code, message: message), forKey: .error)
        }
    }
}

// MARK: - Gateway -> hub

/// App-owned actions the gateway asks the hub to run for a paired device. A new Pickle, archive, and restore are not among
/// them: the gateway sends those to the Host.
enum PickyRemoteHubRequest: Equatable {
    /// `contextId` is set by a messenger channel so it can match the reply to its request, and `channel` names
    /// that channel for the main agent's prompt. A phone sends neither. The name passes through as is, so a
    /// messenger this app does not know yet is still named; agentd checks its shape (`remote-context.ts`).
    /// `replyTo` is the earlier message the text replies to (a phone's Reply, a Telegram reply); the context packet carries it.
    case mainSend(text: String, contextId: String?, channel: String? = nil, replyTo: PickyReplyReference? = nil)
    case mainAbort
    case mainAnswer(requestId: String, value: JSONValue)
    case dictationTranscribe(filePath: String, mime: String)
    /// Starts a new main conversation, as the app's New conversation control does (a messenger's `/new`).
    case mainNew
    /// Whether someone is using this Mac, asked by the gateway itself before a Pickle push.
    case macPresence
}

extension PickyRemoteHubRequest: Decodable {
    private enum Key: String, CodingKey {
        case type, text, requestId, value, filePath, mime, contextId, channel, replyTo
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "main.send":
            self = .mainSend(
                text: try container.decode(String.self, forKey: .text),
                contextId: try container.decodeIfPresent(String.self, forKey: .contextId),
                channel: try container.decodeIfPresent(String.self, forKey: .channel),
                replyTo: try container.decodeIfPresent(PickyReplyReference.self, forKey: .replyTo)
            )
        case "main.abort":
            self = .mainAbort
        case "main.new":
            self = .mainNew
        case "main.answer":
            self = .mainAnswer(
                requestId: try container.decode(String.self, forKey: .requestId),
                value: try container.decodeIfPresent(JSONValue.self, forKey: .value) ?? .null
            )
        case "dictation.transcribe":
            self = .dictationTranscribe(
                filePath: try container.decode(String.self, forKey: .filePath),
                mime: try container.decode(String.self, forKey: .mime)
            )
        case "mac.presence":
            self = .macPresence
        default:
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "Unknown hub request type: \(type)"
            ))
        }
    }
}

enum PickyRemotePairingEndReason: String, Equatable, Decodable {
    case paired
    case expired
    case cancelled
    case exhausted
    /// The Mac declined the device (only after `pairingApproval`).
    case rejected
    /// Nobody answered in time, or the phone never came back for its device.
    case approvalExpired
    /// The phone cancelled while it waited.
    case withdrawn
    /// Connect was pressed but the phone never came for its device (or it could not be stored).
    case unclaimed
}

/// What this app tells the gateway it can do (`hub.hello.features`).
enum PickyRemoteHubFeature {
    /// Shows a right pairing code's device and answers with `hub.pairing.decision`.
    static let pairingApproval = "pairingApproval"
    /// Shows a locked phone and web channel and turns it back on with `hub.remoteLock.release`. Without it the gateway
    /// refuses to lock while this app is connected.
    static let remoteLock = "remoteLock"
}

/// Who locked the phone and web channel (`gateway.remoteLock`).
enum PickyRemoteLockActor: Equatable {
    case device(id: String, name: String, ingress: PickyRemotePairingIngress?, ip: String)
    case messenger(channel: String)
    /// A kind a newer gateway names.
    case unknown
}

/// The phone and web channel's emergency lock as the gateway reports it. `lockedAt` and `by` are nil when its state file
/// could not be read (`unreadable`); it still counts as locked until the Mac turns it back on.
struct PickyRemoteLockStatus: Equatable, Decodable {
    var locked: Bool
    var lockedAt: Date?
    var by: PickyRemoteLockActor?
    var unreadable: Bool
    /// The state in force (locked, or turned back on) is not written to disk yet: a restart of the Mac would bring back the
    /// previous one. The gateway keeps trying.
    var unsaved: Bool

    init(locked: Bool, lockedAt: Date? = nil, by: PickyRemoteLockActor? = nil, unreadable: Bool = false, unsaved: Bool = false) {
        self.locked = locked
        self.lockedAt = lockedAt
        self.by = by
        self.unreadable = unreadable
        self.unsaved = unsaved
    }

    private enum CodingKeys: String, CodingKey {
        case locked, lockedAt, by, unreadable, unsaved
    }

    private enum ActorKeys: String, CodingKey {
        case kind, deviceId, deviceName, ingress, ip, channel
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        locked = try container.decode(Bool.self, forKey: .locked)
        lockedAt = (try? container.decodeIfPresent(Date.self, forKey: .lockedAt)) ?? nil
        unreadable = ((try? container.decodeIfPresent(Bool.self, forKey: .unreadable)) ?? nil) ?? false
        unsaved = ((try? container.decodeIfPresent(Bool.self, forKey: .unsaved)) ?? nil) ?? false
        if container.contains(.by), let actor = try? container.nestedContainer(keyedBy: ActorKeys.self, forKey: .by) {
            switch try? actor.decode(String.self, forKey: .kind) {
            case "device":
                by = .device(
                    id: try actor.decode(String.self, forKey: .deviceId),
                    name: try actor.decode(String.self, forKey: .deviceName),
                    ingress: (try? actor.decodeIfPresent(PickyRemotePairingIngress.self, forKey: .ingress)) ?? nil,
                    ip: try actor.decode(String.self, forKey: .ip)
                )
            case "messenger":
                by = .messenger(channel: (try? actor.decode(String.self, forKey: .channel)) ?? "telegram")
            default:
                by = .unknown
            }
        } else {
            by = nil
        }
    }
}

/// Where a pairing request came in; nil when the gateway does not know the entrance.
enum PickyRemotePairingIngress: String, Equatable, Decodable {
    /// A browser on this Mac.
    case local
    case tailscale
    case cloudflare
}

/// A right pairing code, waiting for Connect on this Mac (`gateway.pairing.approval`).
struct PickyRemotePairingApprovalRequest: Equatable, Decodable {
    var requestId: String
    /// What the phone calls itself: typed on the phone, shown as plain text.
    var deviceName: String
    /// Browser and OS, e.g. `Chrome · Android`.
    var browser: String
    var ingress: PickyRemotePairingIngress?
    var clientIp: String
    /// The number the phone shows too.
    var confirmCode: String
    var expiresAt: Date
    /// The same code was entered again while this request waited: someone else may have typed it first.
    var contested: Bool

    init(
        requestId: String, deviceName: String, browser: String, ingress: PickyRemotePairingIngress?,
        clientIp: String, confirmCode: String, expiresAt: Date, contested: Bool = false
    ) {
        self.requestId = requestId
        self.deviceName = deviceName
        self.browser = browser
        self.ingress = ingress
        self.clientIp = clientIp
        self.confirmCode = confirmCode
        self.expiresAt = expiresAt
        self.contested = contested
    }

    private enum CodingKeys: String, CodingKey {
        case requestId, deviceName, browser, ingress, clientIp, confirmCode, expiresAt, contested
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try container.decode(String.self, forKey: .requestId)
        deviceName = try container.decode(String.self, forKey: .deviceName)
        browser = try container.decode(String.self, forKey: .browser)
        // An entrance a newer gateway names is shown as unknown rather than dropping the request.
        ingress = (try? container.decodeIfPresent(PickyRemotePairingIngress.self, forKey: .ingress)) ?? nil
        clientIp = try container.decode(String.self, forKey: .clientIp)
        confirmCode = try container.decode(String.self, forKey: .confirmCode)
        expiresAt = try container.decode(Date.self, forKey: .expiresAt)
        contested = ((try? container.decodeIfPresent(Bool.self, forKey: .contested)) ?? nil) ?? false
    }
}

enum PickyGatewayToHubMessage: Equatable {
    case hello(protocolVersion: Int, version: String, port: Int)
    case pairing(code: String, expiresAt: Date, url: String?)
    case pairingEnded(reason: PickyRemotePairingEndReason, deviceName: String?)
    case pairingApproval(PickyRemotePairingApprovalRequest)
    case devices([PickyRemoteDevice])
    /// One-time `http://127.0.0.1:<port>/api/local-open?token=...` for this Mac's default browser.
    case localOpen(url: String)
    /// `deviceId` is the phone the request runs for; nil for the gateway's own questions (`mac.presence`).
    case request(requestId: String, deviceId: String?, request: PickyRemoteHubRequest)
    case messengerStatus(PickyRemoteMessengerStatus)
    case messengerApproval(channel: PickyRemoteMessengerChannel, result: PickyRemoteMessengerApprovalResult)
    case messengerOwnerLink(channel: PickyRemoteMessengerChannel, answer: PickyRemoteMessengerOwnerLinkAnswer)
    /// The phone and web channel's lock, after `hub.hello` and on every change.
    case remoteLock(PickyRemoteLockStatus)
}

extension PickyGatewayToHubMessage: Decodable {
    private enum Key: String, CodingKey {
        case type, protocolVersion, version, port
        case code, expiresAt, url, reason, deviceName
        case devices, requestId, deviceId, request
        case status, channel, result, link, unavailable
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "gateway.hello":
            self = .hello(
                protocolVersion: try container.decode(Int.self, forKey: .protocolVersion),
                version: try container.decode(String.self, forKey: .version),
                port: try container.decode(Int.self, forKey: .port)
            )
        case "gateway.pairing":
            self = .pairing(
                code: try container.decode(String.self, forKey: .code),
                expiresAt: try container.decode(Date.self, forKey: .expiresAt),
                url: try container.decodeIfPresent(String.self, forKey: .url)
            )
        case "gateway.pairing.ended":
            self = .pairingEnded(
                reason: try container.decode(PickyRemotePairingEndReason.self, forKey: .reason),
                deviceName: try container.decodeIfPresent(String.self, forKey: .deviceName)
            )
        case "gateway.pairing.approval":
            self = .pairingApproval(try PickyRemotePairingApprovalRequest(from: decoder))
        case "gateway.devices":
            self = .devices(try container.decode([PickyRemoteDevice].self, forKey: .devices))
        case "gateway.localOpen":
            self = .localOpen(url: try container.decode(String.self, forKey: .url))
        case "gateway.request":
            self = .request(
                requestId: try container.decode(String.self, forKey: .requestId),
                deviceId: try container.decodeIfPresent(String.self, forKey: .deviceId),
                request: try container.decode(PickyRemoteHubRequest.self, forKey: .request)
            )
        case "gateway.messenger.status":
            self = .messengerStatus(try container.decode(PickyRemoteMessengerStatus.self, forKey: .status))
        case "gateway.messenger.approval":
            self = .messengerApproval(
                channel: try container.decode(PickyRemoteMessengerChannel.self, forKey: .channel),
                result: try container.decode(PickyRemoteMessengerApprovalResult.self, forKey: .result)
            )
        case "gateway.messenger.ownerLink":
            let channel = try container.decode(PickyRemoteMessengerChannel.self, forKey: .channel)
            if let link = try container.decodeIfPresent(PickyRemoteMessengerOwnerLink.self, forKey: .link) {
                self = .messengerOwnerLink(channel: channel, answer: .link(link))
            } else {
                self = .messengerOwnerLink(
                    channel: channel,
                    answer: .unavailable(try container.decode(PickyRemoteMessengerOwnerLinkUnavailable.self, forKey: .unavailable))
                )
            }
        case "gateway.remoteLock":
            self = .remoteLock(try PickyRemoteLockStatus(from: decoder))
        default:
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "Unknown gateway message type: \(type)"
            ))
        }
    }
}

// MARK: - Codec

enum PickyRemoteProtocolCodec {
    static func decodeGatewayMessage(_ data: Data) throws -> PickyGatewayToHubMessage {
        try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyGatewayToHubMessage.self, from: data)
    }

    static func encodeHubMessage(_ message: PickyHubToGatewayMessage) throws -> Data {
        try JSONEncoder.pickyAgentProtocolEncoder().encode(message)
    }
}

/// Error codes the hub replies with. They match the codes listed in
/// `agentd/src/remote/hub-protocol.ts` for `dictation.transcribe` plus the
/// generic codes the gateway maps to a user-facing message.
enum PickyRemoteHubErrorCode {
    static let macUnavailable = "macUnavailable"
    static let macPermission = "macPermission"
    static let macService = "macService"
    static let noSpeech = "noSpeech"
    static let failed = "failed"
    static let invalidRequest = "invalidRequest"
}
