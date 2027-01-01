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
        case .turnStoppedForMessage:
            // Never shown (`PickyConversationMessageVisibility`), so it has no copy.
            return nil
        case .agentFailedWithoutDetail:
            return L10n.t("hud.message.agentFailed")
        case .sessionPinnedFromIdlePi:
            return L10n.t("hud.message.pinnedFromIdlePi")
        case .userBashFailed:
            return L10n.t("hud.message.bashFailed", presentation?.params?.detail ?? "")
        case .providerAuthRequired:
            // Pi's own text asks for `/login`, which Picky does not offer.
            return L10n.t("hud.message.providerAuthRequired")
        case .googleAiUltraNotEligible, .googleAiUltraUnavailable, .googleAiUltraSignInRequired, .googleAiUltraAllowanceReached:
            return presentation?.localizedGoogleAiUltraText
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
        case .githubPullRequestMerged, .githubPullRequestAutoMergeEnabled,
             .githubPullRequestAutoMergeDisabled, .githubPullRequestBranchUpdated,
             .githubPullRequestReviewRequested:
            return localizedGithubPullRequestText(code)
        case .sessionCompacted, .sessionCompactedAfterOverflow:
            // Normally drawn by the compaction bubble, which owns its own title.
            return L10n.t("hud.compact.done.title")
        case .sessionCompactionFailed:
            let detail = localizedCompactFailureDetail ?? ""
            return "\(L10n.t("hud.compact.failed.title"))\n\n\(detail)"
        }
    }

    /// The note left after the user acted on the Pickle's pull request from the chip's popover.
    /// Nil when the values the sentence needs are missing, so the daemon's English text stands.
    private func localizedGithubPullRequestText(_ code: PickyMessagePresentationCode) -> String? {
        guard let params = presentation?.params, let number = params.number else { return nil }
        // Plain digits: a number formatted for the locale would read "6,296" in the pull request's name.
        let pr = String(number)
        switch code {
        case .githubPullRequestMerged:
            guard let method = params.method else { return nil }
            let sentence: String
            switch method {
            case .merge: sentence = L10n.t("hud.message.githubPr.merged.merge", pr)
            case .squash: sentence = L10n.t("hud.message.githubPr.merged.squash", pr)
            case .rebase: sentence = L10n.t("hud.message.githubPr.merged.rebase", pr)
            }
            guard params.remoteBranchDeleted == true else { return sentence }
            return "\(sentence) \(L10n.t("hud.message.githubPr.merged.remoteBranchDeleted"))"
        case .githubPullRequestAutoMergeEnabled:
            guard let method = params.method else { return nil }
            return L10n.t("hud.message.githubPr.autoMerge.enabled", pr, PickyGithubPopoverPresentation.methodLabel(method))
        case .githubPullRequestAutoMergeDisabled:
            return L10n.t("hud.message.githubPr.autoMerge.disabled", pr)
        case .githubPullRequestBranchUpdated:
            guard let rebase = params.rebase else { return nil }
            let sentence = L10n.t(rebase ? "hud.message.githubPr.branchUpdated.rebase" : "hud.message.githubPr.branchUpdated.merge", pr)
            return "\(sentence) \(L10n.t("hud.message.githubPr.branchUpdated.pull"))"
        case .githubPullRequestReviewRequested:
            guard let login = params.login, !login.isEmpty else { return nil }
            return L10n.t("hud.message.githubPr.reviewRequested", pr, login)
        default:
            return nil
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

extension PickyMessagePresentationCode {
    /// Failures the user fixes under Connected accounts, so the error offers to open it.
    nonisolated var isFixedByConnectingAnAccount: Bool {
        switch self {
        case .providerAuthRequired, .googleAiUltraSignInRequired, .googleAiUltraNotEligible: true
        default: false
        }
    }
}

extension PickyMessagePresentation {
    /// Picky's sentence for a main-agent reply it authored. Nil keeps the reply
    /// text: only codes the main agent can produce have a reply sentence.
    nonisolated var localizedMainReplyText: String? {
        switch code {
        case .providerAuthRequired:
            return L10n.t("main.reply.providerAuthRequired")
        case .googleAiUltraNotEligible, .googleAiUltraUnavailable, .googleAiUltraSignInRequired, .googleAiUltraAllowanceReached:
            return localizedGoogleAiUltraText
        default:
            return nil
        }
    }

    /// Picky's sentence for a failed request on the Google AI Ultra plan. Pi's text ends in hints for its terminal
    /// (`/login`, a Gemini API key), so only the reset time Google sent is taken from it.
    nonisolated var localizedGoogleAiUltraText: String? {
        switch code {
        case .googleAiUltraNotEligible:
            return L10n.t("hud.message.googleAiUltra.notEligible")
        case .googleAiUltraUnavailable:
            return L10n.t("hud.message.googleAiUltra.unavailable")
        case .googleAiUltraSignInRequired:
            return L10n.t("hud.message.googleAiUltra.signInRequired")
        case .googleAiUltraAllowanceReached:
            let sentence = L10n.t("hud.message.googleAiUltra.allowanceReached")
            guard let resetsIn = Self.googleAiUltraResetsIn(params?.detail) else { return sentence }
            return "\(sentence) \(L10n.t("hud.message.googleAiUltra.resetsIn", resetsIn))"
        default:
            return nil
        }
    }

    /// The time until the allowance resets, from Pi's "resets in 12d 4h" (or Google's "Resets in 5h 18m"), formatted
    /// for the user's language. Nil when Google sent no reset time.
    nonisolated static func googleAiUltraResetsIn(_ detail: String?) -> String? {
        guard let detail,
              let range = detail.range(of: #"[Rr]esets in ((?:\d+[dhm] ?)+)"#, options: .regularExpression) else { return nil }
        var components = DateComponents()
        let text = String(detail[range])
        for match in text.matches(of: /(\d+)([dhm])/) {
            guard let value = Int(match.1) else { continue }
            switch match.2 {
            case "d": components.day = value
            case "h": components.hour = value
            default: components.minute = value
            }
        }
        guard components.day != nil || components.hour != nil || components.minute != nil else { return nil }
        let formatter = DateComponentsFormatter()
        formatter.unitsStyle = .short
        formatter.allowedUnits = [.day, .hour, .minute]
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.calendar = calendar
        return formatter.string(from: components)
    }
}
