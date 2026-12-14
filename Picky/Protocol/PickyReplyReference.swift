//
//  PickyReplyReference.swift
//  Picky
//
//  The earlier message a user message replies to (`replyTo`, agentd/src/protocol-reply-reference.ts): who wrote it and the
//  words the user quoted. Only the excerpt travels, never a message id, so the agent reads the same thing whether the reply
//  came from the Mac, the phone, or Telegram; the conversation draws the excerpt above the bubble and does not jump anywhere.
//

import Foundation

nonisolated struct PickyReplyReference: Codable, Equatable, Hashable, Sendable {
    enum Role: String, Codable, Equatable, Hashable, Sendable {
        case user, assistant
    }

    /// The daemon's limit in UTF-16 code units (`REPLY_EXCERPT_MAX_CHARS`).
    static let maxExcerptLength = 2_000

    let role: Role
    let excerpt: String
    /// The user quoted part of the message (a selection) rather than all of it.
    var partial: Bool? = nil

    /// A reply to `text`, normalized as the daemon stores it; nil when nothing is left to quote.
    init?(role: Role, text: String, partial: Bool = false) {
        let excerpt = Self.normalizedExcerpt(text)
        guard !excerpt.isEmpty else { return nil }
        self.role = role
        self.excerpt = excerpt
        self.partial = partial ? true : nil
    }

    private enum CodingKeys: String, CodingKey { case role, excerpt, partial }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        role = try container.decode(Role.self, forKey: .role)
        let excerpt = Self.normalizedExcerpt(try container.decode(String.self, forKey: .excerpt))
        guard !excerpt.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .excerpt, in: container, debugDescription: "Empty reply excerpt")
        }
        self.excerpt = excerpt
        partial = try container.decodeIfPresent(Bool.self, forKey: .partial)
    }

    /// The excerpt on one line, for the composer chip and the quote above a sent bubble.
    var preview: String {
        excerpt.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Line endings folded, blank runs cut to one empty line, trimmed, and cut with an ellipsis past the limit, as the daemon does.
    static func normalizedExcerpt(_ text: String) -> String {
        var folded = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        folded = folded.replacingOccurrences(of: #"[ \t]+\n"#, with: "\n", options: .regularExpression)
        folded = folded.replacingOccurrences(of: #"\n{3,}"#, with: "\n\n", options: .regularExpression)
        folded = folded.trimmingCharacters(in: .whitespacesAndNewlines)
        guard folded.utf16.count > maxExcerptLength else { return folded }
        var cut = ""
        var units = 0
        for character in folded {
            let width = character.utf16.count
            guard units + width <= maxExcerptLength - 1 else { break }
            cut.append(character)
            units += width
        }
        return cut.trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }

    /// `text` with this reply folded in as a Markdown quotation above it, for a timed message, which keeps text only.
    func quoting(_ text: String) -> String {
        let quote = excerpt.split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces).isEmpty ? ">" : "> \($0)" }
            .joined(separator: "\n")
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? quote : "\(quote)\n\n\(text)"
    }
}

/// A malformed `replyTo` (an unknown role, an empty excerpt) is dropped instead of failing the whole message or context, as
/// the daemon's `.catch(undefined)` does. Synthesized `Codable` conformances pick this overload for every `replyTo` field.
extension KeyedDecodingContainer {
    nonisolated func decodeIfPresent(_ type: PickyReplyReference.Type, forKey key: Key) throws -> PickyReplyReference? {
        try? decode(type, forKey: key)
    }
}
