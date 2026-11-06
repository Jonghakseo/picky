//
//  PickyMcpErrorPresentation.swift
//  Picky
//
//  Plain-language lines for the raw errors the MCP list shows: a connection
//  that failed, and an mcp.json that could not be read. The raw text stays
//  available as `details`, behind a "Details" link, because the same text is
//  what a user pastes into a bug report.
//

import Foundation

struct PickyMcpErrorPresentation: Equatable {
    /// One sentence the user can act on.
    let summary: String
    /// The original text, for the collapsed "Details". nil when it adds nothing.
    let details: String?

    /// A server that failed to connect. Recognizes a missing command and a rejected sign-in; anything else gets a generic line.
    static func connection(_ raw: String) -> PickyMcpErrorPresentation {
        if let command = missingCommand(in: raw) {
            let summary = command == "npx"
                ? L10n.t("hub.mcp.error.npxMissing")
                : L10n.t("hub.mcp.error.commandMissing", command)
            return PickyMcpErrorPresentation(summary: summary, details: raw)
        }
        if isUnauthorized(raw) {
            return PickyMcpErrorPresentation(summary: L10n.t("hub.mcp.error.unauthorized"), details: raw)
        }
        return PickyMcpErrorPresentation(summary: L10n.t("hub.mcp.error.generic"), details: raw)
    }

    /// An mcp.json problem. Names the character position only when the parser's message holds one (Node's wording varies by version).
    static func configFile(_ raw: String) -> PickyMcpErrorPresentation {
        let summary = characterPosition(in: raw).map { L10n.t("hub.mcp.configError.position", Int64($0)) }
            ?? L10n.t("hub.mcp.configError.generic")
        return PickyMcpErrorPresentation(summary: summary, details: raw)
    }

    /// `spawn npx ENOENT` names the command that is not on PATH.
    private static func missingCommand(in raw: String) -> String? {
        guard let match = firstMatch(#"spawn\s+(\S+)\s+ENOENT"#, in: raw) else { return nil }
        let command = (match as NSString).lastPathComponent
        return command.isEmpty ? nil : command
    }

    private static func isUnauthorized(_ raw: String) -> Bool {
        raw.range(of: #"(?<![0-9A-Za-z])401(?![0-9A-Za-z])"#, options: .regularExpression) != nil
            || raw.range(of: "unauthorized", options: .caseInsensitive) != nil
    }

    private static func characterPosition(in raw: String) -> Int? {
        for pattern in [#"\bposition\s+(\d+)"#, #"\b(?:char(?:acter)?|offset)\s+(\d+)"#] {
            if let digits = firstMatch(pattern, in: raw, options: .caseInsensitive), let value = Int(digits) { return value }
        }
        return nil
    }

    /// The first capture group of `pattern`, or nil.
    private static func firstMatch(_ pattern: String, in text: String, options: NSRegularExpression.Options = []) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              match.numberOfRanges > 1,
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }
}
