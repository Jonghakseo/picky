//
//  PickyHubRemoteMessengerPresentation.swift
//  Picky
//
//  Pure presentation policy for the remote access page's overall line and the
//  Telegram row (docs/remote-messenger-plan.md, "Hub에 보이는 상태"). Every
//  state the gateway reports, and the gaps before it reports one, map to one
//  line with a tone and, where something can be done, an action.
//

import Foundation

/// The line at the top of the page: whether the access server runs at all.
enum PickyHubRemoteOverallStatus: Equatable {
    case off
    case starting
    case running
    case failed(reason: String)

    static func resolve(needsGateway: Bool, gatewayState: PickyRemoteGatewayState) -> PickyHubRemoteOverallStatus {
        guard needsGateway else { return .off }
        switch gatewayState {
        case .stopped, .starting: return .starting
        case .running: return .running
        case .failed(let reason): return .failed(reason: reason)
        }
    }

    var tone: PickyHubInlineStatusTone {
        switch self {
        case .off, .starting: .neutral
        case .running: .success
        case .failed: .error
        }
    }

    var message: String {
        switch self {
        case .off: L10n.t("settings.remote.overall.off")
        case .starting: L10n.t("settings.remote.overall.starting")
        case .running: L10n.t("settings.remote.overall.running")
        case .failed(let reason): reason
        }
    }

    var retryTitle: PickyL10nKey? {
        if case .failed = self { return "settings.remote.status.retry" }
        return nil
    }
}

/// What the Telegram row says about the channel.
enum PickyHubRemoteMessengerLine: Equatable {
    case off
    case tokenRequired
    case connecting
    case awaitingOwner(bot: String?)
    case connected(owner: String)
    case reconnecting(PickyRemoteMessengerFailureCode)
    case failed(PickyRemoteMessengerFailureCode)

    /// `status` is the gateway's last report; nil while no gateway is connected.
    static func resolve(
        isEnabled: Bool,
        hasToken: Bool,
        gatewayState: PickyRemoteGatewayState,
        status: PickyRemoteMessengerStatus?
    ) -> PickyHubRemoteMessengerLine {
        guard isEnabled else { return .off }
        guard hasToken else { return .tokenRequired }
        // The gateway's own failure is the overall line's; here the channel just waits.
        guard case .running = gatewayState, let status else { return .connecting }
        switch status.state {
        // The gateway can lag a just-saved token by a message; trust the Keychain for it.
        case .off, .tokenRequired, .connecting: return .connecting
        case .awaitingOwner: return .awaitingOwner(bot: status.account.map(Self.handle))
        case .connected: return status.owner.map { .connected(owner: Self.handle(PickyRemoteMessengerPerson(name: $0.name, username: $0.username))) } ?? .connecting
        case .reconnecting: return .reconnecting(status.failure?.code ?? .network)
        case .failed: return .failed(status.failure?.code ?? .failed)
        }
    }

    /// `@username` when there is one: it is what the person types in Telegram's search.
    static func handle(_ person: PickyRemoteMessengerPerson) -> String {
        if let username = person.username, !username.isEmpty { return "@\(username)" }
        return person.name
    }

    var tone: PickyHubInlineStatusTone {
        switch self {
        case .off, .connecting: .neutral
        case .tokenRequired, .awaitingOwner, .reconnecting: .warning
        case .connected: .success
        case .failed: .error
        }
    }

    var message: String {
        switch self {
        case .off: L10n.t("settings.remote.telegram.status.off")
        case .tokenRequired: L10n.t("settings.remote.telegram.status.tokenRequired")
        case .connecting: L10n.t("settings.remote.telegram.status.connecting")
        case .awaitingOwner(let bot): L10n.t("settings.remote.telegram.status.awaitingOwner", bot ?? L10n.t("settings.remote.telegram.botFallback"))
        case .connected(let owner): L10n.t("settings.remote.telegram.status.connected", owner)
        case .reconnecting(.rateLimited): L10n.t("settings.remote.telegram.status.rateLimited")
        case .reconnecting(.conflict), .failed(.conflict): L10n.t("settings.remote.telegram.status.conflict")
        case .reconnecting: L10n.t("settings.remote.telegram.status.reconnecting")
        case .failed(.unauthorized): L10n.t("settings.remote.telegram.status.unauthorized")
        case .failed(.invalidCredential): L10n.t("settings.remote.telegram.token.invalid")
        case .failed: L10n.t("settings.remote.telegram.status.failed")
        }
    }

    /// A failure the user cannot fix by editing the token gets a restart.
    var retryTitle: PickyL10nKey? {
        switch self {
        case .failed(.unauthorized), .failed(.invalidCredential): nil
        case .failed: "settings.remote.status.retry"
        default: nil
        }
    }

    /// The owner link and the code entry are useful only while the bot runs and has no owner.
    var acceptsConnectionCode: Bool {
        if case .awaitingOwner = self { return true }
        return false
    }

    /// Before there is a bot, the row says Picky can do the setup when asked.
    var suggestsAskingPicky: Bool {
        self == .off || self == .tokenRequired
    }
}

extension PickyRemoteMessengerOwnerLinkUnavailable {
    var message: String {
        switch self {
        case .hasOwner: L10n.t("settings.remote.telegram.link.unavailable.hasOwner")
        case .notConnected: L10n.t("settings.remote.telegram.link.unavailable.notConnected")
        }
    }
}

extension PickyRemoteMessengerApprovalResult {
    var tone: PickyHubInlineStatusTone {
        self == .approved ? .success : .error
    }

    var message: String {
        switch self {
        case .approved: L10n.t("settings.remote.telegram.pair.result.approved")
        case .wrongCode: L10n.t("settings.remote.telegram.pair.result.wrongCode")
        case .expired: L10n.t("settings.remote.telegram.pair.result.expired")
        case .exhausted: L10n.t("settings.remote.telegram.pair.result.exhausted")
        case .noCandidate: L10n.t("settings.remote.telegram.pair.result.noCandidate")
        case .unavailable: L10n.t("settings.remote.telegram.pair.result.unavailable")
        }
    }
}
