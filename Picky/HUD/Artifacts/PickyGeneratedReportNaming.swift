//
//  PickyGeneratedReportNaming.swift
//  Picky
//

import Foundation

/// Titles and file names for reports Picky writes out of conversation content.
enum PickyGeneratedReportNaming {
    /// Window-title suffix and file-name prefix for a message opened as a report.
    static func descriptor(for message: PickySessionMessage) -> (titleSuffix: String, fileNamePrefix: String) {
        switch message.kind {
        case .userText: ("Request", "request")
        case .agentText: ("Response", "response")
        case .system where message.notifyType != nil: ("Pi Extension Notice", "notify")
        case .system: ("System message", "system")
        default: ("Message", "message")
        }
    }

    /// Reduces an id to characters that are safe in a file name.
    static func fileComponent(_ value: String) -> String {
        let sanitized = value.replacingOccurrences(of: #"[^A-Za-z0-9._-]+"#, with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
        return sanitized.isEmpty ? "report" : String(sanitized.prefix(96))
    }
}
