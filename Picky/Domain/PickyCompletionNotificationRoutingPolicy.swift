//
//  PickyCompletionNotificationRoutingPolicy.swift
//  Picky
//
//  Pure presentation of the macOS banner for a finished Pickle. Which channels a
//  completion uses, and that it is delivered once, are the Host's decision.
//

import Foundation

enum PickyCompletionNotificationRoutingPolicy {
    static func macOSNotification(
        for notice: PickyCompletionNotice,
        localizer: (String) -> String = { L10n.t($0) }
    ) -> (title: String, body: String, identifier: String) {
        (
            title: localizer("notif.session.completed.title"),
            body: plainText(notice.summary ?? "").nonEmpty ?? plainText(notice.title),
            identifier: notice.completionId
        )
    }

    private static func plainText(_ markdown: String) -> String {
        guard let parsed = try? AttributedString(markdown: markdown) else {
            return markdown.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        // Foundation removes block separators; restore them without splitting inline emphasis.
        var text = ""
        var previousIntent: PresentationIntent?
        for run in parsed.runs {
            if run.presentationIntent?.components.contains(where: { $0.kind == .thematicBreak }) == true {
                continue
            }
            if !text.isEmpty, run.presentationIntent != previousIntent {
                text += "\n"
            }
            text += String(parsed[run.range].characters)
            previousIntent = run.presentationIntent
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
