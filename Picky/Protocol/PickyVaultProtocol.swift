//
//  PickyVaultProtocol.swift
//  Picky
//
//  Wire models for Vault (인증 정보), the API tokens and web logins Picky and Pickles may use (docs/vault-implementation.md 7.1 and
//  10.6). The Host keeps the items, the rules, and the use log, and answers the vault commands itself. The values (a token, a
//  password, an OTP seed) never reach the Host's database: the app keeps them in the Keychain and hands one over only when the Host
//  asks for it (`vaultValueRequested`, answered by `completeVaultValueRequest`; an OTP seed is never handed over, only the code it
//  makes now). A client opts in by naming `vault` in `registerAppCapabilities`, and `vaultValues` to be the one that holds the values.
//
//  The TypeScript side is agentd/src/host/vault-protocol.ts. Fixtures: contracts/vault/*.json.
//

import Foundation

// MARK: - Items

nonisolated enum PickyVaultKind: String, Codable, Equatable, Sendable {
    case token
    /// A web login: a username, a password, and optionally an OTP seed.
    case login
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

/// Where a value may go. A token's target also says how it is attached (header, prefix) and may limit methods and paths; a web login's
/// target is the sites it belongs to and its username (`username` is set exactly for a login, and empty when the login has none).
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
    /// A login's username, not a secret. Nil for a token.
    var username: String?

    static let defaultHeader = "Authorization"
    static let defaultPrefix = "Bearer "

    init(hosts: [String], header: String, prefix: String, methods: [String]? = nil, pathPrefixes: [String]? = nil) {
        self.hosts = hosts
        self.header = header
        self.prefix = prefix
        self.methods = methods
        self.pathPrefixes = pathPrefixes
        self.username = nil
    }

    /// A web login's target.
    init(hosts: [String], username: String) {
        self.hosts = hosts
        self.header = ""
        self.prefix = ""
        self.methods = nil
        self.pathPrefixes = nil
        self.username = username
    }

    private enum CodingKeys: String, CodingKey {
        case hosts, header, prefix, methods, pathPrefixes, username
    }

    /// Lenient: an item of a kind this build does not know has a target of its own shape, and it must not fail the snapshot.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        hosts = try container.decodeIfPresent([String].self, forKey: .hosts) ?? []
        header = try container.decodeIfPresent(String.self, forKey: .header) ?? ""
        prefix = try container.decodeIfPresent(String.self, forKey: .prefix) ?? ""
        methods = try container.decodeIfPresent([String].self, forKey: .methods)
        pathPrefixes = try container.decodeIfPresent([String].self, forKey: .pathPrefixes)
        username = try container.decodeIfPresent(String.self, forKey: .username)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(hosts, forKey: .hosts)
        if let username {
            try container.encode(username, forKey: .username)
        } else {
            try container.encode(header, forKey: .header)
            try container.encode(prefix, forKey: .prefix)
            try container.encodeIfPresent(methods, forKey: .methods)
            try container.encodeIfPresent(pathPrefixes, forKey: .pathPrefixes)
        }
    }
}

/// How the OTP of a login is approved before use: the same three numbers an item has for its password, kept apart so the two are
/// decided separately (docs/vault-implementation.md 10.3). A login that has this holds an OTP seed on a Mac.
nonisolated struct PickyVaultOtpSettings: Codable, Equatable, Sendable {
    var approval: PickyVaultApproval
    var notifySeconds: Int
    var askTimeoutSeconds: Int?

    /// What the Host gives an OTP on registration.
    static let registrationDefault = PickyVaultOtpSettings(approval: .notify, notifySeconds: 5, askTimeoutSeconds: nil)

    init(approval: PickyVaultApproval, notifySeconds: Int, askTimeoutSeconds: Int? = nil) {
        self.approval = approval
        self.notifySeconds = notifySeconds
        self.askTimeoutSeconds = askTimeoutSeconds
    }
}

