//
//  PickyAppControlResponder.swift
//  Picky
//
//  `picky open`, `picky stop`, and `picky main-new` reach the app as
//  `appControlRequested`. Each one does what the matching control in Picky's
//  windows does: a clicked `picky://` link, the Stop pill, New conversation.
//  The answer goes back to the CLI, which is why its messages are plain English.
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

    static let targetForms = "picky://hub, picky://hub/<page>, picky://settings/<section>, picky://inbox/<id>, picky://meeting/<id>, picky://panel/<tab>, or picky://pickle/<session id>"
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
            if let failure = await perform(request) {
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

    private func perform(_ request: PickyAppControlRequest) async -> PickyAppControlFailure? {
        switch request.action {
        case .open:
            return open(request.target)
        case .stopMain:
            guard await actions.stopMain() else {
                return PickyAppControlFailure(
                    code: "APP_CONTROL_FAILED",
                    message: "Picky could not stop the main agent."
                )
            }
            return nil
        case .newMainConversation:
            let result = await actions.startNewMainConversation()
            guard result.started else {
                return PickyAppControlFailure(
                    code: "APP_CONTROL_FAILED",
                    message: result.error ?? "Picky could not start a new main conversation."
                )
            }
            return nil
        case .unknown(let action):
            return PickyAppControlFailure(
                code: "APP_CONTROL_ACTION_UNKNOWN",
                message: "This version of Picky cannot do \(action). Update Picky and try again."
            )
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
