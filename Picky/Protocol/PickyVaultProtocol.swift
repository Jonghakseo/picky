//
//  PickyVaultProtocol.swift
//  Picky
//
//  Wire models for Vault (인증 정보), the API tokens Picky and Pickles may use (docs/vault-implementation.md 7.1). The Host keeps the
//  items, the rules, and the use log, and answers the vault commands itself. The token values never reach the Host's database: the
//  app keeps them in the Keychain and hands one over only when the Host asks for it (`vaultValueRequested`, answered by
//  `completeVaultValueRequest`). A client opts in by naming `vault` in `registerAppCapabilities`, and `vaultValues` to be the one
//  that holds the values.
//
//  The TypeScript side is agentd/src/host/vault-protocol.ts. Fixtures: contracts/vault/*.json.
//

import Foundation

// MARK: - Items

nonisolated enum PickyVaultKind: String, Codable, Equatable, Sendable {
    case token
    /// A kind this app does not know (a newer Host). It must not fail the whole snapshot; the page leaves the item out.
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

/// Who may use an item.
nonisolated enum PickyVaultSubject: String, Codable, Equatable, Sendable {
    case main, pickle, both
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

nonisolated enum PickyVaultApproval: String, Codable, Equatable, Sendable {
    case ask, notify, direct
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

/// Where a token may go and how it is attached.
nonisolated struct PickyVaultTarget: Codable, Equatable, Sendable {
    /// Lowercase host names, one to ten, no wildcards.
    var hosts: [String]
    var header: String
    /// Written before the value ("Bearer "); may be empty.
    var prefix: String
    /// Absent: every method the Host proxies.
    var methods: [String]?
    /// Absent: every path.
    var pathPrefixes: [String]?

    static let defaultHeader = "Authorization"
    static let defaultPrefix = "Bearer "
}

nonisolated struct PickyVaultItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    var name: String
    let kind: PickyVaultKind
    var target: PickyVaultTarget
    var enabled: Bool
    var subject: PickyVaultSubject
    var approval: PickyVaultApproval
    var notifySeconds: Int
    /// Absent: an ask waits for an answer without a limit.
    var askTimeoutSeconds: Int?
    let createdAt: Date
    var updatedAt: Date
    var lastUsedAt: Date?

    init(
        id: String,
        name: String,
        kind: PickyVaultKind = .token,
        target: PickyVaultTarget,
        enabled: Bool = true,
        subject: PickyVaultSubject = .both,
        approval: PickyVaultApproval = .ask,
        notifySeconds: Int = 5,
        askTimeoutSeconds: Int? = nil,
        createdAt: Date,
        updatedAt: Date? = nil,
        lastUsedAt: Date? = nil
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.target = target
        self.enabled = enabled
        self.subject = subject
        self.approval = approval
        self.notifySeconds = notifySeconds
        self.askTimeoutSeconds = askTimeoutSeconds
        self.createdAt = createdAt
        self.updatedAt = updatedAt ?? createdAt
        self.lastUsedAt = lastUsedAt
    }
}

/// The item as the app sends it when it creates one. The optional fields are left out so the Host's defaults apply.
nonisolated struct PickyVaultItemDraft: Codable, Equatable, Sendable {
    let id: String
    var name: String
    var kind: PickyVaultKind = .token
    var target: PickyVaultTarget
    var enabled: Bool?
    var subject: PickyVaultSubject?
    var approval: PickyVaultApproval?
    var notifySeconds: Int?
    var askTimeoutSeconds: Int?
}

/// What an update does to the ask time limit: the Host treats an absent field as "leave it" and `null` as "clear it".
nonisolated enum PickyVaultAskTimeoutChange: Equatable, Sendable {
    case clear
    case seconds(Int)
}

/// The fields of an item the user changed. Only the ones set are sent.
nonisolated struct PickyVaultItemPatch: Codable, Equatable, Sendable {
    var name: String?
    var target: PickyVaultTarget?
    var enabled: Bool?
    var subject: PickyVaultSubject?
    var approval: PickyVaultApproval?
    var notifySeconds: Int?
    var askTimeout: PickyVaultAskTimeoutChange?

    init(
        name: String? = nil,
        target: PickyVaultTarget? = nil,
        enabled: Bool? = nil,
        subject: PickyVaultSubject? = nil,
        approval: PickyVaultApproval? = nil,
        notifySeconds: Int? = nil,
        askTimeout: PickyVaultAskTimeoutChange? = nil
    ) {
        self.name = name
        self.target = target
        self.enabled = enabled
        self.subject = subject
        self.approval = approval
        self.notifySeconds = notifySeconds
        self.askTimeout = askTimeout
    }

    private enum CodingKeys: String, CodingKey {
        case name, target, enabled, subject, approval, notifySeconds
        case askTimeoutSeconds
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decodeIfPresent(String.self, forKey: .name)
        target = try container.decodeIfPresent(PickyVaultTarget.self, forKey: .target)
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled)
        subject = try container.decodeIfPresent(PickyVaultSubject.self, forKey: .subject)
        approval = try container.decodeIfPresent(PickyVaultApproval.self, forKey: .approval)
        notifySeconds = try container.decodeIfPresent(Int.self, forKey: .notifySeconds)
        if container.contains(.askTimeoutSeconds) {
            askTimeout = try container.decodeNil(forKey: .askTimeoutSeconds)
                ? .clear
                : .seconds(try container.decode(Int.self, forKey: .askTimeoutSeconds))
        } else {
            askTimeout = nil
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(name, forKey: .name)
        try container.encodeIfPresent(target, forKey: .target)
        try container.encodeIfPresent(enabled, forKey: .enabled)
        try container.encodeIfPresent(subject, forKey: .subject)
        try container.encodeIfPresent(approval, forKey: .approval)
        try container.encodeIfPresent(notifySeconds, forKey: .notifySeconds)
        switch askTimeout {
        case .none: break
        case .clear: try container.encodeNil(forKey: .askTimeoutSeconds)
        case .seconds(let seconds): try container.encode(seconds, forKey: .askTimeoutSeconds)
        }
    }
}

extension PickyVaultItem {
    /// The item as the Host will hold it once it applies `patch`: what a switch shows while the Host's answer is on its way.
    func applying(_ patch: PickyVaultItemPatch) -> PickyVaultItem {
        var next = self
        if let name = patch.name { next.name = name }
        if let target = patch.target { next.target = target }
        if let enabled = patch.enabled { next.enabled = enabled }
        if let subject = patch.subject { next.subject = subject }
        if let approval = patch.approval { next.approval = approval }
        if let notifySeconds = patch.notifySeconds { next.notifySeconds = notifySeconds }
        switch patch.askTimeout {
        case .none: break
        case .clear: next.askTimeoutSeconds = nil
        case .seconds(let seconds): next.askTimeoutSeconds = seconds
        }
        return next
    }
}

// MARK: - Snapshot

nonisolated enum PickyVaultRequesterKind: String, Decodable, Equatable, Sendable {
    case main, pickle
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

nonisolated struct PickyVaultRequester: Decodable, Equatable, Sendable {
    let kind: PickyVaultRequesterKind
    let sessionId: String
    /// A name people read: the Pickle's title.
    let label: String?

    init(kind: PickyVaultRequesterKind, sessionId: String, label: String? = nil) {
        self.kind = kind
        self.sessionId = sessionId
        self.label = label
    }
}

/// "This Pickle may use this item without asking until it ends", kept in the Host's memory.
nonisolated struct PickyVaultGrant: Decodable, Equatable, Sendable, Identifiable {
    let itemId: String
    let sessionId: String
    let sessionLabel: String?
    let createdAt: Date

    var id: String { "\(itemId)|\(sessionId)" }
}

/// A use that waits out its "notify, then use" seconds. The user may cancel it or let it go now until `firesAt`.
nonisolated struct PickyVaultNotice: Decodable, Equatable, Sendable, Identifiable {
    let id: String
    let itemId: String
    let itemName: String
    let requester: PickyVaultRequester
    /// What the request does, as people read it (`GET api.example.com/v1/issues`).
    let target: String
    let startedAt: Date
    let firesAt: Date
}

nonisolated struct PickyVaultSnapshot: Decodable, Equatable, Sendable {
    let revision: Int
    let items: [PickyVaultItem]
    let grants: [PickyVaultGrant]
    let notices: [PickyVaultNotice]
}

// MARK: - Use log

nonisolated enum PickyVaultUseRoute: String, Decodable, Equatable, Sendable {
    case http
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

/// How the use was allowed (docs/vault-implementation.md 5.6).
nonisolated enum PickyVaultUseApproval: String, Decodable, Equatable, Sendable {
    case direct, grant, asked, notified
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

nonisolated enum PickyVaultUseOutcome: String, Decodable, Equatable, Sendable {
    case used, denied, timeout, cancelled
    /// A rule stopped it; `detail` holds the Host's error code.
    case refused
    /// The request itself failed.
    case failed
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

nonisolated struct PickyVaultUse: Decodable, Equatable, Sendable, Identifiable {
    let id: Int
    let itemId: String
    let itemName: String
    let requester: PickyVaultRequester
    let route: PickyVaultUseRoute
    let target: String
    let approval: PickyVaultUseApproval
    let outcome: PickyVaultUseOutcome
    let detail: String?
    let at: Date
}

// MARK: - Events

/// The answer to one command, sent to the client that asked and followed by its `ack`.
nonisolated struct PickyVaultCommandResult: Decodable, Equatable, Sendable {
    let commandId: String
    let item: PickyVaultItem?
    let uses: [PickyVaultUse]?
}

/// The Host asks the value holder for one item's value. Sent to one client only.
nonisolated struct PickyVaultValueRequest: Decodable, Equatable, Sendable {
    let requestId: String
    let itemId: String
    /// "token" today.
    let field: String
}

nonisolated enum PickyVaultEvent: Equatable, Sendable {
    case snapshot(PickyVaultSnapshot)
    case commandResult(PickyVaultCommandResult)
    case valueRequested(PickyVaultValueRequest)
}

/// Decodes the vault events of the wire (`PickyEvent` calls this for each of their type names).
nonisolated enum PickyVaultEventDecoding {
    /// The vault event named `type`, or nil when `type` is not one of the three.
    static func decodeIfVault(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "vaultSnapshot": return .vault(.snapshot(try PickyVaultSnapshot(from: decoder)))
        case "vaultCommandResult": return .vault(.commandResult(try PickyVaultCommandResult(from: decoder)))
        case "vaultValueRequested": return .vault(.valueRequested(try PickyVaultValueRequest(from: decoder)))
        default: return nil
        }
    }
}

// MARK: - Commands

/// The ids of the vault commands the app sends. Their failures concern only Vault, so nothing else in the app reacts to the
/// `error` that answers one (a refused `createVaultItem` must not end a main turn).
nonisolated enum PickyVaultCommandID {
    private static let prefix = "vault-cmd-"
    static func make() -> String { "\(prefix)\(UUID().uuidString)" }
    static func owns(_ commandID: String?) -> Bool { commandID?.hasPrefix(prefix) == true }
}

/// The error codes the Host answers a vault command with.
nonisolated enum PickyVaultErrorCode {
    static let notFound = "vaultNotFound"
    static let invalid = "vaultInvalid"
    static let nameTaken = "vaultNameTaken"
    static let writeFailed = "vaultWriteFailed"
}

/// What the app tells the Host when it cannot give a value (`completeVaultValueRequest.errorCode`).
nonisolated enum PickyVaultValueErrorCode {
    static let missing = "vaultValueMissing"
    static let keychainFailed = "vaultKeychainFailed"
}

/// The command envelope's `item` field: a candidate the user picked in the composer, or a Vault item to create.
nonisolated enum PickyCommandItem: Codable, Equatable, Sendable {
    case autocomplete(PickyAutocompleteItem)
    case vault(PickyVaultItemDraft)

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let item = try? container.decode(PickyAutocompleteItem.self) {
            self = .autocomplete(item)
        } else {
            self = .vault(try container.decode(PickyVaultItemDraft.self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .autocomplete(let item): try container.encode(item)
        case .vault(let draft): try container.encode(draft)
        }
    }
}

extension PickyCommandEnvelope {
    static func createVaultItem(_ draft: PickyVaultItemDraft, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .createVaultItem)
        command.item = .vault(draft)
        return command
    }

    static func updateVaultItem(_ itemId: String, patch: PickyVaultItemPatch, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .updateVaultItem, itemId: itemId)
        command.patch = patch
        return command
    }

    static func removeVaultItem(_ itemId: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .removeVaultItem, itemId: itemId)
    }

    /// The most recent uses, of one item or of all of them. The Host's default is 50 and its largest 200.
    static func listVaultUses(itemId: String? = nil, limit: Int? = nil, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .listVaultUses, itemId: itemId)
        command.limit = limit
        return command
    }

    static func revokeVaultGrant(itemId: String, sessionId: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .revokeVaultGrant, sessionId: sessionId, itemId: itemId)
    }

    static func resolveVaultNotice(_ noticeId: String, action: PickyVaultNoticeAction, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .resolveVaultNotice)
        command.noticeId = noticeId
        command.action = action.wire
        return command
    }

    /// The value holder's answer. The value travels in this one frame and is never logged.
    static func completeVaultValueRequest(_ requestId: String, value: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .completeVaultValueRequest, requestId: requestId, value: .string(value))
    }

    static func failVaultValueRequest(_ requestId: String, errorCode: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .completeVaultValueRequest, requestId: requestId, errorCode: errorCode)
    }
}

nonisolated enum PickyVaultNoticeAction: Equatable, Sendable {
    case cancel
    case useNow

    var wire: PickyCommandAction {
        switch self {
        case .cancel: .cancel
        case .useNow: .useNow
        }
    }
}