/// Where an imported item came from (docs/vault-implementation.md 11.7). The list groups the turned-off items of one source; the
/// Host sets it when the item is made and never changes it.
nonisolated struct PickyVaultSource: Codable, Equatable, Hashable, Sendable {
    enum Kind: String, Codable, Hashable, Sendable {
        case chrome
        case file
        /// A source this build does not know (a newer Host): `PickyVaultItem` reads it as no source, so the item still shows.
        case unknown

        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer().decode(String.self)
            self = Self(rawValue: value) ?? .unknown
        }
    }

    var kind: Kind
    /// Chrome: the profile's name. Absent for a file.
    var label: String?

    /// The Host's longest label.
    static let maxLabelLength = 80

    init(kind: Kind, label: String? = nil) {
        self.kind = kind
        self.label = label
    }

    /// The source of what Chrome's profile `name` gave: the name without control characters, cut to the Host's limit (it counts
    /// UTF-16 units), or no label when nothing is left.
    static func chrome(profileName name: String) -> PickyVaultSource {
        let clean = String(String.UnicodeScalarView(name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        var label = ""
        for character in clean {
            guard label.utf16.count + String(character).utf16.count <= maxLabelLength else { break }
            label.append(character)
        }
        return PickyVaultSource(kind: .chrome, label: label.isEmpty ? nil : label)
    }

    static let file = PickyVaultSource(kind: .file)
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
    /// A login with an OTP seed registered: how the OTP is approved. Nil for a token and for a login without OTP.
    var otp: PickyVaultOtpSettings?
    let createdAt: Date
    var updatedAt: Date
    var lastUsedAt: Date?
    /// Set on an item an import made; absent on one added by hand, and on one whose source this build does not know.
    let source: PickyVaultSource?
    /// When to use the item, as the user wrote it for agents (docs/vault-implementation.md 16). Not a secret. Nil when there is none.
    var note: String?

    init(
        id: String,
        name: String,
        kind: PickyVaultKind = .token,
        target: PickyVaultTarget,
        enabled: Bool = true,
        subject: PickyVaultSubject = .both,
        approval: PickyVaultApproval = .notify,
        notifySeconds: Int = 5,
        askTimeoutSeconds: Int? = nil,
        otp: PickyVaultOtpSettings? = nil,
        createdAt: Date,
        updatedAt: Date? = nil,
        lastUsedAt: Date? = nil,
        source: PickyVaultSource? = nil,
        note: String? = nil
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
        self.otp = otp
        self.createdAt = createdAt
        self.updatedAt = updatedAt ?? createdAt
        self.lastUsedAt = lastUsedAt
        self.source = source
        self.note = note
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, kind, target, enabled, subject, approval, notifySeconds, askTimeoutSeconds, otp, createdAt, updatedAt, lastUsedAt, source, note
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        kind = try container.decode(PickyVaultKind.self, forKey: .kind)
        target = try container.decode(PickyVaultTarget.self, forKey: .target)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        subject = try container.decode(PickyVaultSubject.self, forKey: .subject)
        approval = try container.decode(PickyVaultApproval.self, forKey: .approval)
        notifySeconds = try container.decode(Int.self, forKey: .notifySeconds)
        askTimeoutSeconds = try container.decodeIfPresent(Int.self, forKey: .askTimeoutSeconds)
        otp = try container.decodeIfPresent(PickyVaultOtpSettings.self, forKey: .otp)
        createdAt = try container.decode(Date.self, forKey: .createdAt)
        updatedAt = try container.decode(Date.self, forKey: .updatedAt)
        lastUsedAt = try container.decodeIfPresent(Date.self, forKey: .lastUsedAt)
        // A source this build cannot read must not cost the item: it shows as one without a source.
        let decoded = try? container.decodeIfPresent(PickyVaultSource.self, forKey: .source)
        source = decoded.flatMap { $0 }.flatMap { $0.kind == .unknown ? nil : $0 }
        note = try container.decodeIfPresent(String.self, forKey: .note)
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
    /// Where an import got the item (11.7). Nil for an item the user adds.
    var source: PickyVaultSource?
    /// When to use the item (16). Nil for none.
    var note: String?
}

/// What an update does to the ask time limit: the Host treats an absent field as "leave it" and `null` as "clear it".
nonisolated enum PickyVaultAskTimeoutChange: Equatable, Sendable {
    case clear
    case seconds(Int)
}

/// The settings of a login's OTP an update sets. Only what is set is sent. The Host leaves an absent field as the login has it
/// (the Host's defaults when the login has no OTP yet), so a patch can change one number alone. The app sends all three when it
/// re-adds a seed for an OTP the login already has, and only the approval and the notice time on a first registration.
nonisolated struct PickyVaultOtpPatch: Codable, Equatable, Sendable {
    var approval: PickyVaultApproval?
    var notifySeconds: Int?
    var askTimeout: PickyVaultAskTimeoutChange?

    init(approval: PickyVaultApproval? = nil, notifySeconds: Int? = nil, askTimeout: PickyVaultAskTimeoutChange? = nil) {
        self.approval = approval
        self.notifySeconds = notifySeconds
        self.askTimeout = askTimeout
    }

    /// All three settings, from `settings`.
    init(_ settings: PickyVaultOtpSettings) {
        approval = settings.approval
        notifySeconds = settings.notifySeconds
        askTimeout = settings.askTimeoutSeconds.map { .seconds($0) } ?? .clear
    }

    private enum CodingKeys: String, CodingKey { case approval, notifySeconds, askTimeoutSeconds }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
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
        try container.encodeIfPresent(approval, forKey: .approval)
        try container.encodeIfPresent(notifySeconds, forKey: .notifySeconds)
        switch askTimeout {
        case .none: break
        case .clear: try container.encodeNil(forKey: .askTimeoutSeconds)
        case .seconds(let seconds): try container.encode(seconds, forKey: .askTimeoutSeconds)
        }
    }
}

/// What an update does to a login's OTP: register it or change how it is approved, or remove it (the wire's `null`).
nonisolated enum PickyVaultOtpChange: Equatable, Sendable {
    case set(PickyVaultOtpPatch)
    case remove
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
    var otp: PickyVaultOtpChange?
    /// The note on when to use the item (16): a text replaces it, an empty one removes it, nil leaves it.
    var note: String?

    init(
        name: String? = nil,
        target: PickyVaultTarget? = nil,
        enabled: Bool? = nil,
        subject: PickyVaultSubject? = nil,
        approval: PickyVaultApproval? = nil,
        notifySeconds: Int? = nil,
        askTimeout: PickyVaultAskTimeoutChange? = nil,
        otp: PickyVaultOtpChange? = nil,
        note: String? = nil
    ) {
        self.name = name
        self.target = target
        self.enabled = enabled
        self.subject = subject
        self.approval = approval
        self.notifySeconds = notifySeconds
        self.askTimeout = askTimeout
        self.otp = otp
        self.note = note
    }

    private enum CodingKeys: String, CodingKey {
        case name, target, enabled, subject, approval, notifySeconds, otp, note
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
        if container.contains(.otp) {
            otp = try container.decodeNil(forKey: .otp) ? .remove : .set(try container.decode(PickyVaultOtpPatch.self, forKey: .otp))
        } else {
            otp = nil
        }
        note = try container.decodeIfPresent(String.self, forKey: .note)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(name, forKey: .name)
        try container.encodeIfPresent(note, forKey: .note)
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
        switch otp {
        case .none: break
        case .remove: try container.encodeNil(forKey: .otp)
        case .set(let patch): try container.encode(patch, forKey: .otp)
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
        if let note = patch.note { next.note = note.isEmpty ? nil : note }
        switch patch.askTimeout {
        case .none: break
        case .clear: next.askTimeoutSeconds = nil
        case .seconds(let seconds): next.askTimeoutSeconds = seconds
        }
        switch patch.otp {
        case .none: break
        case .remove: next.otp = nil
        case .set(let change):
            var settings = next.otp ?? .registrationDefault
            if let approval = change.approval { settings.approval = approval }
            if let notifySeconds = change.notifySeconds { settings.notifySeconds = notifySeconds }
            switch change.askTimeout {
            case .none: break
            case .clear: settings.askTimeoutSeconds = nil
            case .seconds(let seconds): settings.askTimeoutSeconds = seconds
            }
            next.otp = settings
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
    /// The title of the main agent's Task that asked (docs/vault-implementation.md 15). Nil when the agent itself asked.
    let task: String?

    init(kind: PickyVaultRequesterKind, sessionId: String, label: String? = nil, task: String? = nil) {
        self.kind = kind
        self.sessionId = sessionId
        self.label = label
        self.task = task
    }

    /// The Task's title when the main agent's Task asked and has one to show.
    var taskTitle: String? {
        guard kind != .pickle, let title = task?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else { return nil }
        return title
    }
}

/// Which of a login's two secrets a remembered permission covers (docs/vault-implementation.md 10.3). A token has only the first.
nonisolated enum PickyVaultSecret: String, Codable, Equatable, Sendable {
    /// The token, or a login's password.
    case primary
    case otp
    case unknown

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: value) ?? .unknown
    }
}

/// "This Pickle may use this item without asking until it ends", kept in the Host's memory.
nonisolated struct PickyVaultGrant: Decodable, Equatable, Sendable, Identifiable {
    let itemId: String
    let sessionId: String
    let sessionLabel: String?
    /// Absent on a Host that only knows tokens: the permission is for the token.
    let secret: PickyVaultSecret
    let createdAt: Date

    var id: String { "\(itemId)|\(sessionId)|\(secret.rawValue)" }

    init(itemId: String, sessionId: String, sessionLabel: String? = nil, secret: PickyVaultSecret = .primary, createdAt: Date) {
        self.itemId = itemId
        self.sessionId = sessionId
        self.sessionLabel = sessionLabel
        self.secret = secret
        self.createdAt = createdAt
    }

    private enum CodingKeys: String, CodingKey { case itemId, sessionId, sessionLabel, secret, createdAt }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        itemId = try container.decode(String.self, forKey: .itemId)
        sessionId = try container.decode(String.self, forKey: .sessionId)
        sessionLabel = try container.decodeIfPresent(String.self, forKey: .sessionLabel)
        secret = try container.decodeIfPresent(PickyVaultSecret.self, forKey: .secret) ?? .primary
        createdAt = try container.decode(Date.self, forKey: .createdAt)
    }
}

/// A use that waits out its "notify, then use" seconds. The user may cancel it or let it go now until `firesAt`.
nonisolated struct PickyVaultNotice: Decodable, Equatable, Sendable, Identifiable {
    let id: String
    let itemId: String
    let itemName: String
    let requester: PickyVaultRequester
    /// What the use goes through. Absent from a Host that predates the field; read as a request then.
    var route: PickyVaultUseRoute? = nil
    /// What a request does as people read it (`GET api.example.com/v1/issues`); for a login or an OTP registration only the page
    /// (`login.example.com/login`), and the card words the rest from `route` and `secrets`.
    let target: String
    /// The secrets a browser use types (`password`, `otp`); empty for a page that takes only the username. Browser route only.
    var secrets: [String]? = nil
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
    /// An agent had Picky type a login into a page (docs/vault-implementation.md 10.4).
    case browser
    /// An agent had Picky register an OTP from the QR on a page (10.5).
    case otpEnroll
    /// An agent ran a command with a token that is tied to no destination in its environment (14).
    case command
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
    /// A request's `GET host/path`; for a login or an OTP registration the page only. Rows from before the split can still read
    /// `fill host/path (password)`: they have no `secrets`, and the row shows their target as it is.
    let target: String
    /// The secrets a browser use typed; absent on rows from before the Host recorded them.
    var secrets: [String]? = nil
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
    /// `createVaultItems`: the ids of the items the Host made, in the order they were sent.
    var created: [String]? = nil
    /// `createVaultItems`: the ones it did not make, by their place in the `items` that were sent.
    var rejected: [PickyVaultRejectedItem]? = nil
    /// `removeVaultItems`: the ids the Host removed, in the order they were sent. An id it did not have is left out.
    var removed: [String]? = nil
    /// `updateVaultItems`: the ids of the items that now read as the patch says, in the order they were sent. An id the Host did not
    /// have is left out.
    var updated: [String]? = nil
}

/// One element of a `createVaultItems` the Host did not take. The rest of the batch went in (docs/vault-implementation.md 11.4).
nonisolated struct PickyVaultRejectedItem: Decodable, Equatable, Sendable {
    let index: Int
    /// `vaultInvalid` or `vaultNameTaken` (`PickyVaultErrorCode`); another code is read as a refusal all the same.
    let code: String
}

/// The Host asks the value holder for one item's value. Sent to one client only.
nonisolated struct PickyVaultValueRequest: Decodable, Equatable, Sendable {
    let requestId: String
    let itemId: String
    /// `token`, `password`, or `otpCode` (`PickyVaultValueField`).
    let field: String
}

/// The fields a value request names.
nonisolated enum PickyVaultValueField {
    static let token = "token"
    static let password = "password"
    /// The code the OTP seed makes now, not the seed.
    static let otpCode = "otpCode"
}

/// The Host asks the value holder to read the QR in a screenshot of a page and keep the seed it carries (`vaultOtpEnrollRequested`).
/// The image is the Host's file: the app only reads it.
nonisolated struct PickyVaultOtpEnrollRequest: Decodable, Equatable, Sendable {
    let requestId: String
    let itemId: String
    let imagePath: String
}

/// The Host hands the value holder the value of an item `picky vault-add` just created, to keep in the Keychain
/// (`vaultValueStoreRequested`, docs/vault-implementation.md 13.3). The one event that carries a value: it is written to the Keychain
/// and dropped, and it never prints.
nonisolated struct PickyVaultValueStoreRequest: Decodable, Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    let requestId: String
    let itemId: String
    /// `token` or `password` (`PickyVaultValueField`).
    let field: String
    let value: String

    var description: String { "valueStoreRequest(\(requestId), \(itemId), \(field), value: <hidden>)" }
    var debugDescription: String { description }
}

