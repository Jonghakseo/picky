//
//  PickyExtensionUIProtocolModels.swift
//  Picky
//
//  Codable extension UI models shared with picky-agentd contract fixtures.
//

import Foundation

enum PickyExtensionNotifyType: String, Codable, Equatable {
    case info
    case warning
    case error
}

struct PickyExtensionUiRequest: Codable, nonisolated Equatable, Identifiable {
    let id: String
    let sessionId: String
    let method: String
    let title: String?
    let prompt: String?
    let description: String?
    let options: [String]?
    let questions: [PickyExtensionUiQuestion]?
    let createdAt: Date
    let text: String?
    let notifyType: PickyExtensionNotifyType?
    /// Set only on confirmations Picky's own tools ask for; the app draws them from its catalog.
    let presentation: PickyExtensionUiPresentation?

    init(
        id: String,
        sessionId: String,
        method: String,
        title: String? = nil,
        prompt: String? = nil,
        description: String? = nil,
        options: [String]? = nil,
        questions: [PickyExtensionUiQuestion]? = nil,
        createdAt: Date,
        text: String? = nil,
        notifyType: PickyExtensionNotifyType? = nil,
        presentation: PickyExtensionUiPresentation? = nil
    ) {
        self.id = id
        self.sessionId = sessionId
        self.method = method
        self.title = title
        self.prompt = prompt
        self.description = description
        self.options = options
        self.questions = questions
        self.createdAt = createdAt
        self.text = text
        self.notifyType = notifyType
        self.presentation = presentation
    }
}

enum PickyExtensionUiPresentationCode: String, Codable, Equatable {
    case connectorGmailSearch
    case connectorGmailReadThread
    case connectorGmailCreateDraft
    /// A Pickle or the main agent asks to use a Vault token (docs/vault-implementation.md 7.3).
    case vaultUseApproval
}

/// Values the user supplied (a search query, a thread id, recipients, a subject), shown verbatim.
struct PickyExtensionUiPresentationParams: Codable, nonisolated Equatable {
    var query: String? = nil
    var threadId: String? = nil
    var to: String? = nil
    var subject: String? = nil
    /// `vaultUseApproval`: the item's name, who asks (`main` or `pickle`, with the Pickle's title when it has one), what the request
    /// does (`GET api.example.com/v1/issues`), the remember-scopes on offer (`once`, `session`, `always`), and how long the dialog
    /// waits before it denies. `route` is `http` (a token on a request; the default), `browser` (a login typed into a page, with
    /// `secrets` naming `password` and `otp` among what it types), `otpEnroll` (an OTP registered from a page's QR), or `command` (a token put in a command's environment; `target` is `NAME=… command`).
    var item: String? = nil
    var requesterKind: String? = nil
    var requesterLabel: String? = nil
    /// The title of the main agent's Task that asks; absent when the agent itself asks.
    var requesterTask: String? = nil
    var target: String? = nil
    var scopes: [String]? = nil
    var timeoutSeconds: Int? = nil
    var route: String? = nil
    var secrets: [String]? = nil
}

/// Semantic identity of a confirmation agentd asks on Picky's behalf. The daemon never picks a
/// language: it sends a code plus the user's own values and the app renders the sentence from its
/// catalog, while the request's English `title` / `description` / option labels stay as the
/// fallback for older apps.
struct PickyExtensionUiPresentation: Codable, nonisolated Equatable {
    /// Nil when this build cannot read the presentation (unknown code, or missing or malformed
    /// `params` for a code that needs them); callers then keep the daemon's English text.
    let code: PickyExtensionUiPresentationCode?
    let params: PickyExtensionUiPresentationParams?

    init(code: PickyExtensionUiPresentationCode?, params: PickyExtensionUiPresentationParams? = nil) {
        self.code = code
        self.params = params
    }

    private enum CodingKeys: String, CodingKey { case code, params }

    /// Never throws: a malformed presentation must not make the whole request, and with it the
    /// session snapshot, undecodable. Mirrors `PickyExtensionUiPresentationSchema` in agentd/src/protocol.ts.
    init(from decoder: Decoder) throws {
        guard let container = try? decoder.container(keyedBy: CodingKeys.self),
              let rawCode = try? container.decodeIfPresent(String.self, forKey: .code),
              let decodedCode = PickyExtensionUiPresentationCode(rawValue: rawCode),
              let decodedParams = try? container.decode(PickyExtensionUiPresentationParams.self, forKey: .params),
              Self.hasRequiredParams(decodedCode, decodedParams)
        else {
            code = nil
            params = nil
            return
        }
        code = decodedCode
        params = decodedParams
    }

    private static func hasRequiredParams(_ code: PickyExtensionUiPresentationCode, _ params: PickyExtensionUiPresentationParams) -> Bool {
        switch code {
        case .connectorGmailSearch: return params.query != nil
        case .connectorGmailReadThread: return params.threadId != nil
        case .connectorGmailCreateDraft: return params.to != nil && params.subject != nil
        case .vaultUseApproval: return params.item != nil && params.target != nil && params.requesterKind != nil
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(code?.rawValue, forKey: .code)
        try container.encodeIfPresent(params, forKey: .params)
    }
}

struct PickyExtensionUiQuestion: Codable, Equatable, Identifiable {
    let id: String?
    let type: PickyExtensionUiQuestionType
    let prompt: String?
    let label: String?
    let options: [PickyExtensionUiQuestionOption]?
    let allowOther: Bool?
    let required: Bool?
    let placeholder: String?
    let defaultValue: JSONValue?

    enum CodingKeys: String, CodingKey {
        case id, type, prompt, label, options, allowOther, required, placeholder
        case defaultValue = "default"
    }

    /// An omitted value preserves the interactive form's default Other input.
    var allowsOther: Bool { allowOther ?? true }

}

enum PickyExtensionUiQuestionType: String, Codable, Equatable {
    case radio, checkbox, text
}

struct PickyExtensionUiQuestionOption: Codable, Equatable, Identifiable {
    let value: String
    let label: String
    let description: String?

    enum CodingKeys: String, CodingKey {
        case value, label, description
    }

    var id: String { value }

    init(value: String, label: String, description: String? = nil) {
        self.value = value
        self.label = label
        self.description = description
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(String.self) {
            self.value = value
            self.label = value
            self.description = nil
            return
        }
        let object = try decoder.container(keyedBy: CodingKeys.self)
        self.value = try object.decode(String.self, forKey: .value)
        self.label = try object.decode(String.self, forKey: .label)
        self.description = try object.decodeIfPresent(String.self, forKey: .description)
    }
}
