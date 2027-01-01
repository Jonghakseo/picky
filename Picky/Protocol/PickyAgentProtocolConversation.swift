//
//  PickyAgentProtocolConversation.swift
//  Picky
//
//  Codable app-daemon conversation protocol models.
//

import Foundation

enum PickyMessageOrigin: String, Codable, Equatable {
    case user
    case mainAgent = "main_agent"
    case piExtension = "pi_extension"
}

enum PickySessionMessageKind: String, Codable, Equatable {
    case userText = "user_text"
    case agentText = "agent_text"
    case agentThinking = "agent_thinking"
    case agentQuestion = "agent_question"
    case agentError = "agent_error"
    case agentActivity = "agent_activity"
    case commandReceipt = "command_receipt"
    case subagentInvocation = "subagent_invocation"
    case system

    init(from decoder: Decoder) throws {
        let rawValue = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: rawValue) ?? .system
    }
}

enum PickyCommandReceiptStatus: String, Codable, Equatable {
    case submitted
    case failed
}

struct PickyCommandReceipt: Codable, nonisolated Equatable {
    let command: String
    let status: PickyCommandReceiptStatus
    let detail: String?
}

/// Pi compaction outcome attached to the "Session compacted" system message.
/// `tokensAfter` is Pi's estimate of the context that survived compaction.
struct PickyCompactionResult: Codable, nonisolated Equatable {
    let tokensBefore: Double
    var tokensAfter: Double? = nil
    var summary: String? = nil
}

struct PickyAssistantRunMetadata: Codable, nonisolated Equatable {
    var model: String?
    var thinkingLevel: PickyMainAgentThinkingLevel?

    var displayText: String? {
        let parts = [model.map(Self.compactModelName), thinkingLevel?.rawValue]
            .compactMap { value -> String? in
                let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                return trimmed.isEmpty ? nil : trimmed
            }
        guard !parts.isEmpty else { return nil }
        return parts.joined(separator: " ")
    }

    /// Last path segment without the "claude-" / "openai-" vendor prefix.
    /// Shared by the header tooltip and the composer settings chip.
    nonisolated static func compactModelName(_ rawModel: String) -> String {
        let leaf = rawModel.split(separator: "/").last.map(String.init) ?? rawModel
        for prefix in ["claude-", "openai-"] where leaf.hasPrefix(prefix) {
            return String(leaf.dropFirst(prefix.count))
        }
        return leaf
    }
}

/// Semantic identity of a journal entry agentd wrote on Picky's behalf. The daemon never picks
/// a language: it sends a code (plus any external detail it had to quote) and the app renders
/// the sentence from its own catalog.
nonisolated enum PickyMessagePresentationCode: String, Codable, Equatable {
    case sessionCancelledByUser
    /// Picky stopped the turn itself, to deliver a message the user sent (auto delivery). Only in
    /// journals saved up to 0.24.6; the conversation hides it.
    case turnStoppedForMessage
    case agentFailedWithoutDetail
    case sessionCompacted
    case sessionCompactedAfterOverflow
    case sessionCompactionFailed
    case sessionPinnedFromIdlePi
    case userBashFailed
    /// Pi refused the prompt before delivery because no AI account could authenticate.
    case providerAuthRequired
    /// A delivered request failed because this stored sign-in expired, was revoked, or is gone.
    /// Params: `provider`, `cause`, and the account that was in use (`accountId`, `accountLabel`).
    case providerSignInRequired
    /// Any other failed request. Params: `reason`, and `explanation` when the provider's own line helps.
    case requestFailed
    /// A request on the Google AI Ultra plan failed. `detail` quotes Pi's text (Google's message, a reset time).
    /// The account has no AI Ultra plan (a Pro plan, or none).
    case googleAiUltraNotEligible
    /// Google turned the plan off for Pi's client; the user cannot fix it.
    case googleAiUltraUnavailable
    /// The sign-in ended (Google ends it every 7 days) or lost access.
    case googleAiUltraSignInRequired
    /// The plan's monthly allowance, shared by all its models, is used up.
    case googleAiUltraAllowanceReached
    /// A daemon restart stopped the Pickle mid-work. `detail`, when present, quotes the
    /// queued input that was never sent.
    case sessionInterruptedByRestart
    /// The user continued a Pickle whose folder was deleted by recreating it empty. `detail` is the path.
    case workingDirectoryRecreated
    /// The user moved a Pickle whose folder was deleted to another folder. `detail` is the new path.
    case workingDirectoryMoved
    /// The user merged the Pickle's pull request from the chip's popover. Params: `number`, `method`,
    /// and `remoteBranchDeleted` when the remote head branch went too.
    case githubPullRequestMerged
    /// The user turned on auto-merge. Params: `number`, `method`.
    case githubPullRequestAutoMergeEnabled
    /// The user turned off auto-merge. Params: `number`.
    case githubPullRequestAutoMergeDisabled
    /// The user updated the pull request's branch from its base. Params: `number`, `rebase`.
    case githubPullRequestBranchUpdated
    /// The user asked a reviewer to look again. Params: `number`, `login`.
    case githubPullRequestReviewRequested
}

