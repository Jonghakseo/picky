//
//  PickyFailureCopy.swift
//  Picky
//
//  What the user reads for a failed request. agentd classifies every failure
//  (agentd/src/domain/failed-turn-presentation.ts); the conversation, cards,
//  notifications, and speech all take their words from here.
//

import Foundation

/// Why a request failed, when signing in again would not fix it.
nonisolated enum PickyRequestFailureReason: String, Codable, Equatable, CaseIterable {
    case offline, timedOut, serverUnavailable, rateLimited, usageLimit, forbidden, modelUnavailable, contextTooLong, busy, unknown

    /// A reason added by a newer daemon still reads as a failure, not as raw text.
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }

    var sentence: String { L10n.t("failure.request.\(rawValue)") }
}

/// The stored sign-in to renew. `accountID` is the account that was in use when the request failed.
nonisolated struct PickySignInTarget: Hashable, Sendable {
    let provider: PickyPiOAuthLoginProvider
    let accountID: String?
}

extension PickyMessagePresentation {
    /// Picky's sentence for a failed request; nil for a code that is not a failure. Short enough
    /// for the cursor bubble, a notification, and speech.
    nonisolated var failureSentence: String? {
        switch code {
        case .providerAuthRequired:
            return L10n.t("main.reply.providerAuthRequired")
        case .providerSignInRequired:
            let account = failedAccountName
            guard signInTarget != nil else { return L10n.t("failure.signIn.unsupported", account) }
            return L10n.t(params?.cause == "signedOut" ? "failure.signIn.signedOut" : "failure.signIn.expired", account)
        case .requestFailed:
            return (params?.reason ?? .unknown).sentence
        case .agentFailedWithoutDetail:
            return PickyRequestFailureReason.unknown.sentence
        case .googleAiUltraNotEligible, .googleAiUltraUnavailable, .googleAiUltraSignInRequired, .googleAiUltraAllowanceReached:
            return localizedGoogleAiUltraText
        default:
            return nil
        }
    }

    /// One line from the AI service, in its own language, when it adds to the sentence.
    nonisolated var failureExplanation: String? {
        guard code == .requestFailed, let explanation = params?.explanation, !explanation.isEmpty else { return nil }
        return L10n.t("failure.explanation", explanation)
    }

    /// Set when signing in to this account again fixes the failure and Picky can do it.
    nonisolated var signInTarget: PickySignInTarget? {
        switch code {
        case .providerSignInRequired:
            guard let provider = params?.provider.flatMap(PickyPiOAuthLoginProvider.init(rawValue:)) else { return nil }
            return PickySignInTarget(provider: provider, accountID: params?.accountId)
        case .googleAiUltraSignInRequired:
            return PickySignInTarget(provider: .googleAIUltra, accountID: params?.accountId)
        default:
            return nil
        }
    }

    /// "Claude (me@example.com)", or only the provider when the account has no name.
    nonisolated var failedAccountName: String {
        let provider = code == .googleAiUltraSignInRequired
            ? Self.providerName(PickyPiOAuthLoginProvider.googleAIUltra.rawValue)
            : Self.providerName(params?.provider ?? "")
        guard let label = params?.accountLabel, !label.isEmpty else { return provider }
        return L10n.t("failure.account", provider, label)
    }

    /// Same names as `providerDisplayName` in agentd/src/domain/provider-names.ts.
    nonisolated static func providerName(_ id: String) -> String {
        switch id {
        case "anthropic": "Claude"
        case "openai-codex": "ChatGPT"
        case "google-ai-ultra": "Google AI Ultra"
        case "github-copilot": "GitHub Copilot"
        case "kimi-coding": "Kimi Code"
        case "xai": "xAI"
        case "openrouter": "OpenRouter"
        default: id
        }
    }
}

extension Array where Element == PickySessionMessage {
    /// The newest error of a Pickle that is still failed. Older ones are history.
    func isRecoverableError(_ message: PickySessionMessage, status: PickySessionStatus) -> Bool {
        status == .failed && message.id == last { $0.kind == .agentError }?.id
    }
}

extension PickySessionCard {
    /// `lastSummary` as a card or a notification may show it. A failed Pickle's summary is the
    /// runtime's raw error, so the newest error entry words it instead.
    var displayedSummary: String {
        guard status == .failed else { return lastSummary }
        if let sentence = failurePresentation?.failureSentence { return sentence }
        return PickyErrorText.display(lastSummary)
    }

    var failurePresentation: PickyMessagePresentation? {
        guard status == .failed, let error = messages.last(where: { $0.kind == .agentError }) else { return nil }
        // Some failures leave no error entry (a compaction, a follow-up that was not delivered). An entry from an
        // earlier failure must not speak for them; the summary and the entry of one failure carry the same text.
        let summary = lastSummary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard summary.isEmpty || summary == error.errorMessage?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return error.presentation
    }
}