nonisolated enum PickyVaultEvent: Equatable, Sendable {
    case snapshot(PickyVaultSnapshot)
    case commandResult(PickyVaultCommandResult)
    case valueRequested(PickyVaultValueRequest)
    case otpEnrollRequested(PickyVaultOtpEnrollRequest)
    case valueStoreRequested(PickyVaultValueStoreRequest)
}

/// Decodes the vault events of the wire (`PickyEvent` calls this for each of their type names).
nonisolated enum PickyVaultEventDecoding {
    /// The vault event named `type`, or nil when `type` is not one of them.
    static func decodeIfVault(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "vaultSnapshot": return .vault(.snapshot(try PickyVaultSnapshot(from: decoder)))
        case "vaultCommandResult": return .vault(.commandResult(try PickyVaultCommandResult(from: decoder)))
        case "vaultValueRequested": return .vault(.valueRequested(try PickyVaultValueRequest(from: decoder)))
        case "vaultOtpEnrollRequested": return .vault(.otpEnrollRequested(try PickyVaultOtpEnrollRequest(from: decoder)))
        case "vaultValueStoreRequested": return .vault(.valueStoreRequested(try PickyVaultValueStoreRequest(from: decoder)))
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

/// What the app tells the Host when it cannot register an OTP from a screenshot (`completeVaultOtpEnroll.errorCode`).
nonisolated enum PickyVaultOtpEnrollErrorCode {
    /// The image has no QR code.
    static let noQR = "vaultOtpNoQr"
    /// The QR is not a time-based key, or one with an algorithm, digits, or period this build does not make.
    static let unsupported = "vaultOtpUnsupported"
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

    /// Up to 500 items in one command and one transaction; the Host answers `created` and `rejected` and publishes one snapshot.
    static func createVaultItems(_ drafts: [PickyVaultItemDraft], id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .createVaultItems)
        command.items = drafts
        return command
    }

    /// Up to 500 items removed in one transaction; the Host answers `removed` and publishes one snapshot (11.7).
    static func removeVaultItems(_ itemIds: [String], id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .removeVaultItems)
        command.itemIds = itemIds
        return command
    }

    static func updateVaultItem(_ itemId: String, patch: PickyVaultItemPatch, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .updateVaultItem, itemId: itemId)
        command.patch = patch
        return command
    }

    /// One change of the shared settings (on or off, who may use it, what happens before a use) for up to 500 items, in one
    /// transaction; the Host answers `updated` and publishes one snapshot (docs/vault-implementation.md 12).
    static func updateVaultItems(_ itemIds: [String], patch: PickyVaultItemPatch, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .updateVaultItems)
        command.itemIds = itemIds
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

    /// Takes back a remembered permission. `secret` nil takes back both of the session's (the password's and the OTP's).
    static func revokeVaultGrant(itemId: String, sessionId: String, secret: PickyVaultSecret? = nil, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .revokeVaultGrant, sessionId: sessionId, itemId: itemId)
        command.secret = secret
        return command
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

    /// The answer to an `otpCode` request: the code the seed makes now and how many whole seconds it still holds. The seed is not sent.
    static func completeVaultValueRequest(_ requestId: String, value: String, expiresInSeconds: Int, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .completeVaultValueRequest, requestId: requestId, value: .string(value))
        command.expiresInSeconds = expiresInSeconds
        return command
    }

    static func failVaultValueRequest(_ requestId: String, errorCode: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .completeVaultValueRequest, requestId: requestId, errorCode: errorCode)
    }

    /// The value the Host handed over is in the Keychain. The answer carries nothing of it.
    static func completeVaultValueStore(_ requestId: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .completeVaultValueStore, requestId: requestId)
    }

    /// The Keychain did not take the value (`PickyVaultValueErrorCode.keychainFailed`): the Host removes the item it made for it.
    static func failVaultValueStore(_ requestId: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .completeVaultValueStore, requestId: requestId, errorCode: PickyVaultValueErrorCode.keychainFailed)
    }

    /// The seed is kept; the Host learns only who it is for (`issuer`, `account`, both optional), never the seed.
    static func completeVaultOtpEnroll(_ requestId: String, issuer: String?, account: String?, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .completeVaultOtpEnroll, requestId: requestId)
        command.issuer = issuer
        command.account = account
        return command
    }

    static func failVaultOtpEnroll(_ requestId: String, errorCode: String, id: String = PickyVaultCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .completeVaultOtpEnroll, requestId: requestId, errorCode: errorCode)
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
