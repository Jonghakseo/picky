//
//  PickyAppControlResponder.swift
//  Picky
//
//  `picky open`, `picky stop`, `picky main-new`, and `picky telegram-*` reach
//  the app as `appControlRequested`. Each one does what the matching control in
//  Picky's windows does: a clicked `picky://` link, the Stop pill, New
//  conversation, the Telegram row of Hub > Remote access. The answer goes back
//  to the CLI, which is why its messages are plain English.
//

import Foundation
import os

/// Where a Pickle is, as far as `picky open picky://pickle/<id>` cares.
enum PickyAppControlPickleState: Equatable {
    case open
    case archived
    case missing
}

/// What `picky open` can show. `picky://pickle/<id>` is parsed only here: the
/// `PickyDeepLink` parser also serves links in agent replies, and a reply must
/// not open a Pickle's card.
enum PickyAppControlTarget: Equatable {
    /// `picky://hub`: the Hub as it was left, as the status item's Open shows it.
    case hub
    case deepLink(PickyDeepLink)
    case pickle(id: String)

    static func parse(_ rawValue: String) -> PickyAppControlTarget? {
        guard let url = URL(string: rawValue.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme?.lowercased() == "picky" else { return nil }
        let host = url.host?.lowercased() ?? ""
        let path = url.pathComponents.filter { $0 != "/" }
        if host == "hub", path.isEmpty { return .hub }
        if host == "pickle" {
            guard path.count == 1, let id = path.first, !id.isEmpty else { return nil }
            return .pickle(id: id)
        }
        return PickyDeepLink(url: url).map(Self.deepLink)
    }
}

struct PickyAppControlFailure: Error, Equatable {
    let code: String
    let message: String

    static let messengerUnavailable = PickyAppControlFailure(
        code: "APP_CONTROL_UNAVAILABLE",
        message: "Remote access is not available in this Picky."
    )

    static let targetForms = "picky://hub, picky://hub/<page>, picky://settings/<section>, picky://inbox/<id>, picky://meeting/<id>, picky://panel/<tab>, or picky://pickle/<session id>"
}

/// What `picky telegram-*` asks of the Telegram channel. `connect` may carry the bot token, a secret: never log it.
enum PickyAppControlMessengerOperation: Equatable {
    case status
    /// `token` as given, else the clipboard when `fromClipboard`, else the token already saved.
    /// `openLinkOnMac` also opens the owner link in Telegram on this Mac.
    case connect(token: String?, fromClipboard: Bool, openLinkOnMac: Bool = false)
    case ownerLink(openLinkOnMac: Bool = false)
    case off
}

/// Answers `appControlRequested` with `completeAppControl`: nothing on
/// success, or the code and message of what went wrong.
@MainActor
final class PickyAppControlResponder {
    struct Actions {
        var showHub: () -> Void
        var presentDeepLink: (PickyDeepLink) -> Void
        var pickleState: (String) -> PickyAppControlPickleState
        var focusPickle: (String) -> Void
        /// The Stop pill. False when the main agent did not stop.
        var stopMain: () async -> Bool
        /// New conversation. False when none was started, with the error the app shows if there is one.
        var startNewMainConversation: () async -> (started: Bool, error: String?)
        /// The Telegram row of Hub > Remote access: the channel's snapshot after the operation, or why it failed.
        var messenger: (PickyAppControlMessengerOperation) async -> Result<PickyAppControlMessengerSnapshot, PickyAppControlFailure> = { _ in
            .failure(PickyAppControlFailure.messengerUnavailable)
        }
    }

    private let actions: Actions
    private let send: (PickyCommandEnvelope) async throws -> Void

    init(actions: Actions, send: @escaping (PickyCommandEnvelope) async throws -> Void) {
        self.actions = actions
        self.send = send
    }

    func answer(_ request: PickyAppControlRequest) {
        Task { @MainActor in
            var reply = PickyCommandEnvelope(type: .completeAppControl, requestId: request.requestId)
            switch await perform(request) {
            case .success(let snapshot):
                reply.messenger = snapshot
            case .failure(let failure):
                reply.errorCode = failure.code
                reply.errorMessage = failure.message
            }
            do {
                try await send(reply)
            } catch {
                // The CLI waits for this reply until its own limit; the log says why it never came.
                let reason = error.localizedDescription
                PickyLog.logger(.agentClient).error(
                    "app control reply \(request.requestId, privacy: .public) not sent: \(reason, privacy: .public)"
                )
            }
        }
    }

