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

    /// Short label for the side panel header and the report window tab, such as
    /// "10:15 응답". The time is the message's send time.
    static func documentTitle(for message: PickySessionMessage, locale: Locale = .current) -> String {
        let time = PickyReportDocumentNaming.timeLabel(message.createdAt, locale: locale)
        switch message.kind {
        case .userText: return L10n.t("hud.report.document.request", time)
        case .agentText: return L10n.t("hud.report.document.response", time)
        default: return L10n.t("hud.report.document.message", time)
        }
    }

    /// Reduces an id to characters that are safe in a file name.
    static func fileComponent(_ value: String) -> String {
        let sanitized = value.replacingOccurrences(of: #"[^A-Za-z0-9._-]+"#, with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
        return sanitized.isEmpty ? "report" : String(sanitized.prefix(96))
    }
}
