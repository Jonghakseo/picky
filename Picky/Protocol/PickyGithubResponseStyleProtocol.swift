//
//  PickyGithubResponseStyleProtocol.swift
//  Picky
//
//  Wire models for the GitHub "대응 방식" (response styles, docs/github-connector-plan.md): the instruction a Pickle receives after
//  Picky's own header when a pull request's activity is handed to it. The Host keeps the styles and builds every message; the app
//  lists the styles it is sent (`githubResponseStylesUpdated`, to clients that registered `github`), edits them with commands, and asks
//  the Host for the exact text a hand-off would send (`githubResponsePreview`) instead of assembling it itself.
//
//  The TypeScript side is agentd/src/host/github/protocol.ts. Fixtures: contracts/github-protocol/github-response-*.json,
//  github-*-response-style*.json, github-hand-off-style/instruction, github-track-sessions-language, github-set-auto-manage-*.
//

import Foundation

/// The language the app shows, told to the Host so an unedited built-in style has its text in that language. The Host reads an
/// unknown value as English.
nonisolated enum PickyGithubStyleLanguage: String, PickyGithubLossyEnum, Codable, Equatable, Sendable {
    case ko, en
    static var fallback: Self { .en }

    /// The language of the app's current UI language code (`ko`, `en`, `ko-KR`, ...); English for any other.
    init(languageCode: String?) {
        self = languageCode?.lowercased().hasPrefix("ko") == true ? .ko : .en
    }
}

/// One response style. The three built-ins (`ask`, `act`, `actAndMerge`) always exist and cannot be deleted; the others are the user's own.
nonisolated struct PickyGithubResponseStyle: Decodable, Equatable, Identifiable, Sendable {
    /// The built-in style's id: "물어보고 대응" (`ask`), "알아서 대응" (`act`), or "알아서 대응하고 병합" (`actAndMerge`).
    enum BuiltIn: String, PickyGithubLossyEnum, Equatable, Sendable {
        case ask, act, actAndMerge
        static var fallback: Self { .ask }
    }

    let id: String
    /// In the language of the app, for an unedited built-in.
    let name: String
    let instruction: String
    /// Set only on the built-ins.
    let builtIn: BuiltIn?
    /// Exactly one style is the default.
    let isDefault: Bool
    /// A built-in whose name or instruction is not the default text: "기본값으로 되돌리기" applies. Sent only when true.
    var edited: Bool? = nil

    var isBuiltIn: Bool { builtIn != nil }
    var isEdited: Bool { edited == true }
}

/// `githubResponseStylesUpdated`: every style, the built-ins first and then the custom ones in the order they were made. The
/// asker of a style command gets its copy with `commandId` (and `styleId`, the style a save created or changed).
nonisolated struct PickyGithubResponseStylesUpdate: Decodable, Equatable, Sendable {
    let commandId: String?
    let styleId: String?
    let revision: Int
    /// The language the unedited built-ins use: the one the app last told the Host, English when it never did.
    let language: PickyGithubStyleLanguage
    let defaultStyleId: String
    let styles: [PickyGithubResponseStyle]
}

/// `githubResponsePreview`: the message a hand-off would send, in the parts the editor draws apart. `text` is `context`, a blank
/// line, `instruction`, and, when there is one, a blank line and `note`. The header is written in English, as the Host sends it.
nonisolated struct PickyGithubResponsePreview: Decodable, Equatable, Sendable {
    let commandId: String
    let text: String
    /// Picky's own header: what came in, the counts, the link, and the rule that the people's words are data.
    let context: String
    let instruction: String
    /// The pull request's own note. Absent when it has none, or when a one-off instruction replaced it.
    let note: String?
    /// True when no pull request was named: the header is a fixed example.
    let example: Bool
}

nonisolated extension PickyGithubEventDecoding {
    /// The response style events, or nil when `type` is anything else.
    static func decodeResponseStyleEventIfGithub(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "githubResponseStylesUpdated": return .githubResponseStylesUpdated(try PickyGithubResponseStylesUpdate(from: decoder))
        case "githubResponsePreview": return .githubResponsePreview(try PickyGithubResponsePreview(from: decoder))
        default: return nil
        }
    }
}

extension PickyCommandEnvelope {
    /// Asks for the styles. `language` is kept by the Host first, for a client with no session to track.
    static func githubResponseStyles(language: PickyGithubStyleLanguage? = nil, id: String = PickyGithubCommandID.makeResponseStyle()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubResponseStyles)
        command.language = language
        return command
    }

    /// Creates a custom style (`styleId` nil) or changes one; a built-in's name and instruction are editable too. The Host trims both
    /// and refuses a name that is empty, over 40 characters, or taken (without regard to case), and an instruction over 2000.
    static func githubSaveResponseStyle(
        styleId: String? = nil, name: String, instruction: String, makeDefault: Bool = false,
        id: String = PickyGithubCommandID.makeResponseStyle()
    ) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubSaveResponseStyle)
        command.styleId = styleId
        command.name = name
        command.instruction = instruction
        if makeDefault { command.makeDefault = true }
        return command
    }

    /// Deletes a custom style. A built-in is refused.
    static func githubDeleteResponseStyle(styleId: String, id: String = PickyGithubCommandID.makeResponseStyle()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubDeleteResponseStyle)
        command.styleId = styleId
        return command
    }

    /// "기본값으로 되돌리기" for a built-in.
    static func githubResetResponseStyle(styleId: String, id: String = PickyGithubCommandID.makeResponseStyle()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubResetResponseStyle)
        command.styleId = styleId
        return command
    }

    static func githubSetDefaultResponseStyle(styleId: String, id: String = PickyGithubCommandID.makeResponseStyle()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubSetDefaultResponseStyle)
        command.styleId = styleId
        return command
    }

    /// The exact message a hand-off would send. `instruction` is unsaved text (it wins), else `styleId` names the style, else the
    /// pull request's own or the default one is used. A pull request (`sessionId`, `repo`, `number`, all three) makes the header and the
    /// note the real ones; without it the header is a fixed example.
    static func githubResponsePreview(
        styleId: String? = nil, instruction: String? = nil, sessionId: String? = nil, repo: String? = nil, number: Int? = nil,
        id: String = PickyGithubCommandID.makeResponseStyle()
    ) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubResponsePreview, sessionId: sessionId)
        command.styleId = styleId
        command.instruction = instruction
        command.repo = repo
        command.number = number
        return command
    }
}
