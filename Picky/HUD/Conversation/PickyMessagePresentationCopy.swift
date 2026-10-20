//
//  PickyMessagePresentationCopy.swift
//  Picky
//
//  Turns the semantic codes agentd attaches to its own journal entries into
//  catalog copy. The daemon writes English text for the CLI and for readers
//  that predate a code; Picky renders this instead whenever a code is present.
//

import Foundation

extension PickySessionMessage {
    /// Localized body for a journal entry Picky authored. Nil when the daemon sent no code, or
    /// one this build does not know, in which case the daemon's English text stands.
    var localizedPresentationText: String? {
        guard let code = presentation?.code else { return nil }
        switch code {
        case .sessionCancelledByUser:
            return L10n.t("hud.message.cancelledByUser")
        case .agentFailedWithoutDetail:
            return L10n.t("hud.message.agentFailed")
        case .sessionPinnedFromIdlePi:
            return L10n.t("hud.message.pinnedFromIdlePi")
        case .userBashFailed:
            return L10n.t("hud.message.bashFailed", presentation?.params?.detail ?? "")
        case .providerAuthRequired:
            // Pi's own text asks for `/login`, which Picky does not offer.
            return L10n.t("hud.message.providerAuthRequired")
        case .sessionInterruptedByRestart:
            let sentence = L10n.t("hud.message.interruptedByRestart")
            let unsent = presentation?.params?.detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !unsent.isEmpty else { return sentence }
            // The user's own words, quoted so they read as what they wrote, not as Picky's text.
            return "\(sentence)\n\n\(L10n.t("hud.message.interruptedByRestart.unsent"))\n\n\(Self.markdownQuote(unsent))"
        case .workingDirectoryRecreated:
            return L10n.t("hud.message.workingFolderRecreated", Self.displayPath(presentation?.params?.detail))
        case .workingDirectoryMoved:
            return L10n.t("hud.message.workingFolderMoved", Self.displayPath(presentation?.params?.detail))
        case .sessionCompacted, .sessionCompactedAfterOverflow:
            // Normally drawn by the compaction bubble, which owns its own title.
            return L10n.t("hud.compact.done.title")
        case .sessionCompactionFailed:
            let detail = localizedCompactFailureDetail ?? ""
            return "\(L10n.t("hud.compact.failed.title"))\n\n\(detail)"
        }
    }

    /// Body of the compaction-failure bubble: the summarizer's own words, then what that means
    /// for the conversation. Nil when the daemon sent no typed parameters for this failure.
    var localizedCompactFailureDetail: String? {
        guard presentation?.code == .sessionCompactionFailed, let params = presentation?.params else { return nil }
        let detail = params.detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let outcome = [L10n.t("hud.compact.failed.notReduced"), Self.localizedUsageSentence(params)]
            .compactMap { $0 }
            .joined(separator: " ")
        return detail.isEmpty ? outcome : "\(detail)\n\n\(outcome)"
    }

    private static func localizedUsageSentence(_ params: PickyMessagePresentationParams) -> String? {
        guard let contextWindow = params.contextWindowTokens else { return nil }
        return L10n.t(
            "hud.compact.failed.usage",
            localizedTokenCount(params.contextTokens),
            localizedTokenCount(contextWindow)
        )
    }

    private static func localizedTokenCount(_ value: Double?) -> String {
        guard let value else { return L10n.t("hud.message.tokenCount.unknown") }
        return Int(value.rounded()).formatted(.number.locale(LocaleManager.nonisolatedEffectiveLocale))
    }

    /// A folder path as inline code, so markdown never reads underscores or asterisks in it.
    private static func displayPath(_ path: String?) -> String {
        let abbreviated = ((path ?? "") as NSString).abbreviatingWithTildeInPath
        return "`\(abbreviated.replacingOccurrences(of: "`", with: "'"))`"
    }

    private static func markdownQuote(_ text: String) -> String {
        text.components(separatedBy: "\n").map { $0.isEmpty ? ">" : "> \($0)" }.joined(separator: "\n")
    }
}

extension PickyMessagePresentation {
    /// Picky's sentence for a main-agent reply it authored. Nil keeps the reply
    /// text: only codes the main agent can produce have a reply sentence.
    var localizedMainReplyText: String? {
        guard code == .providerAuthRequired else { return nil }
        return L10n.t("main.reply.providerAuthRequired")
    }
}
