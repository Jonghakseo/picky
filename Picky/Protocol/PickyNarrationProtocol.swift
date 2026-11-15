import Foundation

nonisolated struct PickyMainNarrationChunkEvent: Decodable, Equatable {
    let contextId: String
    let text: String
    let originSource: PickyQuickReplyOriginSource?
    let replyKind: PickyQuickReplyKind?
    let sessionId: String?
    /// What separated this sentence from the one before it in the reply. A daemon that does not
    /// send it, or sends a value this build does not know, means a space.
    let leadingBreak: PickyNarrationLeadingBreak

    private enum CodingKeys: String, CodingKey { case contextId, text, originSource, replyKind, sessionId, leadingBreak }

    init(
        contextId: String,
        text: String,
        originSource: PickyQuickReplyOriginSource?,
        replyKind: PickyQuickReplyKind?,
        sessionId: String?,
        leadingBreak: PickyNarrationLeadingBreak = .space
    ) {
        self.contextId = contextId
        self.text = text
        self.originSource = originSource
        self.replyKind = replyKind
        self.sessionId = sessionId
        self.leadingBreak = leadingBreak
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        contextId = try container.decode(String.self, forKey: .contextId)
        text = try container.decode(String.self, forKey: .text)
        originSource = try container.decodeIfPresent(PickyQuickReplyOriginSource.self, forKey: .originSource)
        replyKind = try container.decodeIfPresent(PickyQuickReplyKind.self, forKey: .replyKind)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId)
        leadingBreak = (try? container.decodeIfPresent(PickyNarrationLeadingBreak.self, forKey: .leadingBreak)) ?? .space
    }
}

/// How a narrated sentence joins the text the cursor bubble already shows. The bubble keeps the
/// reply's own paragraph and line breaks while it streams, so the final reply that replaces the
/// sentences wraps the same way and nothing moves.
nonisolated enum PickyNarrationLeadingBreak: String, Codable, Equatable {
    case paragraph, line, space, none

    var joiner: String {
        switch self {
        case .paragraph: "\n\n"
        case .line: "\n"
        case .space: " "
        case .none: ""
        }
    }
}
