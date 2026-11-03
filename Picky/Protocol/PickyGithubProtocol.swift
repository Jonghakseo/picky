//
//  PickyGithubProtocol.swift
//  Picky
//
//  Wire models for the Host's GitHub connector (docs/github-connector-plan.md 4 and "구현 기록"). Like the inbox, the
//  Host answers the GitHub commands itself and never forwards them to a daemon. A client opts in by naming `github`
//  in `registerAppCapabilities`; the Host then sends `githubConnectorUpdated` (the whole card state) when it registers
//  and after every change. Each command is answered with an `ack`, or with an `error` whose code is one of
//  `githubBusy`, `githubToolMissing`, `githubInvalid`, `githubNotSignedIn`, `githubUnavailable`.
//
//  The TypeScript side is agentd/src/host/github/protocol.ts. Fixtures: contracts/github-protocol/*.json.
//

import Foundation

nonisolated enum PickyGithubConnectorState: String, Decodable, Equatable, Sendable {
    /// Before the first look at `gh` has finished.
    case checking
    case notInstalled
    case installing
    case installFailed
    case signedOut
    case signingIn
    /// Signed in, but the token has no `repo` scope.
    case missingScopes
    case connected
    /// `gh` is there but its login status could not be read (`failure.code` says why).
    case statusFailed
}

/// Which `gh` the Host runs: from the user's login shell or a Homebrew folder, from another folder on `PATH`, or the one Picky downloaded.
nonisolated enum PickyGithubToolSource: String, Decodable, Equatable, Sendable {
    case homebrew, path, picky
}

nonisolated struct PickyGithubTool: Decodable, Equatable, Sendable {
    let source: PickyGithubToolSource
    /// `major.minor.patch`; absent when `gh --version` could not be read.
    let version: String?

    init(source: PickyGithubToolSource, version: String? = nil) {
        self.source = source
        self.version = version
    }
}

nonisolated struct PickyGithubInstallProgress: Decodable, Equatable, Sendable {
    enum Phase: String, Decodable, Equatable, Sendable { case downloading, verifying, installing }

    let phase: Phase
    let receivedBytes: Int
    /// Only while downloading, and only when the server said how large the file is.
    let totalBytes: Int?

    init(phase: Phase, receivedBytes: Int, totalBytes: Int? = nil) {
        self.phase = phase
        self.receivedBytes = receivedBytes
        self.totalBytes = totalBytes
    }
}

/// The device login in progress. `code` and `url` arrive a moment after the login starts.
nonisolated struct PickyGithubLoginSession: Decodable, Equatable, Sendable {
    enum Purpose: String, Decodable, Equatable, Sendable { case login, scopes }

    let purpose: Purpose
    let code: String?
    let url: URL?
    let expiresAt: Date

    private enum CodingKeys: String, CodingKey { case purpose, code, url, expiresAt }

    init(purpose: Purpose, code: String? = nil, url: URL? = nil, expiresAt: Date) {
        self.purpose = purpose
        self.code = code
        self.url = url
        self.expiresAt = expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        purpose = try container.decode(Purpose.self, forKey: .purpose)
        code = try container.decodeIfPresent(String.self, forKey: .code)
        url = try container.decodeIfPresent(String.self, forKey: .url).flatMap(URL.init(string:))
        expiresAt = try container.decode(Date.self, forKey: .expiresAt)
    }
}