/// Values a presentation code needs that only the daemon knows. `detail` is text produced
/// outside Picky (a shell failure, Pi's summarization error) and is shown verbatim.
nonisolated struct PickyMessagePresentationParams: Codable, Equatable {
    var detail: String? = nil
    /// `nil` when Pi had not reported a token count yet.
    var contextTokens: Double? = nil
    var contextWindowTokens: Double? = nil
    /// Pull request number of the `githubPullRequest*` codes.
    var number: Int? = nil
    /// Merge method the user chose for `githubPullRequestMerged` and `githubPullRequestAutoMergeEnabled`.
    var method: PickyGithubMergeMethod? = nil
    /// `githubPullRequestMerged`: the remote head branch was deleted too.
    var remoteBranchDeleted: Bool? = nil
    /// `githubPullRequestBranchUpdated`: the branch was rebased instead of merged with its base.
    var rebase: Bool? = nil
    /// `githubPullRequestReviewRequested`: the GitHub login that was asked.
    var login: String? = nil
    /// `providerSignInRequired`: Pi's provider id, and "expired" or "signedOut".
    var provider: String? = nil
    var cause: String? = nil
    var accountId: String? = nil
    var accountLabel: String? = nil
    /// `requestFailed`.
    var reason: PickyRequestFailureReason? = nil
    var explanation: String? = nil
}

