//
//  PickyAppControlProtocol.swift
//  Picky
//
//  `picky open`, `picky stop`, and `picky main-new`: the daemon asks the app
//  that registered `appControl` to do what one of its own controls does
//  (`appControlRequested`), and the app answers with `completeAppControl`,
//  carrying `errorCode` and `errorMessage` when it could not. The daemon waits
//  20 seconds for that answer. Schema: agentd/src/features/app-control/schema.ts.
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
    case unknown(String)

    init(from decoder: Decoder) throws {
        let rawValue = try decoder.singleValueContainer().decode(String.self)
        switch rawValue {
        case "open": self = .open
        case "stopMain": self = .stopMain
        case "newMainConversation": self = .newMainConversation
        default: self = .unknown(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .open: "open"
        case .stopMain: "stopMain"
        case .newMainConversation: "newMainConversation"
        case .unknown(let rawValue): rawValue
        }
    }
}

nonisolated struct PickyAppControlRequest: Decodable, Equatable {
    let requestId: String
    let action: PickyAppControlAction
    /// Present only for `open`: a `picky://` link of at most 2000 characters.
    let target: String?
}