nonisolated struct PickyGithubFailure: Decodable, Equatable, Sendable {
    enum Kind: String, Decodable, Equatable, Sendable { case install, login, status }

    /// A code this app does not know yet decodes as `other`, so a newer Host's failure still reaches the card.
    enum Code: String, Decodable, Equatable, Sendable {
        case unsupportedPlatform, downloadFailed, checksumMismatch, extractFailed, signatureInvalid, installFailed
        case loginFailed, loginTimedOut
        case toolTooOld, statusFailed
        case other

        init(from decoder: Decoder) throws {
            self = Code(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
        }
    }

    let kind: Kind
    let code: Code
    /// English, for logs and support. The card writes its own text for `code`.
    let message: String

    init(kind: Kind, code: Code, message: String = "") {
        self.kind = kind
        self.code = code
        self.message = message
    }
}

/// Which way the Host's own GitHub reads are held back while `throttledUntil` is set.
nonisolated enum PickyGithubThrottleMode: String, PickyGithubLossyEnum, Equatable, Sendable {
    /// Checks are slower (the limit is getting close).
    case slow
    /// The limit is used up: automatic checks stopped until `throttledUntil`.
    case stopped
    static var fallback: Self { .slow }
}

/// The active `gh` account differs from the one the watch read as before; the Host started the watch over for the new one.
nonisolated struct PickyGithubAccountChange: Decodable, Equatable, Sendable {
    let from: String
    let to: String
}

/// The whole card state, as `githubConnectorUpdated` carries it. `commandId` is set on the answer to `githubStatus`.
nonisolated struct PickyGithubConnectorUpdate: Decodable, Equatable, Sendable {
    let commandId: String?
    let revision: Int
    let state: PickyGithubConnectorState
    /// The active account, when its status was read.
    let login: String?
    let scopes: [String]?
    let tool: PickyGithubTool?
    let install: PickyGithubInstallProgress?
    let loginSession: PickyGithubLoginSession?
    let failure: PickyGithubFailure?
    /// Set while the Host slows or has stopped its own GitHub reads because of the request limit, until this time.
    let throttledUntil: Date?
    /// Whether it is the slower or the stopped kind. An older Host sends none: it is read as slower.
    let throttleMode: PickyGithubThrottleMode?
    /// Sent for an hour after the active account changed: the card says so once.
    let accountChanged: PickyGithubAccountChange?
    /// The "PR 지켜보기" master switch.
    let watching: Bool

    init(
        commandId: String? = nil,
        revision: Int,
        state: PickyGithubConnectorState,
        login: String? = nil,
        scopes: [String]? = nil,
        tool: PickyGithubTool? = nil,
        install: PickyGithubInstallProgress? = nil,
        loginSession: PickyGithubLoginSession? = nil,
        failure: PickyGithubFailure? = nil,
        throttledUntil: Date? = nil,
        throttleMode: PickyGithubThrottleMode? = nil,
        accountChanged: PickyGithubAccountChange? = nil,
        watching: Bool = true
    ) {
        self.commandId = commandId
        self.revision = revision
        self.state = state
        self.login = login
        self.scopes = scopes
        self.tool = tool
        self.install = install
        self.loginSession = loginSession
        self.failure = failure
        self.throttledUntil = throttledUntil
        self.throttleMode = throttleMode
        self.accountChanged = accountChanged
        self.watching = watching
    }
}

/// Decodes the GitHub event of the wire (`PickyEvent` calls this for the type names it does not decode itself).
nonisolated enum PickyGithubEventDecoding {
    /// `githubConnectorUpdated` or one of the pull request events, or nil when `type` is anything else.
    static func decodeIfGithub(type: String, from decoder: Decoder) throws -> PickyEvent? {
        if type == "githubConnectorUpdated" { return .githubConnectorUpdated(try PickyGithubConnectorUpdate(from: decoder)) }
        return try decodePullRequestEventIfGithub(type: type, from: decoder) ?? decodeResponseStyleEventIfGithub(type: type, from: decoder)
    }
}

/// The ids of the GitHub commands the app sends. Their failures concern only the card or the popover, so nothing else in the app
/// reacts to the `error` that answers one (a refused `githubLogin` must not end a main turn). The card's commands and the pull
/// request commands have their own prefix, so each store answers only its own refusals.
nonisolated enum PickyGithubCommandID {
    private static let connectorPrefix = "github-cmd-"
    private static let pullRequestPrefix = "github-pr-cmd-"
    private static let responseStylePrefix = "github-style-cmd-"
    static func make() -> String { "\(connectorPrefix)\(UUID().uuidString)" }
    static func makePullRequest() -> String { "\(pullRequestPrefix)\(UUID().uuidString)" }
    static func makeResponseStyle() -> String { "\(responseStylePrefix)\(UUID().uuidString)" }
    /// Any GitHub command of this app.
    static func owns(_ commandID: String?) -> Bool { ownsConnector(commandID) || ownsPullRequest(commandID) || ownsResponseStyle(commandID) }
    static func ownsConnector(_ commandID: String?) -> Bool { commandID?.hasPrefix(connectorPrefix) == true }
    static func ownsPullRequest(_ commandID: String?) -> Bool { commandID?.hasPrefix(pullRequestPrefix) == true }
    static func ownsResponseStyle(_ commandID: String?) -> Bool { commandID?.hasPrefix(responseStylePrefix) == true }
}

extension PickyCommandEnvelope {
    /// Asks for the card state. `refresh` makes the Host look at `gh` and its login again first.
    static func githubStatus(refresh: Bool = false, id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubStatus)
        if refresh { command.refresh = true }
        return command
    }

    static func githubInstall(id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .githubInstall)
    }

    static func githubCancelInstall(id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .githubCancelInstall)
    }

    static func githubLogin(id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .githubLogin)
    }

    static func githubCancelLogin(id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .githubCancelLogin)
    }

    static func githubAddScopes(id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        PickyCommandEnvelope(id: id, type: .githubAddScopes)
    }

    static func githubSetWatching(_ enabled: Bool, id: String = PickyGithubCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubSetWatching)
        command.enabled = enabled
        return command
    }
}