    /// Success carries the messenger snapshot for a messenger action, nothing for the others.
    private func perform(_ request: PickyAppControlRequest) async -> Result<PickyAppControlMessengerSnapshot?, PickyAppControlFailure> {
        switch request.action {
        case .open:
            return open(request.target).map { .failure($0) } ?? .success(nil)
        case .stopMain:
            guard await actions.stopMain() else {
                return .failure(PickyAppControlFailure(
                    code: "APP_CONTROL_FAILED",
                    message: "Picky could not stop the main agent."
                ))
            }
            return .success(nil)
        case .newMainConversation:
            let result = await actions.startNewMainConversation()
            guard result.started else {
                return .failure(PickyAppControlFailure(
                    code: "APP_CONTROL_FAILED",
                    message: result.error ?? "Picky could not start a new main conversation."
                ))
            }
            return .success(nil)
        case .messengerStatus, .messengerConnect, .messengerOwnerLink, .messengerOff:
            switch messengerOperation(request) {
            case .success(let operation):
                return await actions.messenger(operation).map { Optional($0) }
            case .failure(let failure):
                return .failure(failure)
            }
        case .unknown(let action):
            return .failure(PickyAppControlFailure(
                code: "APP_CONTROL_ACTION_UNKNOWN",
                message: "This version of Picky cannot do \(action). Update Picky and try again."
            ))
        }
    }

    private func messengerOperation(_ request: PickyAppControlRequest) -> Result<PickyAppControlMessengerOperation, PickyAppControlFailure> {
        guard let messenger = request.messenger else {
            return .failure(PickyAppControlFailure(code: "APP_CONTROL_MESSENGER_REQUIRED", message: "Name the messenger channel."))
        }
        guard messenger.channel == PickyRemoteMessengerChannel.telegram.rawValue else {
            return .failure(PickyAppControlFailure(
                code: "MESSENGER_CHANNEL_UNKNOWN",
                message: "This version of Picky cannot connect \(messenger.channel). Update Picky and try again."
            ))
        }
        switch request.action {
        case .messengerConnect:
            let fromClipboard = messenger.tokenFromClipboard == true
            if messenger.token != nil, fromClipboard {
                return .failure(PickyAppControlFailure(
                    code: "MESSENGER_TOKEN_SOURCE",
                    message: "Give the token or read it from the clipboard, not both."
                ))
            }
            return .success(.connect(
                token: messenger.token,
                fromClipboard: fromClipboard,
                openLinkOnMac: messenger.openLinkOnMac == true
            ))
        case .messengerOwnerLink:
            return .success(.ownerLink(openLinkOnMac: messenger.openLinkOnMac == true))
        case .messengerOff:
            return .success(.off)
        default:
            return .success(.status)
        }
    }

    private func open(_ rawTarget: String?) -> PickyAppControlFailure? {
        guard let rawTarget, !rawTarget.isEmpty else {
            return PickyAppControlFailure(
                code: "APP_CONTROL_TARGET_REQUIRED",
                message: "Name what to open: \(PickyAppControlFailure.targetForms)."
            )
        }
        guard let target = PickyAppControlTarget.parse(rawTarget) else {
            return PickyAppControlFailure(
                code: "APP_CONTROL_TARGET_UNKNOWN",
                message: "Picky cannot open \(rawTarget). Use \(PickyAppControlFailure.targetForms)."
            )
        }
        switch target {
        case .hub:
            actions.showHub()
        case .deepLink(let link):
            actions.presentDeepLink(link)
        case .pickle(let id):
            switch actions.pickleState(id) {
            case .open:
                actions.focusPickle(id)
            case .archived:
                return PickyAppControlFailure(
                    code: "APP_CONTROL_PICKLE_ARCHIVED",
                    message: "Pickle \(id) is archived. Run picky pickle-unarchive \(id) first, then open it."
                )
            case .missing:
                return PickyAppControlFailure(
                    code: "APP_CONTROL_TARGET_NOT_FOUND",
                    message: "No Pickle with id \(id) is on this Mac."
                )
            }
        }
        return nil
    }
}