nonisolated struct PickyMessagePresentation: Codable, Equatable {
    /// Nil when the daemon sent no usable presentation for this build (unknown code, or a
    /// payload this build cannot read); callers then keep the daemon's English
    /// `text`/`errorMessage`. `params` is nil whenever `code` is.
    let code: PickyMessagePresentationCode?
    let params: PickyMessagePresentationParams?

    init(code: PickyMessagePresentationCode?, params: PickyMessagePresentationParams? = nil) {
        self.code = code
        self.params = params
    }

    private enum CodingKeys: String, CodingKey { case code, params }

    /// Whether `params` carries what the code's sentence is built around: a string only the daemon
    /// has, or the pull request's number and the choice the user made. Without it the catalog copy
    /// would render with a hole where the cause belongs, so the presentation is unusable.
    /// Mirrors the required `params` of `PickyMessagePresentationSchema` in
    /// agentd/src/protocol-message-presentation.ts.
    private static func hasRequiredParams(_ code: PickyMessagePresentationCode, _ params: PickyMessagePresentationParams?) -> Bool {
        switch code {
        case .userBashFailed, .sessionCompactionFailed, .workingDirectoryRecreated, .workingDirectoryMoved,
             .googleAiUltraNotEligible, .googleAiUltraUnavailable, .googleAiUltraSignInRequired, .googleAiUltraAllowanceReached:
            return params?.detail != nil
        case .githubPullRequestMerged, .githubPullRequestAutoMergeEnabled:
            return params?.number != nil && params?.method != nil
        case .githubPullRequestAutoMergeDisabled:
            return params?.number != nil
        case .githubPullRequestBranchUpdated:
            return params?.number != nil && params?.rebase != nil
        case .githubPullRequestReviewRequested:
            return params?.number != nil && !(params?.login ?? "").isEmpty
        case .providerSignInRequired:
            return !(params?.provider ?? "").isEmpty
        case .requestFailed:
            return params?.reason != nil
        case .sessionCancelledByUser, .turnStoppedForMessage, .agentFailedWithoutDetail, .sessionCompacted,
             .sessionCompactedAfterOverflow, .sessionPinnedFromIdlePi, .providerAuthRequired,
             .sessionInterruptedByRestart:
            return true
        }
    }

    /// Never throws, and never keeps half of a presentation: anything the daemon's own schema
    /// would reject (a non-object value, an unknown code, missing or malformed `params` for a
    /// code that needs them) decodes as no presentation at all, exactly like the TypeScript
    /// `.catch(undefined)`. A malformed presentation must not make the whole message — and with
    /// it the session snapshot — undecodable, and a surviving code without its detail would
    /// replace the daemon's English fallback with a sentence that has a blank where the cause is.
    init(from decoder: Decoder) throws {
        guard let container = try? decoder.container(keyedBy: CodingKeys.self),
              let rawCode = try? container.decodeIfPresent(String.self, forKey: .code),
              let decodedCode = PickyMessagePresentationCode(rawValue: rawCode)
        else {
            code = nil
            params = nil
            return
        }

        // A missing `params` key is normal: most codes carry none. Only a key that is present
        // and unreadable is evidence that this build cannot trust the payload, so the two are
        // kept apart here. A `null` reads as "no params", matching the daemon's schema, which
        // ignores the key entirely for codes that declare none.
        var decodedParams: PickyMessagePresentationParams?
        if container.contains(.params), (try? container.decodeNil(forKey: .params)) == false {
            guard let parsed = try? container.decode(PickyMessagePresentationParams.self, forKey: .params) else {
                code = nil
                params = nil
                return
            }
            decodedParams = parsed
        }

        guard Self.hasRequiredParams(decodedCode, decodedParams) else {
            code = nil
            params = nil
            return
        }
        code = decodedCode
        params = decodedParams
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(code?.rawValue, forKey: .code)
        try container.encodeIfPresent(params, forKey: .params)
    }
}

struct PickyToolImage: Codable, nonisolated Equatable {
    var toolCallId: String? = nil
    let toolName: String
    let path: String
    var mimeType: String? = nil
}

/// The screen context that travelled with one user message: the screenshots the
/// model received plus plain details. Files live in Picky's temporary screenshot
/// folder and can disappear; the conversation then draws nothing for them.
struct PickyScreenContextAttachment: Codable, nonisolated Equatable {
    struct Screenshot: Codable, nonisolated Equatable {
        let path: String
        var label: String? = nil
        var widthInPixels: Int? = nil
        var heightInPixels: Int? = nil
        var isCursorScreen: Bool? = nil
    }

    let screenshots: [Screenshot]
    var appName: String? = nil
    var windowTitle: String? = nil
    var url: String? = nil
    var selectedText: String? = nil
    /// ISO-8601 text, kept as a string so every decoder this model passes through accepts it.
    var capturedAt: String? = nil
}

/// One "label · answer" line agentd records on an answered question message.
struct PickyQuestionAnswerRow: Codable, Equatable {
    let label: String
    let value: String
}

