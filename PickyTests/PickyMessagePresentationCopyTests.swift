//
//  PickyMessagePresentationCopyTests.swift
//  PickyTests
//
//  agentd journals its own sentences in English for the CLI and tags them with
//  a semantic code. These cases pin the contract the HUD depends on: a known
//  code renders from Picky's catalog in the selected language, and anything
//  else keeps the daemon's text verbatim.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMessagePresentationCopyTests {
    @Test func systemBubbleRendersPickyAuthoredLinesInTheSelectedLanguage() {
        let cancelled = systemMessage(
            text: "Cancelled by user",
            presentation: PickyMessagePresentation(code: .sessionCancelledByUser)
        )
        let pinned = systemMessage(
            text: "Pinned from idle Pi session",
            presentation: PickyMessagePresentation(code: .sessionPinnedFromIdlePi)
        )

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyAgentBubbleView(message: cancelled).displayedMarkdown == "사용자가 작업을 중단했어요")
            #expect(PickyAgentBubbleView(message: pinned).displayedMarkdown == "대기 중인 Pi 세션에서 가져왔어요")
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(PickyAgentBubbleView(message: cancelled).displayedMarkdown == "Cancelled by user")
            #expect(PickyAgentBubbleView(message: pinned).displayedMarkdown == "Pinned from idle Pi session")
        }
    }

    // After the user continues a Pickle whose folder was deleted, the notice names the folder as
    // code so a path with underscores is not read as markdown emphasis.
    @Test func workingFolderNoticesNameTheFolderAsCode() throws {
        let json = """
        {"id":"m-folder","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Working folder changed to /tmp/my_repo.","presentation":{"code":"workingDirectoryMoved","params":{"detail":"/tmp/my_repo"}}}
        """
        let moved = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
        let recreated = systemMessage(
            text: "Picky created an empty working folder at /tmp/b2b_frontend. Files from before are not in it.",
            presentation: PickyMessagePresentation(code: .workingDirectoryRecreated, params: .init(detail: "/tmp/b2b_frontend"))
        )

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyAgentBubbleView(message: moved).displayedMarkdown == L10n.t("hud.message.workingFolderMoved", "`/tmp/my_repo`"))
            #expect(PickyAgentBubbleView(message: recreated).displayedMarkdown == L10n.t("hud.message.workingFolderRecreated", "`/tmp/b2b_frontend`"))
        }
    }

    // The Host's note after a PR action from the popover used to reach a Korean HUD as its English
    // line. Each action now carries a code and the values its sentence needs.
    @Test func pullRequestNotesRenderInTheSelectedLanguage() throws {
        let cases: [(json: String, korean: String, english: String)] = [
            (
                #"{"code":"githubPullRequestMerged","params":{"number":6296,"method":"squash","remoteBranchDeleted":true}}"#,
                "PR #6296 스쿼시 병합을 마쳤어요. 원격 브랜치는 삭제했고, 이 폴더의 로컬 브랜치는 그대로 뒀어요.",
                "Squash-merged PR #6296. Deleted the remote branch and left the local branch in this folder as is."
            ),
            (
                #"{"code":"githubPullRequestMerged","params":{"number":12,"method":"rebase"}}"#,
                "PR #12 리베이스 병합을 마쳤어요.",
                "Rebase-merged PR #12."
            ),
            (
                #"{"code":"githubPullRequestMerged","params":{"number":12,"method":"merge"}}"#,
                "PR #12 병합을 마쳤어요.",
                "Merged PR #12."
            ),
            (
                #"{"code":"githubPullRequestAutoMergeEnabled","params":{"number":6296,"method":"squash"}}"#,
                "PR #6296 자동 병합을 켰어요 (스쿼시 병합).",
                "Turned on auto-merge for PR #6296 (Squash and merge)."
            ),
            (
                #"{"code":"githubPullRequestAutoMergeDisabled","params":{"number":6296}}"#,
                "PR #6296 자동 병합을 껐어요.",
                "Turned off auto-merge for PR #6296."
            ),
            (
                #"{"code":"githubPullRequestBranchUpdated","params":{"number":6296,"rebase":false}}"#,
                "PR #6296 브랜치를 기준 브랜치로 최신화했어요. 로컬 브랜치는 뒤처져 있어요. 커밋하기 전에 pull 하세요.",
                "Updated the branch of PR #6296 from its base branch. The local branch is now behind it. Pull before you commit."
            ),
            (
                #"{"code":"githubPullRequestBranchUpdated","params":{"number":6296,"rebase":true}}"#,
                "PR #6296 브랜치를 기준 브랜치 위로 리베이스해 최신화했어요. 로컬 브랜치는 뒤처져 있어요. 커밋하기 전에 pull 하세요.",
                "Updated the branch of PR #6296 by rebasing it onto its base branch. The local branch is now behind it. Pull before you commit."
            ),
            (
                #"{"code":"githubPullRequestReviewRequested","params":{"number":6296,"login":"alice"}}"#,
                "@alice에게 PR #6296 리뷰를 다시 요청했어요.",
                "Asked @alice to review PR #6296 again."
            ),
        ]

        for item in cases {
            let json = """
            {"id":"m-pr","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"The user merged PR #6296 (squash).","presentation":\(item.json)}
            """
            let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
            LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
                #expect(PickyAgentBubbleView(message: message).displayedMarkdown == item.korean)
            }
            LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
                #expect(PickyAgentBubbleView(message: message).displayedMarkdown == item.english)
            }
        }
    }

    // A code without the values its sentence needs, or with a merge method this build does not
    // know, would render a sentence with a hole in it. The presentation is dropped and the
    // daemon's English line stands.
    @Test func pullRequestNoteWithoutItsValuesKeepsTheEnglishLine() throws {
        let english = "The user merged PR #6296 (squash)."
        let incomplete = [
            #"{"code":"githubPullRequestMerged"}"#,
            #"{"code":"githubPullRequestMerged","params":{"number":6296}}"#,
            #"{"code":"githubPullRequestMerged","params":{"number":6296,"method":"fast-forward"}}"#,
            #"{"code":"githubPullRequestAutoMergeEnabled","params":{"method":"squash"}}"#,
            #"{"code":"githubPullRequestAutoMergeDisabled","params":{}}"#,
            #"{"code":"githubPullRequestBranchUpdated","params":{"number":6296}}"#,
            #"{"code":"githubPullRequestReviewRequested","params":{"number":6296}}"#,
            #"{"code":"githubPullRequestReviewRequested","params":{"number":6296,"login":""}}"#,
        ]

        for presentation in incomplete {
            let json = """
            {"id":"m-pr","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"\(english)","presentation":\(presentation)}
            """
            let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
            #expect(message.presentation?.code == nil, "\(presentation)")
            LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
                #expect(PickyAgentBubbleView(message: message).displayedMarkdown == english, "\(presentation)")
            }
        }
    }

    // Pi refused the prompt before delivery and its text asks for `/login`, which Picky does not
    // offer. The bubble says it in Picky's words, offers Connect account, and Retry resends the
    // original request because nothing reached the model.
    @Test func refusedSignInOffersConnectAccountAndRetry() throws {
        let json = """
        {"id":"m-auth","kind":"agent_error","createdAt":"2026-05-05T00:00:00.000Z","errorMessage":"No API key found for anthropic.","presentation":{"code":"providerAuthRequired"}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.presentation?.code == .providerAuthRequired)
        #expect(PickyErrorBubbleView.resendsOriginalRequest(message))
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let bubble = PickyErrorBubbleView(message: message, onRetry: {}, onConnectAccount: {})
            #expect(bubble.displayedErrorMessage == "AI 계정 연결이 필요해 요청을 보내지 못했어요. 계정을 연결한 뒤 다시 시도해 주세요.")
            #expect(bubble.recoveryChipLabels == ["계정 연결", "다시 시도"])
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(PickyErrorBubbleView(message: message, onRetry: {}).recoveryChipLabels == ["Retry"])
        }
    }

    // Pi's text for the Google AI Ultra plan ends in hints for its terminal (`/login`, a Gemini API key). The bubble
    // says what to do in Picky instead, keeps the reset time Google sent, and does not offer to resend: the request
    // reached Google.
    @Test func googleAiUltraFailureShowsPickysSentenceWithTheResetTime() throws {
        let json = #"""
        {"id":"m-ultra","kind":"agent_error","createdAt":"2026-12-10T00:00:00.000Z","errorMessage":"429 Exhausted. Monthly Google AI Ultra allowance reached (resets in 12d 4h). Use a Gemini API key until then.","presentation":{"code":"googleAiUltraAllowanceReached","params":{"detail":"429 Exhausted. Monthly Google AI Ultra allowance reached (resets in 12d 4h). Use a Gemini API key until then."}}}
        """#
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
        let notEligible = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickySessionMessage.self,
            from: Data(#"{"id":"m-pro","kind":"agent_error","createdAt":"2026-12-10T00:00:00.000Z","errorMessage":"403","presentation":{"code":"googleAiUltraNotEligible","params":{"detail":"403 Your Google account does not have an eligible Google AI Ultra plan."}}}"#.utf8)
        )

        #expect(!PickyErrorBubbleView.resendsOriginalRequest(message))
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let text = PickyErrorBubbleView(message: message, onRetry: {}).displayedErrorMessage ?? ""
            #expect(text.hasPrefix(L10n.t("hud.message.googleAiUltra.allowanceReached")))
            #expect(text.contains("12일 4시간"))
            #expect(!text.contains("/login"))
            #expect((PickyErrorBubbleView(message: notEligible, onRetry: {}).displayedErrorMessage ?? "").contains("Google AI Pro 요금제는 지원하지 않아요"))
        }
    }

    // A restart stopped the Pickle mid-work. The row says so in Picky's words and quotes what was
    // waiting in the queue, exactly as the user wrote it; without queued input it is one sentence.
    @Test func restartNoticeQuotesTheMessagesThatWereNotSent() throws {
        let json = """
        {"id":"m-restart","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Picky restarted while this Pickle was working, so the work stopped. Send a message to continue.\\n\\nNot sent:\\n\\nfix the *tests*\\n\\nthen push","presentation":{"code":"sessionInterruptedByRestart","params":{"detail":"fix the *tests*\\n\\nthen push"}}}
        """
        let notice = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
        let bare = systemMessage(
            text: "Picky restarted while this Pickle was working, so the work stopped. Send a message to continue.",
            presentation: PickyMessagePresentation(code: .sessionInterruptedByRestart)
        )

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyAgentBubbleView(message: notice).displayedMarkdown == """
            \(L10n.t("hud.message.interruptedByRestart"))

            \(L10n.t("hud.message.interruptedByRestart.unsent"))

            > fix the *tests*
            >
            > then push
            """)
            #expect(PickyAgentBubbleView(message: bare).displayedMarkdown == L10n.t("hud.message.interruptedByRestart"))
        }
    }

    // A main reply Picky authored for the same refusal is shown and spoken in Picky's words,
    // while the reply text keeps the daemon's fallback for older readers.
    @Test func mainQuickReplyForRefusedSignInDisplaysPickysSentence() throws {
        let json = #"""
        {"contextId":"context-auth","text":"Authentication failed for \"anthropic\".","presentation":{"code":"providerAuthRequired"}}
        """#
        let reply = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyQuickReplyEvent.self, from: Data(json.utf8))
        let unknownCode = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyQuickReplyEvent.self,
            from: Data(#"{"contextId":"c","text":"Agent reply","presentation":{"code":"fromTheFuture"}}"#.utf8)
        )

        #expect(reply.text == "Authentication failed for \"anthropic\".")
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(reply.displayText == "Couldn\u{2019}t send your request because an AI account needs to be connected. Connect one under Connected accounts in Settings, then ask again.")
        }
        #expect(unknownCode.displayText == "Agent reply")
    }

    // Pi's own output, extension text, and journals written before the daemon sent codes all
    // arrive without a presentation, and must render exactly as the daemon stored them.
    @Test func messageWithoutAPresentationKeepsTheDaemonText() {
        let message = systemMessage(text: "Session restored from disk", presentation: nil)

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyAgentBubbleView(message: message).displayedMarkdown == "Session restored from disk")
        }
    }

    // A newer daemon can introduce a code this build does not know; the English fallback it
    // journals alongside the code is what keeps that message readable.
    // A malformed presentation must cost only the localized copy, never the message itself:
    // one undecodable message would make the whole session snapshot undecodable.
    @Test func malformedPresentationKeepsTheMessageAndItsDaemonText() throws {
        let json = """
        {"id":"m-bad","kind":"agent_error","createdAt":"2026-05-05T00:00:00.000Z","errorMessage":"Bash failed: exit 1","presentation":{"code":42,"params":{"detail":7}}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.errorMessage == "Bash failed: exit 1")
        #expect(message.presentation?.code == nil)
        #expect(message.localizedPresentationText == nil)
    }

    // A known code whose detail the daemon could not express in a way this build reads is still
    // unusable: the catalog sentence quotes that detail, so keeping the code alone would replace
    // "Bash failed: exit 1" with a sentence that has a blank where the cause belongs.
    @Test func knownCodeWithUnreadableParamsFallsBackToTheDaemonText() throws {
        let json = """
        {"id":"m-bash","kind":"agent_error","createdAt":"2026-05-05T00:00:00.000Z","errorMessage":"Bash failed: exit 1","presentation":{"code":"userBashFailed","params":{"detail":7}}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.errorMessage == "Bash failed: exit 1")
        #expect(message.presentation?.code == nil)
        #expect(message.localizedPresentationText == nil)
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyErrorBubbleView(message: message).displayedErrorMessage == "Bash failed: exit 1")
        }
    }

    // Same rule for the compaction failure, whose body is the summarizer's own words.
    @Test func compactionFailureWithoutParamsFallsBackToTheDaemonText() throws {
        let json = """
        {"id":"m-compact","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Auto-compaction failed\\n\\nSummarization failed.","presentation":{"code":"sessionCompactionFailed"}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.presentation?.code == nil)
        #expect(message.localizedPresentationText == nil)
    }

    // A presentation that is not an object at all must not throw out of the message decoder:
    // one undecodable message would take the whole session snapshot with it.
    @Test func nonObjectPresentationStillDecodesTheMessage() throws {
        let scalars = ["\"oops\"", "42"]

        for scalar in scalars {
            let json = """
            {"id":"m-scalar","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Session restored from disk","presentation":\(scalar)}
            """
            let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

            #expect(message.text == "Session restored from disk")
            #expect(message.presentation?.code == nil)
            #expect(message.localizedPresentationText == nil)
        }
    }

    // Most codes carry no `params` at all. Dropping those presentations would silently push
    // every Picky-authored line back to the daemon's English text.
    @Test func codeWithoutParamsStillRendersFromTheCatalog() throws {
        let json = """
        {"id":"m-cancelled","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Cancelled by user","presentation":{"code":"sessionCancelledByUser"}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.presentation?.code == .sessionCancelledByUser)
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyAgentBubbleView(message: message).displayedMarkdown == "사용자가 작업을 중단했어요")
        }
    }

    // The detail a code needs may still arrive alongside context numbers; keeping both is what
    // lets the bubble quote the summarizer and report the usage it gave up at.
    @Test func codeWithParamsKeepsTheDaemonDetail() throws {
        let json = """
        {"id":"m-compact-failed","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Auto-compaction failed\\n\\nSummarization failed.","presentation":{"code":"sessionCompactionFailed","params":{"detail":"Summarization failed.","contextTokens":190000,"contextWindowTokens":200000}}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.presentation?.code == .sessionCompactionFailed)
        #expect(message.presentation?.params?.detail == "Summarization failed.")
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(message.compactFailureDetailText?.contains("190,000/200,000") == true)
        }
    }

    @Test func unknownPresentationCodeFallsBackToTheDaemonText() throws {
        let json = """
        {"id":"m-future","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"Something new happened","presentation":{"code":"somethingPickyDoesNotKnowYet"}}
        """
        let message = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))

        #expect(message.presentation?.code == nil)
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyAgentBubbleView(message: message).displayedMarkdown == "Something new happened")
        }
    }

    // The shell's own message is external text: it is quoted verbatim inside Picky's sentence.
    @Test func errorBubbleLocalizesPickysWordingAroundTheVerbatimShellDetail() {
        let bashFailure = PickySessionMessage(
            id: "m-bash",
            kind: .agentError,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            originatedBy: nil,
            text: nil,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            errorContext: nil,
            errorMessage: "Bash failed: command not found: nope",
            presentation: PickyMessagePresentation(
                code: .userBashFailed,
                params: PickyMessagePresentationParams(detail: "command not found: nope")
            )
        )

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyErrorBubbleView(message: bashFailure).displayedErrorMessage == "Bash 실행에 실패했어요: command not found: nope")
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(PickyErrorBubbleView(message: bashFailure).displayedErrorMessage == "Bash failed: command not found: nope")
        }
    }

    // A runtime failure summary is the agent's wording and must not be translated away, while
    // the daemon's no-detail fallback is Picky's own sentence.
    @Test func errorBubbleKeepsRuntimeSummariesVerbatim() {
        let runtimeFailure = errorMessage("Agent is already processing a prompt.", presentation: nil)
        let pickyFallback = errorMessage("Agent failed", presentation: PickyMessagePresentation(code: .agentFailedWithoutDetail))

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyErrorBubbleView(message: runtimeFailure).displayedErrorMessage == "Agent is already processing a prompt.")
            #expect(PickyErrorBubbleView(message: pickyFallback).displayedErrorMessage == "작업이 실패했어요")
        }
    }

    @Test func compactionCodesClassifyTheBubbleWithoutMatchingEnglishText() {
        let compacted = systemMessage(text: "Session compacted", presentation: PickyMessagePresentation(code: .sessionCompacted))
        let overflow = systemMessage(text: "Session compacted after context overflow", presentation: PickyMessagePresentation(code: .sessionCompactedAfterOverflow))
        let failed = systemMessage(
            text: "Auto-compaction failed\n\nSummarization failed.\n\nContext was not reduced.",
            presentation: PickyMessagePresentation(code: .sessionCompactionFailed, params: PickyMessagePresentationParams(detail: "Summarization failed."))
        )

        #expect(compacted.isCompactCompletionMessage)
        #expect(overflow.isCompactCompletionMessage)
        #expect(failed.isCompactFailureMessage)
        #expect(!failed.isCompactCompletionMessage)
        #expect(PickyConversationBubbleKind(message: compacted) == .compactCompletion)
        #expect(PickyConversationBubbleKind(message: failed) == .compactFailure)
    }

    @Test func compactionFailureDetailLocalizesTheOutcomeAroundTheSummarizerMessage() {
        let failure = systemMessage(
            text: "Auto-compaction failed\n\nSummarization request timed out.\n\nContext was not reduced. Current usage remains 190,000/200,000 tokens.",
            presentation: PickyMessagePresentation(
                code: .sessionCompactionFailed,
                params: PickyMessagePresentationParams(detail: "Summarization request timed out.", contextTokens: 190_000, contextWindowTokens: 200_000)
            )
        )

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let detail = failure.compactFailureDetailText
            #expect(detail?.hasPrefix("Summarization request timed out.") == true)
            #expect(detail?.contains("대화 내용은 줄어들지 않았어요.") == true)
            #expect(detail?.contains("190,000/200,000") == true)
            #expect(detail?.contains("Context was not reduced") == false)
        }
    }

    // Journals from before typed parameters existed carry only the English paragraph, so the
    // bubble still has to strip the title line it draws itself.
    @Test func legacyCompactionFailureTextStillSplitsTitleFromDetail() {
        let legacy = systemMessage(text: "Auto-compaction failed\n\nSummarization failed.", presentation: nil)

        #expect(legacy.isCompactFailureMessage)
        #expect(legacy.compactFailureDetailText == "Summarization failed.")
    }

    private func systemMessage(text: String, presentation: PickyMessagePresentation?) -> PickySessionMessage {
        PickySessionMessage(
            id: "m-system",
            kind: .system,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            originatedBy: nil,
            text: text,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            errorContext: nil,
            errorMessage: nil,
            presentation: presentation
        )
    }

    private func errorMessage(_ errorMessage: String, presentation: PickyMessagePresentation?) -> PickySessionMessage {
        PickySessionMessage(
            id: "m-error",
            kind: .agentError,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            originatedBy: nil,
            text: nil,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            errorContext: nil,
            errorMessage: errorMessage,
            presentation: presentation
        )
    }
}
