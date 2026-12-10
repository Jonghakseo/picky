//
//  PickyAppControlProtocol.swift
//  Picky
//
//  `picky open`, `picky stop`, `picky main-new`, and `picky telegram-*`: the
//  daemon asks the app that registered `appControl` to do what one of its own
//  controls does (`appControlRequested`), and the app answers with
//  `completeAppControl`, carrying `errorCode` and `errorMessage` when it could
//  not, and for a messenger action the channel's snapshot in `messenger`. The
//  daemon waits 20 seconds for `open`, `stopMain`, and `newMainConversation`,
//  6 minutes for `messengerConnect` (the user may have to confirm on the
//  Mac), and 30 seconds for the other messenger actions. Schema:
//  agentd/src/features/app-control/schema.ts.
//

import Foundation

/// What the daemon asks for. A newer daemon may add an action; it decodes as
/// `unknown` so the request can still be answered instead of dropped.
nonisolated enum PickyAppControlAction: Decodable, Equatable {
    /// Show the `picky://` link in `target` and bring it forward.
    case open
    /// The Stop control of the main agent.
    case stopMain
    /// The New conversation control of the main agent.
    case newMainConversation
    /// `picky telegram-status`: the Telegram row of Hub > Remote access, as a snapshot.
    case messengerStatus
    /// `picky telegram-connect`: save a bot token and turn the channel on, after the user confirms in the Hub.
    case messengerConnect
    /// `picky telegram-link`: a one-time owner link.
    case messengerOwnerLink
    /// `picky telegram-off`: the channel's switch, off.
    case messengerOff
    case unknown(String)

    init(from decoder: Decoder) throws {
        let rawValue = try decoder.singleValueContainer().decode(String.self)
        switch rawValue {
        case "open": self = .open
        case "stopMain": self = .stopMain
        case "newMainConversation": self = .newMainConversation
        case "messengerStatus": self = .messengerStatus
        case "messengerConnect": self = .messengerConnect
        case "messengerOwnerLink": self = .messengerOwnerLink
        case "messengerOff": self = .messengerOff
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .open: "open"
        case .stopMain: "stopMain"
        case .newMainConversation: "newMainConversation"
        case .messengerStatus: "messengerStatus"
        case .messengerConnect: "messengerConnect"
        case .messengerOwnerLink: "messengerOwnerLink"
        case .messengerOff: "messengerOff"
        case .unknown(let rawValue): rawValue
        }
    }
}

nonisolated struct PickyAppControlRequest: Decodable, Equatable {
    let requestId: String
    let action: PickyAppControlAction
    /// Present only for `open`: a `picky://` link of at most 2000 characters.
    let target: String?
    /// Present only for the messenger actions.
    var messenger: PickyAppControlMessengerRequest? = nil
}

/// Which channel a messenger action is about, and for `messengerConnect` where the bot token comes from.
/// `token` is a secret: it is never logged, put in an error, or kept anywhere but the Keychain.
nonisolated struct PickyAppControlMessengerRequest: Decodable, Equatable {
    /// A string, not an enum: a channel this app does not know is answered, not dropped.
    let channel: String
    let token: String?
    /// Read the bot token from the Mac's clipboard, so it never passes through the CLI's arguments.
    let tokenFromClipboard: Bool?
    /// Only on `messengerConnect` and `messengerOwnerLink`: also open the owner link in Telegram on this Mac.
    var openLinkOnMac: Bool? = nil
}

/// The channel as the Hub's Telegram row shows it: the setting, the Keychain, and the gateway's last report.
/// Mirrors `MessengerControlSnapshotSchema`.
nonisolated struct PickyAppControlMessengerSnapshot: Codable, Equatable {
    nonisolated enum State: String, Codable, Equatable {
        case off, tokenRequired, connecting, awaitingOwner, connected, reconnecting, failed
    }

    nonisolated struct Person: Codable, Equatable {
        var name: String
        var username: String?
    }

    nonisolated struct Owner: Codable, Equatable {
        var name: String
        var username: String?
        var approvedAt: Date
    }

    nonisolated struct Failure: Codable, Equatable {
        var code: String
        var retryAt: Date?
    }

    /// The link itself never leaves the app: the Hub shows it as a QR code, and the CLI hears only
    /// until when it is good and whether it was also opened in Telegram on this Mac.
    nonisolated struct OwnerLink: Codable, Equatable {
        var expiresAt: Date
        var openedOnMac: Bool
    }

    var channel: String
    var enabled: Bool
    var tokenSaved: Bool
    var state: State
    var account: Person?
    var owner: Owner?
    var failure: Failure?
    var ownerLink: OwnerLink?
}
