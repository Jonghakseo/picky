//
//  PickyErrorText.swift
//  Picky
//
//  The gate for error text that has no presentation code: a refused command
//  or a daemon result. It runs where such text enters the app, so Picky's own
//  sentences never pass through it.
//

import Foundation

nonisolated enum PickyErrorText {
    /// The text when a person can read it, otherwise Picky's general sentence. The daemon already
    /// wrote the full text to its log.
    static func display(_ raw: String) -> String {
        presentable(raw) ?? L10n.t("failure.request.unknown")
    }

    /// Nil when the text carries a stack, a response body, or a path inside the app. An address keeps
    /// only its host. A folder of the user's own stays: it says which one to look at. Same rule as
    /// `presentableErrorText` in agentd/src/domain/error-text.ts; the contract fixture
    /// contracts/errors/presentable-error-text.json holds both to it.
    static func presentable(_ raw: String) -> String? {
        // An error can quote a whole web page; matching all of it would hold the main thread.
        let text = String(raw.prefix(readLimit))
            .replacingOccurrences(of: webAddress, with: "$1", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.range(of: internalDetail, options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
        return text
    }

    private static let readLimit = 20_000
    private static let internalDetail =
        #"\n[ \t]*at[ \t]+\S|\b(?:stack|url|body)=|file://|node_modules|\.app/Contents/|\{\s*\\?"|</?(?:!doctype|[a-z][a-z0-9]*)(?:\s[^<>]*)?(?:>|$)|\[redacted\]|(?:access|refresh|id)_?token["']?\s*[=:]"#
    private static let webAddress = #"https?://(?:[^\s/@]+@)?([^\s/?#"'\)\],]+)[^\s"'\)\],]*"#
}

/// An `errorMessage` of a daemon result, ready to show once decoded.
@propertyWrapper
nonisolated struct PickyDaemonErrorText: Codable, Equatable, Sendable {
    var wrappedValue: String?

    init(wrappedValue: String?) { self.wrappedValue = wrappedValue }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        wrappedValue = container.decodeNil() ? nil : PickyErrorText.display(try container.decode(String.self))
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(wrappedValue)
    }
}

extension KeyedDecodingContainer {
    /// A missing key is no error, as for a plain optional.
    nonisolated func decode(_ type: PickyDaemonErrorText.Type, forKey key: Key) throws -> PickyDaemonErrorText {
        try decodeIfPresent(type, forKey: key) ?? PickyDaemonErrorText(wrappedValue: nil)
    }
}