struct PickySessionMessage: Codable, nonisolated Equatable, Identifiable {
    let id: String
    let kind: PickySessionMessageKind
    let createdAt: Date
    let originatedBy: PickyMessageOrigin?
    let text: String?
    let question: PickyExtensionUiRequest?
    let cancelledAt: Date?
    let activitySnapshot: PickyActivitySummary?
    var assistantRun: PickyAssistantRunMetadata? = nil
    let errorContext: String?
    let errorMessage: String?
    var notifyType: PickyExtensionNotifyType? = nil
    /// Pi's `customType` for role="custom" extension messages. Any tagged
    /// message renders as a labeled, collapsible bubble instead of a plain
    /// system one. Nil for every message Pi did not tag.
    var customType: String? = nil
    var commandReceipt: PickyCommandReceipt? = nil
    var compaction: PickyCompactionResult? = nil
    var subagentInvocation: PickySubagentInvocation? = nil
    /// Count of image attachments that travelled with this user_text via the
    /// structured context channel (PTT / QuickInput screenshots). Nil for
    /// messages that have no attachments or for non-user kinds.
    var attachedImagesCount: Int? = nil
    /// What those screenshots were; drawn as thumbnails under the user bubble.
    var screenContext: PickyScreenContextAttachment? = nil
    /// The inbox item this user message was written about; drawn as a reference line under the bubble.
    var inboxItem: PickyInboxItemReference? = nil
    /// The pull request activity a Host hand-off delivered. The conversation draws one line for it instead of `text`, which is the
    /// model's instruction; a message without it (an older Host) shows `text` as before.
    var githubActivity: PickyGithubActivityReference? = nil
    /// The earlier message this user message replied to; drawn as a quote above the bubble.
    var replyTo: PickyReplyReference? = nil
    /// Image a tool handed to the model (Pi `read` on an image file). Rides on a
    /// `system` message; the HUD loads the local file, the journal keeps only the path.
    var toolImage: PickyToolImage? = nil
    /// Set only on entries Picky itself authored; see `PickyMessagePresentationCode`.
    var presentation: PickyMessagePresentation? = nil
    /// What the user answered on an `agentQuestion`, shown in the collapsed bubble.
    var answerRows: [PickyQuestionAnswerRow]? = nil
    /// The submitted askUserQuestion picks per question key (option values or typed text).
    var answerValues: [String: JSONValue]? = nil
}

extension PickySessionMessage {
    /// Markdown content that the user can pop open in the report viewer. Originally
    /// limited to `.agentText` (the latest agent reply), this now also covers user
    /// requests and system messages so any text-bearing bubble can be expanded into
    /// the larger markdown view from the conversation card.
    var openAsReportMarkdown: String? {
        if toolImage != nil { return nil }
        switch kind {
        case .agentText, .userText, .system:
            if let compactSummaryReportMarkdown { return compactSummaryReportMarkdown }
            let source = localizedPresentationText ?? text ?? ""
            let reportText = notifyType == nil ? source : PickyAnsiEscapeSanitizer.stripped(source)
            let trimmed = reportText.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        case .subagentInvocation:
            return nil
        default:
            return nil
        }
    }
}

enum PickyAnsiEscapeSanitizer {
    static func stripped(_ value: String) -> String {
        var output = String.UnicodeScalarView()
        let scalars = Array(value.unicodeScalars)
        var index = 0

        while index < scalars.count {
            let scalar = scalars[index]
            guard scalar.value == 0x1B else {
                output.append(scalar)
                index += 1
                continue
            }

            guard index + 1 < scalars.count else { break }
            let next = scalars[index + 1]
            if next == "[" {
                index += 2
                while index < scalars.count {
                    let value = scalars[index].value
                    index += 1
                    if value >= 0x40 && value <= 0x7E { break }
                }
                continue
            }
            if next == "]" {
                index += 2
                while index < scalars.count {
                    if scalars[index].value == 0x07 {
                        index += 1
                        break
                    }
                    if scalars[index].value == 0x1B,
                       index + 1 < scalars.count,
                       scalars[index + 1] == "\\" {
                        index += 2
                        break
                    }
                    index += 1
                }
                continue
            }
            if next.value >= 0x40 && next.value <= 0x5F {
                index += 2
                continue
            }

            output.append(scalar)
            index += 1
        }

        return String(output)
    }
}
