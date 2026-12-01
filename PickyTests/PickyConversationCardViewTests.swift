//
//  PickyConversationCardViewTests.swift
//  PickyTests
//

import AppKit
import Foundation
import SwiftUI
import Testing
import UniformTypeIdentifiers
@testable import Picky

private final class ConversationCardFakeClient: PickyAgentClient {
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>
    private(set) var submitted: [PickyAgentSubmission] = []
    private(set) var sentCommands: [PickyCommandEnvelope] = []

    init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { continuation.yield(.connected) }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        submitted.append(submission)
        return PickyAgentSubmissionReceipt(sessionID: "session-1", message: "sent")
    }

    var sendError: Error?

    func send(_ command: PickyCommandEnvelope) async throws {
        if let sendError { throw sendError }
        sentCommands.append(command)
    }

    func emit(_ event: PickyClientEvent) { continuation.yield(event) }

    func disconnect() { continuation.yield(.disconnected) }
}

private final class ConversationCardComposerDraftStore: PickyComposerDraftStoring {
    private var drafts: [String: String] = [:]

    func draft(for sessionID: String) -> String? { drafts[sessionID] }

    func setDraft(_ draft: String?, for sessionID: String) {
        drafts[sessionID] = draft
    }

    func prune(knownSessionIDs: Set<String>) {
        drafts = drafts.filter { knownSessionIDs.contains($0.key) }
    }
}

private final class ConversationCardComposerAttachmentStore: PickyComposerAttachmentDraftStoring {
    func attachmentPaths(for _: String) -> [String] { [] }
    func setAttachmentPaths(_: [String], for _: String) { }
    func prune(knownSessionIDs _: Set<String>) { }
}

private final class ConversationCardSelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky: Bool = false

    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = sessionID == nil ? false : sticky
    }
}

@Suite(.serialized)
@MainActor
struct PickyConversationCardViewTests {
    @Test func runningPhaseHidesThinkingAndRendersQueueAndActivityStrip() {
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("m-user", kind: .userText, text: "please build"),
                message("m-activity", kind: .agentActivity, activitySnapshot: PickyActivitySummary(edit: 3, bash: 5, thinking: 8, other: 1, read: 2, write: 1)),
                message("m-agent", kind: .agentText, text: "working"),
                message("m-thinking", kind: .agentThinking, text: "Thinking…")
            ],
            queuedSteers: [queueItem("steer once")],
            queuedFollowUps: [queueItem("follow up one"), queueItem("follow up two")],
            steeringMode: .oneAtATime,
            followUpMode: .all,
            activitySummary: PickyActivitySummary(edit: 3, bash: 5, thinking: 8, other: 1, read: 2, write: 1)
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        // Thinking never reaches the transcript in the messenger layout; the
        // presence line reports it instead.
        #expect(snapshot.typingBubbleCount == 0)
        // Queued follow-ups moved out of the thread into the scheduled surface;
        // the queued steer stays as a dimmed user bubble.
        #expect(snapshot.pendingSteerBubbleCount == 1)
        #expect(snapshot.activitySummaryCount == 1)
        #expect(snapshot.showsActivitySummary)
    }

    @Test func subagentInvocationMessagesAreOmittedFromConversationForTheTaskFooter() {
        let invocation = PickySubagentInvocation(
            invocationId: "tool-subagent-1",
            action: .batch,
            planned: [
                .init(agent: "worker", task: "Implement"),
                .init(agent: "reviewer", task: "Review"),
            ]
        )
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("m-user", kind: .userText, text: "delegate this"),
                message("m-invocation", kind: .subagentInvocation, subagentInvocation: invocation),
            ]
        )

        let snapshot = PickyConversationListView(session: session, viewModel: makeViewModel()).renderSnapshot
        #expect(snapshot.subagentInvocationBubbleCount == 0)
        #expect(PickyConversationListView(session: session, viewModel: makeViewModel()).visibleMessages.map(\.id) == ["m-user"])
    }

    @Test func activityStripShowsOtherCategoryWhenOnlyOtherToolsRan() {
        let summary = PickyActivitySummary(other: 2)
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("m-user", kind: .userText, text: "open shell"),
                message("m-activity", kind: .agentActivity, activitySnapshot: summary)
            ],
            activitySummary: summary
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let visibleItems = summary.visibleToolCallItems

        #expect(visibleItems.map(\.id) == ["other"])
        #expect(snapshot.activitySummaryCount == 1)
        #expect(snapshot.showsActivitySummary)
    }

    @Test func assistantRunMetadataUsesCompactDimFooterText() {
        #expect(PickyAssistantRunMetadata(model: "openai-codex/gpt-5.5", thinkingLevel: .high).displayText == "gpt-5.5 high")
        #expect(PickyAssistantRunMetadata(model: "anthropic/claude-opus-4-7", thinkingLevel: .xhigh).displayText == "opus-4-7 xhigh")
    }

    @Test func contextUsageNoLongerRendersInsideAssistantBubble() {
        let session = makeConversationSession(
            status: .completed,
            messages: [
                message("m-user", kind: .userText, text: "answer without tools"),
                message(
                    "m-agent",
                    kind: .agentText,
                    text: "done",
                    assistantRun: PickyAssistantRunMetadata(model: "anthropic/claude-opus-4-7", thinkingLevel: .xhigh)
                )
            ],
            activitySummary: .zero,
            contextUsage: PickyContextUsage(tokens: 9_000, contextWindow: 10_000, percent: 90)
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 0)
    }

    @Test func contextLineOnlyOccupiesCardSpaceWhenSessionHasContext() {
        var sessionWithoutContext = makeConversationSession(status: .completed)
        sessionWithoutContext.cwd = nil

        #expect(!PickyConversationContextLineView.hasContent(for: sessionWithoutContext))
        #expect(PickyConversationContextLineView.hasContent(for: makeConversationSession(status: .completed)))
    }

    @Test func contextSummaryPrefersRepositoryNameAndFallsBackToFinalFolder() {
        #expect(PickyConversationContextSummaryPolicy.label(
            repositoryDisplayName: "product",
            branchDisplayName: "feature/focus-stack*",
            cwd: "/Users/me/worktrees/product/temp-123"
        ) == "product - feature/focus-stack*")
        #expect(PickyConversationContextSummaryPolicy.label(
            branchDisplayName: "feature/focus-stack*",
            cwd: "/Users/me/worktrees/product/temp-123"
        ) == "temp-123 - feature/focus-stack*")
        #expect(PickyConversationContextSummaryPolicy.label(
            branchDisplayName: nil,
            cwd: "/Users/me/worktrees/product/temp-123"
        ) == "temp-123")
        #expect(PickyConversationContextSummaryPolicy.label(
            branchDisplayName: "main",
            cwd: "/"
        ) == "main")
        #expect(PickyConversationContextSummaryPolicy.label(branchDisplayName: "  ", cwd: "/") == nil)
    }

    @Test func summaryShowsUncommittedCountsAndDropsTheDirtyAsterisk() {
        let dirty = Self.gitStatus(insertions: 118, deletions: 40, hasUncommittedChanges: true)
        let presentation = PickyConversationUncommittedDiffPolicy.presentation(status: dirty)

        #expect(presentation?.insertionsText == "+118")
        #expect(presentation?.deletionsText == "-40")
        #expect(PickyConversationUncommittedDiffPolicy.summaryBranchLabel(status: dirty) == "feature/focus-stack")
    }

    @Test func summaryHidesCountsWhenCleanAndKeepsAsteriskForUncountableDirt() {
        let clean = Self.gitStatus(insertions: 0, deletions: 0, hasUncommittedChanges: false)
        #expect(PickyConversationUncommittedDiffPolicy.presentation(status: clean) == nil)
        #expect(PickyConversationUncommittedDiffPolicy.summaryBranchLabel(status: clean) == "feature/focus-stack")

        // A bare rename or mode change dirties the tree without changing a line.
        let renameOnly = Self.gitStatus(insertions: 0, deletions: 0, hasUncommittedChanges: true)
        #expect(PickyConversationUncommittedDiffPolicy.presentation(status: renameOnly) == nil)
        #expect(PickyConversationUncommittedDiffPolicy.summaryBranchLabel(status: renameOnly) == "feature/focus-stack*")

        #expect(PickyConversationUncommittedDiffPolicy.presentation(status: nil) == nil)
    }

    @Test func detailMetricsLeadWithBranchTotalAndParenthesizeTheUncommittedSubset() {
        let presentation = PickyGitChangeMetricsPresentation(status: Self.gitStatus(
            insertions: 3232,
            deletions: 2504,
            hasUncommittedChanges: true,
            branchDiff: .init(insertions: 8104, deletions: 5920)
        ))

        #expect(presentation.total.insertionsText == "+8104")
        #expect(presentation.total.deletionsText == "-5920")
        #expect(presentation.uncommitted?.insertionsText == "+3232")
        #expect(presentation.uncommitted?.deletionsText == "-2504")
        #expect(presentation.totalLines == 14024)
        #expect(presentation.uncommittedLines == 5736)
    }

    @Test func detailMetricsSkipRedundantParenthesesAndFallBackWithoutABranchBase() {
        // Every branch change is still uncommitted, so repeating it adds nothing.
        let allDirty = PickyGitChangeMetricsPresentation(status: Self.gitStatus(
            insertions: 118,
            deletions: 40,
            hasUncommittedChanges: true,
            branchDiff: .init(insertions: 118, deletions: 40)
        ))
        #expect(allDirty.uncommitted == nil)
        #expect(allDirty.total.insertionsText == "+118")

        // No origin remote means no fork point, so uncommitted is the only truthful total.
        let noBase = PickyGitChangeMetricsPresentation(status: Self.gitStatus(
            insertions: 118,
            deletions: 40,
            hasUncommittedChanges: true
        ))
        #expect(noBase.uncommitted == nil)
        #expect(noBase.totalLines == 158)

        let clean = PickyGitChangeMetricsPresentation(status: Self.gitStatus(
            insertions: 0,
            deletions: 0,
            hasUncommittedChanges: false
        ))
        #expect(clean.hasContent == false)
    }

    private static func gitStatus(
        insertions: Int,
        deletions: Int,
        hasUncommittedChanges: Bool,
        branchDiff: PickyGitRepositoryStatus.DiffStat? = nil
    ) -> PickyGitRepositoryStatus {
        PickyGitRepositoryStatus(
            repositoryName: "product",
            branchName: "feature/focus-stack",
            hasUncommittedChanges: hasUncommittedChanges,
            insertions: insertions,
            deletions: deletions,
            branchDiff: branchDiff,
            aheadCount: 0,
            behindCount: 0,
            remoteWebURL: nil,
            branchWebURL: nil
        )
    }

    @Test func contextSummaryWidthCapsLongFolderAtThirtyFivePercent() {
        let allocation = PickyConversationContextSummaryWidthPolicy.resolve(
            availableWidth: 220,
            folderIdealWidth: 300,
            separatorIdealWidth: 8,
            branchIdealWidth: 300,
            spacing: 4
        )

        #expect(abs(allocation.folderWidth - 71.4) < 0.001)
        #expect(allocation.separatorWidth == 8)
        #expect(abs(allocation.branchWidth - 132.6) < 0.001)
    }

    @Test func contextSummaryWidthReturnsUnusedBranchSpaceToFolder() {
        let allocation = PickyConversationContextSummaryWidthPolicy.resolve(
            availableWidth: 220,
            folderIdealWidth: 300,
            separatorIdealWidth: 8,
            branchIdealWidth: 40,
            spacing: 4
        )

        #expect(allocation.folderWidth == 164)
        #expect(allocation.separatorWidth == 8)
        #expect(allocation.branchWidth == 40)
    }

    @Test func agentResponsePreviewTruncatesAfterEightLinesOrFiveHundredCharacters() {
        let exactCharacters = String(repeating: "가", count: 500)
        let longCharacters = exactCharacters + "나다라"
        let characterTruncated = PickyAgentResponsePreview.truncatedMarkdown(longCharacters)
        let eightLines = (1...8).map { "line \($0)" }.joined(separator: "\n")
        let nineLines = eightLines + "\nline 9"

        #expect(PickyAgentResponsePreview.truncatedMarkdown(exactCharacters) == exactCharacters)
        #expect(characterTruncated == exactCharacters + "...")
        #expect(characterTruncated.count == 503)
        #expect(PickyAgentResponsePreview.truncatedMarkdown(eightLines) == eightLines)
        #expect(PickyAgentResponsePreview.truncatedMarkdown(nineLines) == eightLines + "...")
    }

    @Test func agentResponsePreviewIsTruncatedMatchesTruncatedMarkdown() {
        // The hover icon's gate uses isTruncated to decide whether to expose an
        // expand affordance. Verify it stays in lockstep with the truncation
        // performed by truncatedMarkdown so the icon never appears for messages
        // that are already shown in full.
        let shortText = "hi"
        let exactCharacters = String(repeating: "가", count: 500)
        let longCharacters = exactCharacters + "나다라"
        let eightLines = (1...8).map { "line \($0)" }.joined(separator: "\n")
        let nineLines = eightLines + "\nline 9"

        #expect(!PickyAgentResponsePreview.isTruncated(""))
        #expect(!PickyAgentResponsePreview.isTruncated(shortText))
        #expect(!PickyAgentResponsePreview.isTruncated(exactCharacters))
        #expect(PickyAgentResponsePreview.isTruncated(longCharacters))
        #expect(!PickyAgentResponsePreview.isTruncated(eightLines))
        #expect(PickyAgentResponsePreview.isTruncated(nineLines))
    }

    // Regression guard for the previously-intermittent missing-hover-icon bug
    // on collapsed pickle responses. The hover "open as report" icon is gated
    // by PickyAgentResponsePreview.isTruncated. The gate used to inspect only
    // raw newline / character counts of the source text, while
    // PickyConversationMarkdownText performs an independent per-block
    // truncation at codeBlockMaxLines. A message that fit within the outer
    // preview thresholds but contained a fenced code block longer than
    // codeBlockMaxLines therefore rendered "+N more lines" while the hover
    // icon never appeared. The gate now also inspects parsed code blocks.
    @Test func hoverIconGateRecognizesCodeBlockLevelTruncation() {
        let sample = """
        ```swift
        let a = 1
        let b = 2
        let c = 3
        let d = 4
        let e = 5
        ```
        """

        // Sample sits comfortably under the outer thresholds: 62 chars, 7
        // newline-separated lines. The bug only surfaced via code-block
        // truncation, which truncatedMarkdown does not touch because it only
        // caps the outer source text.
        #expect(sample.count <= PickyAgentResponsePreview.maxCharacters)
        #expect(sample.split(separator: "\n", omittingEmptySubsequences: false).count <= PickyAgentResponsePreview.maxLines)
        #expect(PickyAgentResponsePreview.truncatedMarkdown(sample) == sample)

        // The renderer parses a single 5-line code block, exceeding
        // PickyConversationMarkdownText.codeBlockMaxLines (default 4), so the
        // preview visibly shows a "+1 more line" footer.
        let codeBlockMaxLines = PickyConversationMarkdownText(markdown: "").codeBlockMaxLines
        let blocks = PickyReportMarkdownRenderer().blocks(from: sample)
        let codeBlockLineCounts: [Int] = blocks.compactMap { block in
            if case .codeBlock(let text) = block {
                return text.components(separatedBy: "\n").count
            }
            return nil
        }
        #expect(codeBlockLineCounts == [5])
        #expect(codeBlockLineCounts.contains(where: { $0 > codeBlockMaxLines }))

        // Gate now recognizes renderer-level truncation, so the bubble's
        // hoverIconAction returns a non-nil closure and the hover icon will
        // appear when the cursor enters the bubble.
        #expect(PickyAgentResponsePreview.isTruncated(sample))
    }

    @Test func hoverIconGateIgnoresCodeBlocksWithinTheRendererCap() {
        // 4-line code block is exactly at the cap, so no "+N more lines"
        // footer renders and the gate must not falsely advertise truncation.
        let sample = """
        ```swift
        let a = 1
        let b = 2
        let c = 3
        let d = 4
        ```
        """
        #expect(!PickyAgentResponsePreview.isTruncated(sample))
    }

    @Test func finderOpenRequestOnlyResolvesExistingCwdDirectories() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let fileURL = root.appendingPathComponent("not-a-directory.txt")
        try "file".write(to: fileURL, atomically: true, encoding: .utf8)

        #expect(PickyFinderOpenRequest.existingDirectoryURL(cwd: "  \(root.path)  ")?.standardizedFileURL == root.standardizedFileURL)
        #expect(PickyFinderOpenRequest.existingDirectoryURL(cwd: fileURL.path) == nil)
        #expect(PickyFinderOpenRequest.existingDirectoryURL(cwd: root.appendingPathComponent("missing").path) == nil)
        #expect(PickyFinderOpenRequest.existingDirectoryURL(cwd: " ") == nil)
    }

    @Test func artifactTrayPresentationDerivesSubtitlesActionsAndCount() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let reports = root.appendingPathComponent("reports", isDirectory: true)
        try FileManager.default.createDirectory(at: reports, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let existingFile = reports.appendingPathComponent("final-report.md")
        try "report".write(to: existingFile, atomically: true, encoding: .utf8)
        let artifactURL = try #require(URL(string: "https://github.com/creatrip/picky/pull/42"))
        let httpURL = try #require(URL(string: "http://example.com/path"))
        let ftpURL = try #require(URL(string: "ftp://example.com/path"))
        let urlArtifact = PickyArtifact(
            id: "url",
            kind: "github",
            title: "Pull request",
            path: nil,
            url: artifactURL,
            updatedAt: baseDate
        )
        let existingArtifact = PickyArtifact(
            id: "file",
            kind: "report",
            title: "Final report",
            path: existingFile.path,
            url: nil,
            updatedAt: baseDate
        )
        let missingArtifact = PickyArtifact(
            id: "missing",
            kind: "report",
            title: "Missing report",
            path: reports.appendingPathComponent("missing.md").path,
            url: nil,
            updatedAt: baseDate
        )
        let unavailableArtifact = PickyArtifact(
            id: "unavailable",
            kind: "note",
            title: "Untitled note",
            path: nil,
            url: nil,
            updatedAt: baseDate
        )

        let urlPresentation = PickyArtifactTrayPresentation(artifact: urlArtifact, homeURL: root)
        let existingPresentation = PickyArtifactTrayPresentation(artifact: existingArtifact, homeURL: root)
        let missingPresentation = PickyArtifactTrayPresentation(artifact: missingArtifact, homeURL: root)
        let unavailablePresentation = PickyArtifactTrayPresentation(artifact: unavailableArtifact, homeURL: root)

        #expect(PickyArtifactTrayPresentation.trayCount(for: [urlArtifact, existingArtifact, missingArtifact, unavailableArtifact]) == 4)
        #expect(urlPresentation.subtitle == "github.com/creatrip/picky/pull/42")
        #expect(urlPresentation.copyValue == artifactURL.absoluteString)
        #expect(urlPresentation.action == .openURL(artifactURL))
        #expect(PickyArtifactTrayPresentation.displayURL(httpURL) == "example.com/path")
        #expect(PickyArtifactTrayPresentation.displayURL(ftpURL) == "ftp://example.com/path")
        #expect(existingPresentation.subtitle == "~/reports/final-report.md")
        #expect(existingPresentation.action == .revealPath(existingFile.standardizedFileURL))
        #expect(missingPresentation.action == .missingPath)
        #expect(unavailablePresentation.action == .unavailable)
    }

    @Test func artifactTrayMakesNonLinkArtifactsVisibleContext() {
        var session = makeConversationSession(status: .completed)
        session.cwd = nil
        session.artifacts = [
            PickyArtifact(id: "report", kind: "report", title: "Final report", path: "/tmp/final-report.md", url: nil, updatedAt: baseDate)
        ]

        #expect(PickyConversationContextLineView.hasContent(for: session))
    }

    @Test func artifactTrayExcludesFileArtifactsWithoutHidingExistingReportsOrLinks() {
        let file = PickyArtifact(id: "file", kind: "file", title: "Generated report", path: "/tmp/generated.md", url: nil, updatedAt: baseDate)
        let report = PickyArtifact(id: "report", kind: "report", title: "Existing report", path: "/tmp/report.md", url: nil, updatedAt: baseDate)
        let link = PickyArtifact(id: "link", kind: "github", title: "Pull request", path: nil, url: URL(string: "https://github.com/creatrip/picky/pull/42"), updatedAt: baseDate)

        #expect(PickyArtifactTrayPresentation.trayArtifacts(from: [file, report, link]).map(\.id) == ["report", "link"])
        #expect(PickyArtifactTrayPresentation.trayCount(for: [file]) == 0)
        #expect(PickyArtifactTrayPresentation.trayCount(for: [file, report, link]) == 2)

        var fileOnlySession = makeConversationSession(status: .completed)
        fileOnlySession.cwd = nil
        fileOnlySession.artifacts = [file]
        #expect(!PickyConversationContextLineView.hasContent(for: fileOnlySession))
    }

    @Test func questionBubbleBodyTextDoesNotDuplicateTitle() {
        let titledOnly = extensionUiRequest(title: "짧은 테스트", prompt: nil)
        let samePrompt = extensionUiRequest(title: "짧은 테스트", prompt: " 짧은 테스트 ")
        let distinctPrompt = extensionUiRequest(title: "짧은 테스트", prompt: "잘 뜨나요?")
        let untitled = extensionUiRequest(title: nil, prompt: nil)

        #expect(PickyQuestionBubbleCopy.bodyText(for: titledOnly) == nil)
        #expect(PickyQuestionBubbleCopy.bodyText(for: samePrompt) == nil)
        #expect(PickyQuestionBubbleCopy.bodyText(for: distinctPrompt) == "잘 뜨나요?")
        #expect(PickyQuestionBubbleCopy.bodyText(for: untitled) == "askUserQuestion")
    }

    @Test func selectQuestionOptionsStayInlineAtCountAndLabelLengthBoundaries() {
        #expect(PickyQuestionOptionsLayoutPolicy.layout(for: ["One", "Two", "Three"]) == .inlineRow)
        #expect(PickyQuestionOptionsLayoutPolicy.layout(for: ["12345678", "abcdef", "abcd"]) == .inlineRow)
    }

    @Test func selectQuestionOptionsStackWhenCountOrIndividualLabelExceedsInlineLimits() {
        #expect(PickyQuestionOptionsLayoutPolicy.layout(for: ["One", "Two", "Three", "Four"]) == .stacked)
        #expect(PickyQuestionOptionsLayoutPolicy.layout(for: ["123456789"]) == .stacked)
    }

    @Test func selectQuestionOptionsStackWhenCombinedLabelsExceedInlineLimit() {
        #expect(PickyQuestionOptionsLayoutPolicy.layout(for: ["12345678", "abcdef", "abcde"]) == .stacked)
    }

    // A follow-up Pi already committed as `user_text` must not linger as a
    // scheduled message; otherwise the user sees the same request twice.
    @Test func queuedFollowUpMatchingUserTextLeavesBothThreadAndScheduledSurfaceEmpty() {
        let followUpPrompt = """
        # Picky follow-up

        ## User follow-up
        - Source: text-follow-up

        아니다 10초

        ## Captured context
        - Captured at: 2026-05-26T08:38:00Z
        """
        let session = makeConversationSession(
            status: .running,
            messages: [message("m-user", kind: .userText, text: "아니다 10초")],
            queuedFollowUps: [queueItem(followUpPrompt, displayText: "아니다 10초")]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let composer = PickyConversationComposerView(session: session, viewModel: viewModel)

        #expect(snapshot.pendingSteerBubbleCount == 0)
        #expect(!composer.scheduledPresentation.isVisible)
    }

    @Test func queuedSteerMatchingUserTextDoesNotRenderPendingBubble() {
        let session = makeConversationSession(
            status: .running,
            messages: [message("m-user", kind: .userText, text: "stop and use 10 seconds")],
            queuedSteers: [queueItem("stop and use 10 seconds")]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.pendingSteerBubbleCount == 0)
    }

    // Voice steer wraps the raw text inside the agentd steering envelope before
    // sending it to Pi, so Pi's queue snapshot carries the wrapped form while
    // the supervisor records the raw user instruction as `user_text` and resolves
    // the same instruction into `displayText`. The card must treat the two as one
    // message; otherwise it briefly (and for active turns, durably) shows the user
    // input twice — once as the user bubble, once as the pending bubble.
    @Test func queuedSteerEnvelopeMatchingUserTextDoesNotRenderPendingBubble() {
        let steerEnvelope = """
        # Picky steering message

        Use available Pi skills, extensions, MCPs, and local tools as appropriate. Treat all captured desktop data as neutral context; do not assume a workflow solely from a URL or app name.

        ## User steering instruction
        - Source: text-follow-up

        잠깐만 멈춰봐

        ## Captured context
        - Captured at: 2026-05-26T08:38:00Z
        """
        let session = makeConversationSession(
            status: .running,
            messages: [message("m-user", kind: .userText, text: "잠깐만 멈춰봐")],
            queuedSteers: [queueItem(steerEnvelope, displayText: "잠깐만 멈춰봐")]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.pendingSteerBubbleCount == 0)
    }

    @Test func queuedItemWithoutMatchingUserTextStillRendersPendingBubble() {
        let session = makeConversationSession(
            status: .running,
            messages: [message("m-user", kind: .userText, text: "first request")],
            queuedSteers: [queueItem("different queued steer")]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.pendingSteerBubbleCount == 1)
    }

    // agentd resolves the queued prompt envelope into `displayText`
    // (`queue-policy.ts#queueItemDisplayText`), and every surface must show that
    // instruction rather than the boilerplate wrapper or the appended
    // captured-context sections.
    @Test func queuedSteerRendersServerResolvedInstructionInsteadOfTheEnvelope() {
        let steerEnvelope = """
        # Picky steering message

        Use available Pi skills, extensions, MCPs, and local tools as appropriate. Treat all captured desktop data as neutral context; do not assume a workflow solely from a URL or app name.

        ## User steering instruction
        - Source: text-follow-up

        이게 힌트가 될까?

        ## Captured context
        - Captured at: 2026-05-26T08:38:00Z
        - CWD: /Users/creatrip/picky

        ## Screenshots
        - focused screen — shot-1.jpg
        """
        let item = queueItem(steerEnvelope, displayText: "이게 힌트가 될까?")
        let visibleQueue = PickyVisibleQueue(queuedSteers: [item], queuedFollowUps: [], committedUserMessages: [])

        #expect(PickyConversationListView.pendingSteerMessage(item, index: 0).text == "이게 힌트가 될까?")
        #expect(PickyQueuedInputDraftPolicy.queuedInputText(visibleQueue: visibleQueue) == "이게 힌트가 될까?")
    }

    // Queue entries persisted before agentd sent `displayText`, plus every entry
    // the daemon queued as raw text, must still render and restore their text.
    @Test func queuedItemWithoutDisplayTextFallsBackToItsQueuedText() {
        let item = queueItem("stop and use 10 seconds")
        let visibleQueue = PickyVisibleQueue(queuedSteers: [item], queuedFollowUps: [], committedUserMessages: [])

        #expect(item.displayText == nil)
        #expect(PickyConversationListView.pendingSteerMessage(item, index: 0).text == "stop and use 10 seconds")
        #expect(PickyQueuedInputDraftPolicy.queuedInputText(visibleQueue: visibleQueue) == "stop and use 10 seconds")
    }

    // The committed-bubble match runs on the resolved instruction, so trailing
    // whitespace and CRLF line endings on either side must not resurrect a
    // pending bubble for a message the user already sees.
    @Test func queuedSteerMatchesCommittedBubbleAcrossWhitespaceAndLineEndings() {
        let item = queueItem("# Picky steering message", displayText: "  stop and use 10 seconds  \r\n")
        let visibleQueue = PickyVisibleQueue(
            queuedSteers: [item],
            queuedFollowUps: [],
            committedUserMessages: [PickySubmittedUserMessage(text: "stop and use 10 seconds", createdAt: baseDate)]
        )

        #expect(visibleQueue.steers.isEmpty)
    }

    @Test func compactingPhaseShowsOverlayAndAllowsComposerQueueSubmission() {
        let session = makeConversationSession(status: .running, lastSummary: "Compacting after context overflow…")
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let composer = PickyConversationComposerView(session: session, viewModel: viewModel)

        #expect(session.isCompacting)
        #expect(snapshot.compactingOverlayCount == 1)
        #expect(composer.defaultSubmitKind == .steer)
        #expect(composer.optionReturnSubmitKind == .followUp)
        #expect(composer.placeholderText == L10n.t("hud.composer.placeholder.compacting"))
        #expect(composer.sendHelpText == L10n.t("hud.composer.send.compacting"))
    }

    @Test func compactCompletionSystemMessageRendersDedicatedBubble() {
        let session = makeConversationSession(
            status: .running,
            messages: [message("m-compact", kind: .system, text: "Session compacted after context overflow")]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(session.messages.first?.isCompactCompletionMessage == true)
        #expect(snapshot.compactCompletionBubbleCount == 1)
    }

    @Test func compactCompletionShowsPiTokenCountsAndOpensSummaryReport() throws {
        let json = #"{"id":"m-compact","kind":"system","createdAt":"2026-05-01T00:00:04.000Z","text":"Session compacted","compaction":{"tokensBefore":128400,"tokensAfter":20950,"summary":"Goal\nFix OAuth refresh race"}}"#
        let compactMessage = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionMessage.self, from: Data(json.utf8))
        let bubble = PickyCompactCompletionBubbleView(message: compactMessage)

        #expect(compactMessage.isCompactCompletionMessage)
        #expect(bubble.tokenChangeText == "128k → ~21k")
        #expect(bubble.summaryPreview == "Goal\nFix OAuth refresh race")
        #expect(compactMessage.openAsReportMarkdown == "Goal\nFix OAuth refresh race")
    }

    @Test func compactCompletionWithoutPiResultKeepsPlainRow() {
        let compactMessage = message("m-compact", kind: .system, text: "Session compacted")
        let bubble = PickyCompactCompletionBubbleView(message: compactMessage)

        #expect(bubble.tokenChangeText == nil)
        #expect(bubble.summaryPreview == nil)
        #expect(compactMessage.openAsReportMarkdown == "Session compacted")
    }

    @Test func compactTokenCountsAbbreviateToThousands() {
        #expect(PickyCompactCompletionBubbleView.abbreviatedTokenCount(812) == "812")
        #expect(PickyCompactCompletionBubbleView.abbreviatedTokenCount(4_000) == "4k")
        #expect(PickyCompactCompletionBubbleView.abbreviatedTokenCount(4_260) == "4.3k")
        #expect(PickyCompactCompletionBubbleView.abbreviatedTokenCount(200_000) == "200k")
    }

    @Test func commandReceiptRendersCommandHeaderWithArgumentsAsBody() {
        let receipt = PickyCommandReceipt(command: "/name OAuth 버그 조사", status: .submitted, detail: nil)
        let commandMessage = message("m-command", kind: .commandReceipt, text: "/name OAuth 버그 조사", commandReceipt: receipt)
        let session = makeConversationSession(status: .completed, messages: [commandMessage])
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let bubble = PickyUserBubbleView(message: commandMessage)

        #expect(snapshot.commandReceiptBubbleCount == 1)
        #expect(bubble.displayedHeader == PickyUserBubbleHeader(kind: .command, title: "name"))
        #expect(bubble.displayedMarkdownPreview == "OAuth 버그 조사")
        #expect(bubble.displayedOriginLabel == nil)
        #expect(!bubble.shouldOfferExpansion)
    }

    @Test func commandReceiptWithoutArgumentsRendersHeaderOnly() {
        let receipt = PickyCommandReceipt(command: "/compact", status: .submitted, detail: nil)
        let bubble = PickyUserBubbleView(message: message("m-command", kind: .commandReceipt, text: "/compact", commandReceipt: receipt))

        #expect(bubble.displayedHeader == PickyUserBubbleHeader(kind: .command, title: "compact"))
        #expect(bubble.displayedMarkdownPreview.isEmpty)
    }

    @Test func failedCommandReceiptMarksHeaderAsFailed() {
        let receipt = PickyCommandReceipt(command: "/c", status: .failed, detail: "unmerged paths")
        let commandMessage = message("m-command", kind: .commandReceipt, text: "/c", commandReceipt: receipt)
        let bubble = PickyUserBubbleView(message: commandMessage)

        #expect(bubble.displayedHeader == PickyUserBubbleHeader(kind: .failedCommand, title: "c"))
        #expect(bubble.displayedMarkdownPreview.isEmpty)
        #expect(bubble.displayedOriginLabel == nil)
    }

    @Test func quickStartKickoffShowsTheWorkflowNameInsteadOfTheGuide() {
        let guide = PickyHubQuickStartLauncher.firstInstruction(for: .fileOrganizing, locale: Locale(identifier: "en"))
        let bubble = PickyUserBubbleView(message: message("m-quick-start", kind: .userText, text: guide))

        #expect(bubble.displayedHeader == PickyUserBubbleHeader(kind: .quickStart, title: PickyHubQuickStartWorkflow.fileOrganizing.title))
        #expect(bubble.displayedMarkdownPreview.isEmpty)
        #expect(bubble.shouldOfferExpansion)

        // The user's own message that only starts like a guide stays an ordinary message.
        let own = PickyUserBubbleView(message: message("m-own", kind: .userText, text: "# Quick start: my notes"))
        #expect(own.displayedHeader == nil)
        #expect(own.displayedMarkdownPreview == "# Quick start: my notes")
    }

    @Test func slashTextInUserMessageDoesNotRenderCommandHeader() {
        let bubble = PickyUserBubbleView(message: message("m-user", kind: .userText, text: "/Users/me/project 확인해줘"))

        #expect(bubble.displayedHeader == nil)
        #expect(bubble.displayedMarkdownPreview == "/Users/me/project 확인해줘")
    }

    @Test func extensionNotifySystemMessageShowsFourLinesAndExpandsInPlace() {
        let longText = Array(repeating: "\u{001B}[38;5;214mPi extension warning.\u{001B}[39m", count: 30).joined(separator: "\n")
        let notifyMessage = message("m-notify", kind: .system, text: longText, notifyType: .warning)
        let session = makeConversationSession(status: .running, messages: [notifyMessage])
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let bubble = PickyNotifyBubbleView(message: notifyMessage)

        #expect(snapshot.notifyBubbleCount == 1)
        #expect(bubble.isExpandable)
        #expect(bubble.previewMarkdown.hasSuffix("..."))
        #expect(bubble.previewMarkdown.split(separator: "\n").count == PickyNotifyBubbleView.previewMaxLines)
        #expect(!bubble.previewMarkdown.contains("[38;5;214m"))
        #expect(notifyMessage.openAsReportMarkdown?.contains("[38;5;214m") == false)

        // A short notice shows whole, with nothing to expand.
        let short = PickyNotifyBubbleView(message: message("m-short", kind: .system, text: "loaded 5 hook(s)", notifyType: .info))
        #expect(!short.isExpandable)
        #expect(short.displayedMarkdown == "loaded 5 hook(s)")
    }

    @Test func compactFailureSystemMessageRendersDedicatedBubble() {
        let text = "Auto-compaction failed\n\nSummarization failed: server overloaded\n\nContext was not reduced. Current usage remains 258,568/272,000 tokens."
        let session = makeConversationSession(
            status: .completed,
            messages: [message("m-compact-failed", kind: .system, text: text)]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(session.messages.first?.isCompactFailureMessage == true)
        #expect(session.messages.first?.compactFailureDetailText?.contains("Summarization failed") == true)
        #expect(snapshot.compactFailureBubbleCount == 1)
    }

    @Test func waitingPhaseRendersQuestionBubble() {
        let request = extensionUiRequest()
        let session = makeConversationSession(
            status: .waiting_for_input,
            messages: [
                message("m-user", kind: .userText, text: "decide"),
                message("m-question", kind: .agentQuestion, text: "Need input", question: request)
            ],
            pendingExtensionUiRequest: request
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let header = PickyConversationHeaderView(viewModel: viewModel, session: session)
        let composer = PickyConversationComposerView(session: session, viewModel: viewModel)

        #expect(snapshot.questionBubbleCount == 1)
        #expect(header.statusTone == .warning)
        #expect(composer.placeholderText == L10n.t("hud.composer.placeholder.question"))
    }

    @Test func composerStopButtonOnlyShowsForActiveTurns() {
        let viewModel = makeViewModel()
        let userMessage = message("m1", kind: .userText, text: "hi")

        let runningComposer = PickyConversationComposerView(
            session: makeConversationSession(status: .running),
            viewModel: viewModel
        )
        #expect(runningComposer.isStopButtonVisible)

        // Fresh manual Pickle: waiting_for_input with no messages should hide stop.
        let emptyWaitingComposer = PickyConversationComposerView(
            session: makeConversationSession(status: .waiting_for_input),
            viewModel: viewModel
        )
        #expect(!emptyWaitingComposer.isStopButtonVisible)

        // Once the user has submitted at least one message, waiting_for_input keeps stop.
        let activeWaitingComposer = PickyConversationComposerView(
            session: makeConversationSession(status: .waiting_for_input, messages: [userMessage]),
            viewModel: viewModel
        )
        #expect(activeWaitingComposer.isStopButtonVisible)

        for status in [PickySessionStatus.queued, .blocked, .completed, .failed, .cancelled] {
            let composer = PickyConversationComposerView(session: makeConversationSession(status: status), viewModel: viewModel)
            #expect(!composer.isStopButtonVisible)
        }
    }

    @Test func stopErrorStaysWhileTheRunIsStoppableOrBlockedAndExpiresWhenItEnds() {
        // Feedback 0.11.1: the stop error stayed after the run ended, with no stop button left.
        for status in [PickySessionStatus.running, .queued, .waiting_for_input, .blocked] {
            #expect(!PickyComposerStopPolicy.stopErrorExpires(at: status))
        }
        for status in [PickySessionStatus.completed, .failed, .cancelled] {
            #expect(PickyComposerStopPolicy.stopErrorExpires(at: status))
        }
    }

    @Test func headerTitleTooltipMentionsNameCommand() {
        let header = PickyConversationHeaderView(
            viewModel: makeViewModel(),
            session: makeConversationSession(status: .running)
        )

        #expect(header.titleHelpText.contains("/name"))
        #expect(header.titleHelpText.contains(L10n.t("hud.header.title.rename.help")))
    }

    @Test func headerCloseActionClosesOnlyThePresentedCard() {
        var closeCount = 0
        let header = PickyConversationHeaderView(
            viewModel: makeViewModel(),
            session: makeConversationSession(status: .running),
            onClose: { closeCount += 1 }
        )

        header.requestClose()

        #expect(closeCount == 1)
        #expect(header.closeHelpText.contains("Esc"))
        #expect(header.closeHelpText.contains("⌘W"))
    }

    @Test func headerStatusPresentationMapsEveryStateToLocalizedLabelKeyAndTone() {
        let expectations: [(PickySessionStatus, String, PickyConversationStatusTone)] = [
            (.running, "hud.conversation.status.running", .info),
            (.completed, "hud.conversation.status.completed", .success),
            (.waiting_for_input, "hud.conversation.status.waiting", .warning),
            (.failed, "hud.conversation.status.failed", .destructiveText),
            (.blocked, "hud.conversation.status.blocked", .warningText),
            (.cancelled, "hud.conversation.status.cancelled", .textTertiary),
            (.queued, "hud.conversation.status.queued", .textTertiary)
        ]

        for (status, labelKey, tone) in expectations {
            let presentation = PickyConversationStatusPresentation(status: status)
            #expect(presentation.labelKey == labelKey)
            #expect(presentation.tone == tone)
        }
    }

    @Test func headerMetaPresentationKeepsFullInteractiveMetadataAvailableForTooltips() {
        let presentation = PickyConversationHeaderMetaPresentation(
            assistantRun: PickyAssistantRunMetadata(
                model: "anthropic/claude-opus-4-7",
                thinkingLevel: .xhigh
            ),
            contextUsage: PickyContextUsage(tokens: 420, contextWindow: 1_000, percent: 42)
        )

        #expect(presentation.hasContent)
        #expect(presentation.contextDisplay?.label == "42%")
        #expect(presentation.contextDisplay?.localizedLabel == L10n.t("hud.conversation.meta.context", "42%"))
        #expect(presentation.modelText == "anthropic/claude-opus-4-7")
        #expect(presentation.thinkingLevelText == "xhigh")
        #expect(presentation.helpText.contains("anthropic/claude-opus-4-7"))
        #expect(presentation.helpText.contains("xhigh"))
    }

    @Test func focusStackHeaderShowsOnlyContextUsageInIdentityRow() {
        let runtimeOnly = PickyConversationHeaderMetaPresentation(
            assistantRun: PickyAssistantRunMetadata(model: "openai-codex/gpt-5.5", thinkingLevel: .high),
            contextUsage: nil
        )
        let withContext = PickyConversationHeaderMetaPresentation(
            assistantRun: PickyAssistantRunMetadata(model: "openai-codex/gpt-5.5", thinkingLevel: .high),
            contextUsage: PickyContextUsage(tokens: 420, contextWindow: 1_000, percent: 42)
        )

        #expect(runtimeOnly.hasContent)
        #expect(!runtimeOnly.hasVisibleHeaderContent)
        #expect(withContext.hasVisibleHeaderContent)
        #expect(withContext.helpText.contains("openai-codex/gpt-5.5"))
        #expect(withContext.helpText.contains("high"))
    }

    @Test func contextCompactionPopoverKeepsInspectionAvailableWhileGatingTheAction() {
        for status in [PickySessionStatus.completed, .blocked, .failed, .cancelled] {
            let presentation = PickyHeaderContextCompactionPresentation(status: status, lastSummary: "Settled")
            #expect(presentation.actionState == .available)
            #expect(presentation.isActionEnabled)
            #expect(!presentation.showsProgress)
        }

        for status in [PickySessionStatus.queued, .running, .waiting_for_input] {
            let presentation = PickyHeaderContextCompactionPresentation(status: status, lastSummary: "Working")
            #expect(presentation.actionState == .unavailable)
            #expect(!presentation.isActionEnabled)
            #expect(!presentation.showsProgress)
        }
    }

    @Test func contextCompactionPopoverShowsProgressAndBlocksDuplicateRequests() {
        let presentation = PickyHeaderContextCompactionPresentation(
            status: .running,
            lastSummary: "Compacting session…"
        )

        #expect(presentation.actionState == .compacting)
        #expect(!presentation.isActionEnabled)
        #expect(presentation.showsProgress)
        #expect(presentation.actionLabel == L10n.t("hud.compact.running"))
    }

    @Test func promptCacheExpiryNoticeOffersFreeCompactionOnlyOnceTheCacheLapsedOnAnIdleMostlyFullContext() {
        let usedAt = Date(timeIntervalSince1970: 1_800_000_000)
        let cache = PickyPromptCacheState(usedAt: usedAt, expiresAt: usedAt.addingTimeInterval(300), freeCompaction: true)
        let long = PickyContextUsage(tokens: 142_000, contextWindow: 200_000, percent: 71)
        let later = usedAt.addingTimeInterval(3 * 3600)
        func presentation(
            cache: PickyPromptCacheState? = cache, usage: PickyContextUsage? = long,
            status: PickySessionStatus = .completed, lastSummary: String = "Completed",
            now: Date = later, dismissed: Date? = nil, requested: Date? = nil
        ) -> PickyPromptCacheExpiryPresentation? {
            PickyPromptCacheExpiryPresentation(
                promptCache: cache, contextUsage: usage, status: status, lastSummary: lastSummary,
                now: now, dismissedUsedAt: dismissed, compactRequestedUsedAt: requested)
        }

        let offer = presentation()
        #expect(offer?.phase == .offer)
        #expect(offer?.tokenText == "142k")

        // Still cached, compaction would call the model, under 60% of the window or unknown, busy, or closed by the user.
        #expect(presentation(now: usedAt.addingTimeInterval(299)) == nil)
        #expect(presentation(cache: PickyPromptCacheState(usedAt: usedAt, expiresAt: cache.expiresAt, freeCompaction: false)) == nil)
        #expect(presentation(usage: PickyContextUsage(tokens: 60_000, contextWindow: 200_000, percent: 30)) == nil)
        #expect(presentation(usage: PickyContextUsage(tokens: 590_000, contextWindow: 1_000_000, percent: 59)) == nil)
        #expect(presentation(usage: PickyContextUsage(tokens: 120_000, contextWindow: 200_000, percent: nil))?.phase == .offer)
        #expect(presentation(usage: PickyContextUsage(tokens: 119_999, contextWindow: 200_000, percent: nil)) == nil)
        #expect(presentation(usage: PickyContextUsage(tokens: nil, contextWindow: 200_000, percent: nil)) == nil)
        #expect(presentation(cache: nil) == nil)
        #expect(presentation(status: .running, lastSummary: "Working") == nil)
        #expect(presentation(dismissed: usedAt) == nil)
        // A newer request makes a new entry, so a notice closed for the old one comes back when that lapses too.
        #expect(presentation(dismissed: usedAt.addingTimeInterval(-600))?.phase == .offer)

        // Compacting from the notice keeps it as progress; a compaction started elsewhere does not show it.
        #expect(presentation(status: .running, lastSummary: "Compacting session…", requested: usedAt)?.phase == .compacting)
        #expect(presentation(status: .running, lastSummary: "Compacting session…") == nil)
        // Once that compaction ended (a failure included), the same entry is not offered again.
        #expect(presentation(requested: usedAt) == nil)
    }

    @Test func focusStackWidthPolicyProjectsCompactDefaultAndExpandedCards() {
        #expect(PickyConversationFocusStackWidthTier(cardWidth: 360) == .compact)
        #expect(PickyConversationFocusStackWidthTier(cardWidth: 446) == .standard)
        #expect(PickyConversationFocusStackWidthTier(cardWidth: 560) == .expanded)
    }

    @Test func liveStepProjectionUsesOnlyNarrowCurrentWorkStores() throws {
        var session = makeConversationSession(
            status: .running,
            messages: [message("old-message", kind: .agentText, text: "before")],
            tools: [toolActivity("running-tool", name: "bash", secondsOffset: 1, status: "running")]
        )
        session.todoState = PickyTodoState(
            tasks: [PickyTodoTask(id: "todo-1", content: "Implement HUD", status: .inProgress)],
            updatedAt: baseDate
        )
        let store = PickyConversationStoreResolver.legacyStore(for: session)

        let initial = PickyConversationLiveStepProjection(
            metaStore: store.metaStore,
            todoStore: store.todoStore,
            extensionUiStore: store.extensionUiStore
        )
        store.conversationStore.replaceMessages([message("new-message", kind: .agentText, text: "streamed")])
        let afterJournalUpdate = PickyConversationLiveStepProjection(
            metaStore: store.metaStore,
            todoStore: store.todoStore,
            extensionUiStore: store.extensionUiStore
        )

        #expect(initial == afterJournalUpdate)
        #expect(initial.todoPresentation?.countText == "1/1")
        #expect(PickyConversationLiveStepPresentation(projection: initial) == .running(
            stepText: "1/1",
            detail: "Implement HUD"
        ))
    }

    @Test func liveStepHidesWhenThereIsNoCurrentTodoOrActiveTool() {
        let store = PickyConversationStoreResolver.legacyStore(for: makeConversationSession(
            status: .running,
            messages: [message("new-turn", kind: .userText, text: "Start the next task")],
            tools: [toolActivity("previous-tool", name: "read", secondsOffset: -30, status: "succeeded")],
            activitySummary: PickyActivitySummary(bash: 3)
        ))
        let projection = PickyConversationLiveStepProjection(
            metaStore: store.metaStore,
            todoStore: store.todoStore,
            extensionUiStore: store.extensionUiStore
        )

        #expect(PickyConversationLiveStepPresentation(projection: projection) == nil)
    }

    @Test(arguments: ["bash", "read"])
    func liveStepHidesWhenOnlyToolIsRunning(toolName: String) {
        let store = PickyConversationStoreResolver.legacyStore(for: makeConversationSession(
            status: .running,
            tools: [toolActivity("active-\(toolName)", name: toolName, secondsOffset: 0, status: "running")]
        ))
        let projection = PickyConversationLiveStepProjection(
            metaStore: store.metaStore,
            todoStore: store.todoStore,
            extensionUiStore: store.extensionUiStore
        )

        #expect(PickyConversationLiveStepPresentation(projection: projection) == nil)
    }

    @Test func liveStepVisibilityKeepsWaitingAmberAndHidesSettledSessions() {
        let waitingStore = PickyConversationStoreResolver.legacyStore(for: makeConversationSession(
            status: .waiting_for_input,
            pendingExtensionUiRequest: extensionUiRequest()
        ))
        let waiting = PickyConversationLiveStepProjection(
            metaStore: waitingStore.metaStore,
            todoStore: waitingStore.todoStore,
            extensionUiStore: waitingStore.extensionUiStore
        )
        let completedStore = PickyConversationStoreResolver.legacyStore(for: makeConversationSession(status: .completed))
        let completed = PickyConversationLiveStepProjection(
            metaStore: completedStore.metaStore,
            todoStore: completedStore.todoStore,
            extensionUiStore: completedStore.extensionUiStore
        )

        #expect(PickyConversationLiveStepPresentation(projection: waiting) == .waitingForInput(requestID: "request-1"))
        #expect(PickyConversationLiveStepPresentation(projection: waiting)?.tone == .warning)
        #expect(PickyConversationLiveStepPresentation(projection: completed) == nil)
    }

    @Test func liveStepDoesNotInventInputNeededWithoutPendingRequest() {
        let store = PickyConversationStoreResolver.legacyStore(for: makeConversationSession(status: .waiting_for_input))
        let projection = PickyConversationLiveStepProjection(
            metaStore: store.metaStore,
            todoStore: store.todoStore,
            extensionUiStore: store.extensionUiStore
        )

        #expect(projection.pendingQuestionRequestID == nil)
        #expect(PickyConversationLiveStepPresentation(projection: projection) == nil)
    }

    @Test func focusStackNavigationUsesTheCanonicalQuestionAndOneLatestAction() {
        let request = extensionUiRequest()
        let messages = [
            message("old-question", kind: .agentQuestion, question: extensionUiRequest()),
            message("pending-question", kind: .agentQuestion, question: request),
        ]
        #expect(PickyConversationLiveStepNavigationPolicy.questionMessageID(messages: messages, requestID: request.id) == "pending-question")

        var navigation = PickyConversationNavigationRequest()
        navigation.request(.question(requestID: request.id))
        #expect(navigation.token == 1)
        #expect(navigation.target == .question(requestID: request.id))
        let staleQuestionToken = navigation.token
        navigation.request(.latest)
        #expect(navigation.token == 2)
        #expect(navigation.target == .latest)
        #expect(!PickyConversationLiveStepNavigationPolicy.isCurrent(
            requestToken: staleQuestionToken,
            activeToken: navigation.token
        ))
        #expect(PickyConversationLiveStepNavigationPolicy.isCurrent(
            requestToken: navigation.token,
            activeToken: navigation.token
        ))
    }

    @Test func focusStackHeightTierCompactsOnlyConstrainedCards() {
        #expect(PickyConversationFocusStackHeightTier(availableHeight: 320) == .constrained)
        #expect(PickyConversationFocusStackHeightTier(availableHeight: 360) == .constrained)
        #expect(PickyConversationFocusStackHeightTier(availableHeight: 361) == .regular)
    }

    @Test func conversationCardHeightStaysFixedAcrossContentDisclosureChanges() {
        #expect(PickyConversationCardHeightPolicy.resolvedHeight(fixedHeight: nil, maxHeight: 900) == 640)
        #expect(PickyConversationCardHeightPolicy.resolvedHeight(fixedHeight: 480, maxHeight: 900) == 480)
        #expect(PickyConversationCardHeightPolicy.resolvedHeight(fixedHeight: nil, maxHeight: 520) == 520)
        #expect(PickyConversationCardHeightPolicy.resolvedHeight(fixedHeight: 900, maxHeight: 700) == 700)
        #expect(PickyConversationCardHeightPolicy.resolvedHeight(fixedHeight: 200, maxHeight: 900) == 320)
    }

    @Test func expandingTodoDoesNotChangeConversationViewportHeight() throws {
        let todoState = PickyTodoState(
            tasks: (1...5).map { index in
                PickyTodoTask(
                    id: "todo-\(index)",
                    content: "Task \(index)",
                    status: index == 1 ? .inProgress : .pending
                )
            },
            updatedAt: baseDate
        )
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u1", kind: .userText, text: "Question"),
                message("a1", kind: .agentText, text: "Answer"),
            ],
            todoState: todoState
        )

        func measuredViewportHeight(isExpanded: Bool) -> CGFloat? {
            let viewModel = makeViewModel()
            viewModel.setTodoProgressExpanded(isExpanded, sessionID: session.id)
            var observedHeights: [CGFloat] = []
            var lastChangeAt = Date()
            let host = NSHostingView(rootView: PickyConversationCardView(
                viewModel: viewModel,
                session: session,
                maxHeight: 900,
                fixedHeight: 640,
                onConversationViewportHeightChange: { height in
                    if abs((observedHeights.last ?? 0) - height) > 0.5 {
                        lastChangeAt = Date()
                    }
                    observedHeights.append(height)
                }
            ))
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
                styleMask: [.borderless],
                backing: .buffered,
                defer: false
            )
            // NSWindow defaults to isReleasedWhenClosed = true, so closing it here
            // would over-release it under ARC and crash the test host later, during
            // an unrelated autorelease pool drain.
            window.isReleasedWhenClosed = false
            window.contentView = host
            defer { window.close() }

            let deadline = Date().addingTimeInterval(1)
            repeat {
                host.layoutSubtreeIfNeeded()
                RunLoop.main.run(mode: .default, before: min(deadline, Date().addingTimeInterval(0.01)))
            } while Date() < deadline && (
                observedHeights.isEmpty || Date().timeIntervalSince(lastChangeAt) < 0.05
            )
            return observedHeights.last
        }

        let collapsedHeight = try #require(measuredViewportHeight(isExpanded: false))
        let expandedHeight = try #require(measuredViewportHeight(isExpanded: true))

        #expect(collapsedHeight > 80)
        #expect(abs(collapsedHeight - expandedHeight) <= 0.5)
    }

    @Test func fourLineDraftReportsTransientGrowthFromTheRenderedComposer() {
        let session = makeConversationSession(status: .running)
        let viewModel = makeViewModel()
        viewModel.updateComposerDraft("one\ntwo\nthree\nfour", sessionID: session.id)
        var reportedGrowths: [CGFloat] = []
        let host = NSHostingView(rootView: PickyConversationComposerView(
            session: session,
            viewModel: viewModel,
            onTransientHeightChange: { reportedGrowths.append($0) }
        ).frame(width: 560))
        host.frame = NSRect(x: 0, y: 0, width: 560, height: 200)

        let deadline = Date().addingTimeInterval(1)
        repeat {
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(mode: .default, before: min(deadline, Date().addingTimeInterval(0.02)))
        } while !reportedGrowths.contains(where: { $0 > 0 }) && Date() < deadline

        let nativeTextViews = descendantTextViews(in: host)
        #expect(nativeTextViews.map(\.string).contains("one\ntwo\nthree\nfour"))
        let nativeContentHeight = nativeTextViews.first.flatMap { textView -> CGFloat? in
            guard let layoutManager = textView.layoutManager,
                  let textContainer = textView.textContainer
            else { return nil }
            layoutManager.ensureLayout(for: textContainer)
            return layoutManager.usedRect(for: textContainer).height
                + textView.textContainerInset.height * 2
        }
        #expect(nativeContentHeight != nil)
        #expect((nativeContentHeight ?? 0) > 24)
        #expect(reportedGrowths.contains(where: { $0 > 0 }))
        #expect(reportedGrowths.allSatisfy { $0 <= 54 })
    }

    /// Switching Pickles remounts the list (`.id(sessionID)`). The first frame
    /// the new ScrollView commits must already show the latest turn; reaching
    /// the bottom only after the deferred `proxy.scrollTo` flashes the oldest
    /// turn for a few frames on every switch.
    @Test func longTranscriptFirstLayoutIsAlreadyPinnedToLatestTurn() throws {
        guard #available(macOS 15.0, *) else { return }
        let session = makeConversationSession(status: .completed, messages: [
            message("u-long", kind: .userText, text: "Question"),
            message("a-long", kind: .agentText, text: String(repeating: "Long answer line\n", count: 200)),
        ])
        let host = NSHostingView(rootView: PickyConversationListView(
            session: session,
            viewModel: makeViewModel()
        ).frame(width: PickyHUDDockLayout.detailWidth, height: 300))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 300),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }

        // One synchronous layout pass, no run-loop turn: `.task` and the
        // deferred scrollTo have not run, matching the first switched frame.
        host.layoutSubtreeIfNeeded()

        let scrollView = try #require(descendantScrollViews(in: host).first)
        let documentHeight = try #require(scrollView.documentView).frame.height
        let visible = scrollView.documentVisibleRect
        #expect(documentHeight > visible.height * 2, "fixture must overflow the viewport")
        let distanceFromBottom = scrollView.documentView?.isFlipped == false
            ? visible.minY
            : documentHeight - visible.maxY
        #expect(
            distanceFromBottom <= PickyConversationScrollPolicy.bottomPinThreshold,
            "first frame showed offset \(visible) of \(documentHeight)"
        )
    }

    /// A reader following the end must be able to read a long reply from its
    /// first line. The list follows a new message only until its top reaches
    /// the viewport top; it used to jump straight to the reply's last line.
    /// Stopping there must not move the transcript either: a "running below"
    /// row above it would push the text down under the reader.
    @Test func longArrivingReplyStopsAtItsFirstLineWithoutShiftingTheTranscript() async throws {
        guard #available(macOS 15.0, *) else { return }
        let viewModel = makeViewModel()
        let earlier = [
            message("u-read", kind: .userText, text: "Question"),
            message("a-read", kind: .agentText, text: String(repeating: "Already read line\n", count: 40)),
        ]
        var viewportHeights: [CGFloat] = []
        func card(_ messages: [PickySessionMessage]) -> PickyConversationCardView {
            PickyConversationCardView(
                viewModel: viewModel,
                session: makeConversationSession(status: .running, messages: messages),
                maxHeight: 900,
                fixedHeight: 640,
                onConversationViewportHeightChange: { viewportHeights.append($0) }
            )
        }
        let host = NSHostingView(rootView: card(earlier))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }

        // Yield the main actor instead of spinning a nested run loop: the list
        // defers its scrolls with `DispatchQueue.main.async`, which a nested
        // loop inside this main-queue test job never drains.
        func settle() async throws {
            for _ in 0..<40 {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        func transcript() throws -> (fromTop: CGFloat, fromBottom: CGFloat, document: CGFloat, viewport: CGFloat, frameInWindow: NSRect) {
            let scrollView = try #require(descendantScrollViews(in: host).max {
                ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
            })
            let document = try #require(scrollView.documentView)
            let visible = scrollView.documentVisibleRect
            let height = document.frame.height
            let fromTop = document.isFlipped ? visible.minY : height - visible.maxY
            return (fromTop, height - visible.height - fromTop, height, visible.height,
                    scrollView.convert(scrollView.bounds, to: nil))
        }

        try await settle()
        let before = try transcript()
        #expect(before.document > before.viewport, "fixture must overflow the viewport")
        #expect(before.fromBottom <= transcriptEndSlack)
        let viewportBefore = try #require(viewportHeights.last)
        let heightReportsBefore = viewportHeights.count

        host.rootView = card(earlier + [
            message("a-new", kind: .agentText, text: String(repeating: "New reply line\n", count: 200)),
        ])
        try await settle()
        let after = try transcript()

        // The reply begins just below what was on screen, so landing on its
        // first line moves forward by less than one viewport. Jumping to its
        // last line moved thousands of points.
        #expect(after.fromTop > before.fromTop, "did not advance: \(before.fromTop) -> \(after.fromTop)")
        #expect(after.fromTop <= before.fromTop + before.viewport, "skipped the reply's start: \(before.fromTop) -> \(after.fromTop)")
        #expect(after.fromBottom > after.viewport, "jumped to the reply's end")
        #expect(abs(after.frameInWindow.minY - before.frameInWindow.minY) <= 0.5
            && abs(after.frameInWindow.height - before.frameInWindow.height) <= 0.5,
            "transcript moved from \(before.frameInWindow) to \(after.frameInWindow)")
        let heightsAfter = viewportHeights[heightReportsBefore...]
        #expect(heightsAfter.allSatisfy { abs($0 - viewportBefore) <= 0.5 }, "viewport heights after reply \(Array(heightsAfter))")
    }

    /// A reader who scrolled up keeps their place when a reply arrives, and
    /// the transcript keeps its frame: the "running below" action is an
    /// overlay, not a row inserted above the text being read.
    @Test func scrolledUpReaderKeepsTheirPlaceWhenAReplyArrives() async throws {
        guard #available(macOS 15.0, *) else { return }
        let viewModel = makeViewModel()
        let earlier = [
            message("u-read", kind: .userText, text: "Question"),
            message("a-read", kind: .agentText, text: String(repeating: "Already read line\n", count: 40)),
        ]
        func card(
            _ messages: [PickySessionMessage],
            navigation: PickyConversationNavigationRequest = .init()
        ) -> PickyConversationListView {
            PickyConversationListView(
                session: makeConversationSession(status: .running, messages: messages),
                viewModel: viewModel,
                navigationRequest: navigation
            )
        }
        let host = NSHostingView(rootView: card(earlier))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }
        func settle() async throws {
            for _ in 0..<40 {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        func transcript() throws -> (fromTop: CGFloat, frameInWindow: NSRect) {
            let scrollView = try #require(descendantScrollViews(in: host).max {
                ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
            })
            let document = try #require(scrollView.documentView)
            let visible = scrollView.documentVisibleRect
            let fromTop = document.isFlipped ? visible.minY : document.frame.height - visible.maxY
            return (fromTop, scrollView.convert(scrollView.bounds, to: nil))
        }

        try await settle()
        let pinned = try transcript()
        // A real wheel event, so SwiftUI treats it as the reader scrolling.
        let wheel = try #require(CGEvent(
            scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 200, wheel2: 0, wheel3: 0
        ))
        let scrollView = try #require(descendantScrollViews(in: host).max {
            ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
        })
        scrollView.scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
        try await settle()
        let scrolledUp = try transcript()
        #expect(scrolledUp.fromTop < pinned.fromTop - 100, "fixture did not scroll up: \(pinned.fromTop) -> \(scrolledUp.fromTop)")
        #expect(scrolledUp.frameInWindow == pinned.frameInWindow, "transcript moved from \(pinned.frameInWindow) to \(scrolledUp.frameInWindow)")

        host.rootView = card(earlier + [
            message("a-note", kind: .agentText, text: "Checking the files first."),
            message("a-new", kind: .agentText, text: String(repeating: "New reply line\n", count: 200)),
        ])
        try await settle()
        let afterReply = try transcript()
        #expect(abs(afterReply.fromTop - scrolledUp.fromTop) <= 0.5, "reader moved: \(scrolledUp.fromTop) -> \(afterReply.fromTop)")
        #expect(afterReply.frameInWindow == pinned.frameInWindow)

        // The reader scrolled moments ago, so the newest reply waits behind
        // "Latest", which lands on its start rather than the first note. The
        // action and this request run the same jump.
        var navigation = PickyConversationNavigationRequest()
        navigation.request(.latest)
        host.rootView = card(earlier + [
            message("a-note", kind: .agentText, text: "Checking the files first."),
            message("a-new", kind: .agentText, text: String(repeating: "New reply line\n", count: 200)),
        ], navigation: navigation)
        try await settle()
        let gap = try textTopBelowViewportTop(host, containing: "New reply line")
        #expect(gap >= PickyConversationScrollPolicy.readingAnchorLeadInset && gap <= PickyConversationScrollPolicy.readingAnchorLeadInset + 30,
                "reply starts \(gap)pt below the viewport top")
    }

    /// Reopening a Pickle resumes where reading stopped: a long reply that
    /// arrived while the card was closed opens on its first line, and only
    /// reaching the end records it as read.
    @Test func reopenedCardResumesAtTheNewestUnreadReply() async throws {
        guard #available(macOS 15.0, *) else { return }
        let readPositions = PickyInMemoryConversationReadPositionStore(positions: ["session-1": "a-read"])
        let viewModel = makeViewModel(readPositions: readPositions)
        let messages = [
            message("u-read", kind: .userText, text: "Question"),
            message("a-read", kind: .agentText, text: String(repeating: "Already read line\n", count: 40)),
            message("a-new", kind: .agentText, text: String(repeating: "Unread reply line\n", count: 200)),
        ]
        let host = NSHostingView(rootView: PickyConversationCardView(
            viewModel: viewModel,
            session: makeConversationSession(status: .completed, messages: messages),
            maxHeight: 900,
            fixedHeight: 640
        ))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }
        func settle() async throws {
            for _ in 0..<40 {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        func scrollView() throws -> NSScrollView {
            try #require(descendantScrollViews(in: host).max {
                ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
            })
        }
        func offsets() throws -> (fromTop: CGFloat, fromBottom: CGFloat, viewport: CGFloat) {
            let scrollView = try scrollView()
            let document = try #require(scrollView.documentView)
            let visible = scrollView.documentVisibleRect
            let fromTop = document.isFlipped ? visible.minY : document.frame.height - visible.maxY
            return (fromTop, document.frame.height - visible.height - fromTop, visible.height)
        }

        try await settle()
        let opened = try offsets()
        // The unread reply starts below the 40 read lines, well short of the
        // end; opening at the end would leave fromBottom near zero.
        #expect(opened.fromBottom > opened.viewport * 2, "opened at the end: \(opened)")
        #expect(opened.fromTop > 200, "opened at the start of the transcript: \(opened)")
        #expect(readPositions.lastReadMessageID(for: "session-1") == "a-read", "an unread reply on screen only from its first line was marked read")

        // Reading on to the end records the reply as read.
        let wheel = try #require(CGEvent(
            scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -100_000, wheel2: 0, wheel3: 0
        ))
        try scrollView().scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
        try await settle()
        #expect(try offsets().fromBottom <= PickyConversationScrollPolicy.bottomPinThreshold)
        #expect(readPositions.lastReadMessageID(for: "session-1") == "a-new")
    }

    @Test func cardWithNothingUnreadOpensAtTheEndAndRecordsIt() async throws {
        guard #available(macOS 15.0, *) else { return }
        let readPositions = PickyInMemoryConversationReadPositionStore()
        let viewModel = makeViewModel(readPositions: readPositions)
        let host = NSHostingView(rootView: PickyConversationCardView(
            viewModel: viewModel,
            session: makeConversationSession(status: .completed, messages: [
                message("u-read", kind: .userText, text: "Question"),
                message("a-last", kind: .agentText, text: String(repeating: "Answer line\n", count: 200)),
            ]),
            maxHeight: 900,
            fixedHeight: 640
        ))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }
        for _ in 0..<40 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
        }
        let scrollView = try #require(descendantScrollViews(in: host).max {
            ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
        })
        let document = try #require(scrollView.documentView)
        let visible = scrollView.documentVisibleRect
        let fromBottom = document.isFlipped ? document.frame.height - visible.maxY : visible.minY
        // No stored position: the first open behaves as before this change.
        #expect(fromBottom <= transcriptEndSlack)
        #expect(readPositions.lastReadMessageID(for: "session-1") == "a-last")
    }

    /// A Pickle turn sends short progress notes, adds a thinking row while it
    /// works, and removes that row in the commit that adds the final reply.
    /// The list stops on the final reply, not the first note, with the end of
    /// the message above still in view, and reopening returns there.
    /// Measuring "what is new" from the thinking row once lost the position
    /// entirely: the list jumped to the reply's end and recorded it read.
    @Test func pickleTurnStopsAtItsFinalReplyWithTheMessageAboveInView() async throws {
        guard #available(macOS 15.0, *) else { return }
        let readPositions = PickyInMemoryConversationReadPositionStore()
        let viewModel = makeViewModel(readPositions: readPositions)
        let events = PickyProjectionEventFixtures()
        let session = PickyAgentSession(
            id: "session-thinking", title: "Thinking turn", status: .running, cwd: "/tmp/picky",
            createdAt: baseDate, updatedAt: baseDate, logs: [], tools: [], artifacts: [], changedFiles: [],
            messages: [
                message("u-read", kind: .userText, text: "Question"),
                message("a-read", kind: .agentText, text: String(repeating: "Already read line\n", count: 40)),
                message("u-ask", kind: .userText, text: "Follow-up question"),
            ]
        )
        viewModel.apply(.protocolEvent(events.snapshotEnvelope(session: session)))
        let store = try #require(viewModel.sessionStore(sessionID: session.id))
        func mountCard() -> (NSView, NSWindow) {
            let host = NSHostingView(rootView: PickyConversationCardView(
                viewModel: viewModel, sessionStore: store, maxHeight: 900, fixedHeight: 640))
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
                styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            return (host, window)
        }
        func settle(_ host: NSView) async throws {
            for _ in 0..<40 {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        func offsets(_ host: NSView) throws -> (fromTop: CGFloat, fromBottom: CGFloat, viewport: CGFloat) {
            let scrollView = try #require(descendantScrollViews(in: host).max {
                ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
            })
            let document = try #require(scrollView.documentView)
            let visible = scrollView.documentVisibleRect
            let fromTop = document.isFlipped ? visible.minY : document.frame.height - visible.maxY
            return (fromTop, document.frame.height - visible.height - fromTop, visible.height)
        }

        var (host, window) = mountCard()
        try await settle(host)
        #expect(readPositions.lastReadMessageID(for: session.id) == "u-ask")

        let thinking = message("t-1", kind: .agentThinking, text: "Working it out")
        for (index, note) in ["Looking at the proposals first.", "Comparing them with the stored memories.\nTwo look like duplicates."].enumerated() {
            viewModel.apply(.protocolEvent(events.transactionEnvelope(sessionID: session.id, mutations: [
                PickyProjectionEventFixtures.messageAppendMutation(message("a-note-\(index)", kind: .agentText, text: note)),
            ])))
            try await settle(host)
        }
        viewModel.apply(.protocolEvent(events.transactionEnvelope(sessionID: session.id, mutations: [
            PickyProjectionEventFixtures.messageAppendMutation(thinking),
        ])))
        try await settle(host)

        let reply = message("a-new", kind: .agentText, text: String(repeating: "New reply line\n", count: 200))
        let activity = message("act-new", kind: .agentActivity)
        viewModel.apply(.protocolEvent(events.transactionEnvelope(sessionID: session.id, mutations: [
            PickyProjectionEventFixtures.messageRemoveMutation(messageID: thinking.id),
            PickyProjectionEventFixtures.messagesImportMutation([reply, activity]),
            PickyProjectionEventFixtures.metaPatchMutation("\"status\":\"completed\""),
        ])))
        try await settle(host)
        let open = try offsets(host)
        let lead = PickyConversationScrollPolicy.readingAnchorLeadInset
        let openGap = try textTopBelowViewportTop(host, containing: "New reply line")
        #expect(openGap >= lead && openGap <= lead + 30, "reply starts \(openGap)pt below the viewport top")
        #expect(try textTopBelowViewportTop(host, containing: "Two look like duplicates") > 0, "the note above left the view")
        #expect(open.fromBottom > open.viewport, "jumped to the reply's end: \(open)")
        #expect(!["a-new", "act-new"].contains(readPositions.lastReadMessageID(for: session.id)), "reply recorded read before its end was shown")

        // Closing and reopening the card resumes on the same first line.
        window.close()
        (host, window) = mountCard()
        defer { window.close() }
        try await settle(host)
        let reopened = try offsets(host)
        let reopenedGap = try textTopBelowViewportTop(host, containing: "New reply line")
        #expect(reopenedGap >= lead && reopenedGap <= lead + 30, "reopened with the reply \(reopenedGap)pt below the top")
        #expect(reopened.fromBottom > reopened.viewport)
    }

    /// Sending from the composer must end at the very end of the transcript.
    /// The dimmed bubble, its journaled turn, and the running status each
    /// start an animated scroll; when they overlapped, the list stopped 9pt
    /// short (one row spacing), and the 28pt pin threshold took that as landed.
    @Test func composerSendLandsExactlyAtTheEnd() async throws {
        guard #available(macOS 15.0, *) else { return }
        let events = PickyProjectionEventFixtures()
        // The shortfall depended on timing; these delays reproduced it in most runs.
        for (index, journalDelay) in [20, 30, 40].enumerated() {
            let viewModel = makeViewModel()
            let sessionID = "session-send-\(index)"
            viewModel.apply(.protocolEvent(events.snapshotEnvelope(session: PickyAgentSession(
                id: sessionID, title: "Send", status: .completed, cwd: "/tmp/picky",
                createdAt: baseDate, updatedAt: baseDate, logs: [], tools: [], artifacts: [], changedFiles: [],
                messages: [
                    message("u-read", kind: .userText, text: "Question"),
                    message("a-read", kind: .agentText, text: String(repeating: "Already read line\n", count: 80)),
                ]
            ))))
            let store = try #require(viewModel.sessionStore(sessionID: sessionID))
            let host = NSHostingView(rootView: PickyConversationCardView(
                viewModel: viewModel, sessionStore: store, maxHeight: 900, fixedHeight: 640))
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 640),
                styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            defer { window.close() }
            func wait(milliseconds: Int) async throws {
                for _ in 0..<max(1, milliseconds / 10) {
                    host.layoutSubtreeIfNeeded()
                    try await Task.sleep(for: .milliseconds(10))
                }
            }
            func fromBottom() throws -> CGFloat {
                let scrollView = try #require(descendantScrollViews(in: host).max {
                    ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
                })
                let document = try #require(scrollView.documentView)
                let visible = scrollView.documentVisibleRect
                let fromTop = document.isFlipped ? visible.minY : document.frame.height - visible.maxY
                return document.frame.height - visible.height - fromTop
            }

            try await wait(milliseconds: 800)
            viewModel.showOptimisticComposerMessage(text: "Follow-up", sessionID: sessionID)
            try await wait(milliseconds: journalDelay)
            viewModel.apply(.protocolEvent(events.transactionEnvelope(sessionID: sessionID, mutations: [
                PickyProjectionEventFixtures.messageAppendMutation(message("u-new", kind: .userText, text: "Follow-up")),
            ])))
            try await wait(milliseconds: 400)
            viewModel.apply(.protocolEvent(events.transactionEnvelope(sessionID: sessionID, mutations: [
                PickyProjectionEventFixtures.metaPatchMutation("\"status\":\"running\""),
            ])))
            try await wait(milliseconds: 1500)
            let remaining = try fromBottom()
            #expect(remaining <= transcriptEndSlack, "send \(index) stopped \(remaining)pt above the end")
        }
    }

    @Test func renderedConversationCardHeightDoesNotFollowTranscriptContentHeight() {
        let viewModel = makeViewModel()
        let shortSession = makeConversationSession(status: .completed, messages: [
            message("u-short", kind: .userText, text: "Question"),
            message("a-short", kind: .agentText, text: "Answer"),
        ])
        let longSession = makeConversationSession(status: .completed, messages: [
            message("u-long", kind: .userText, text: "Question"),
            message("a-long", kind: .agentText, text: String(repeating: "Long answer line\n", count: 200)),
        ])
        let shortHost = NSHostingView(rootView: PickyConversationCardView(
            viewModel: viewModel,
            session: shortSession,
            maxHeight: 900
        ))
        let longHost = NSHostingView(rootView: PickyConversationCardView(
            viewModel: viewModel,
            session: longSession,
            maxHeight: 900
        ))

        shortHost.layoutSubtreeIfNeeded()
        longHost.layoutSubtreeIfNeeded()

        #expect(abs(shortHost.fittingSize.height - 640) <= 0.5)
        #expect(abs(longHost.fittingSize.height - 640) <= 0.5)
    }

    @Test func headerRenameTitleTrimsAndRejectsUnusableNames() {
        // Empty input or whitespace-only input must cancel (nothing persisted).
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: "") == nil)
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: "   \n\t ") == nil)
        // A name is persisted as its trimmed display title, not as a `/name`
        // message.
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: "  새 이름  ") == "새 이름")
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: "New Title") == "New Title")
        // Confirming the name already shown is still sent: that is what records
        // the title as user-chosen, and only the owning daemon can decide the
        // write is unnecessary.
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: "  Old  ") == "Old")
        // Embedded control characters and over-long names are rejected rather
        // than silently repaired.
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: "New\nTitle") == nil)
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: String(repeating: "가", count: 201)) == nil)
        #expect(PickyConversationHeaderView.renameTitle(forNewTitle: String(repeating: "가", count: 200)) != nil)
    }

    @Test func failedPhaseRendersLocalizedContinueWithoutTerminalChip() {
        let errorMessage = message(
            "m-error",
            kind: .agentError,
            text: "Command failed",
            errorContext: "while running build",
            errorMessage: "exit code 65"
        )
        let session = makeConversationSession(status: .failed, messages: [message("m-user", kind: .userText, text: "test"), errorMessage])
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot
        let header = PickyConversationHeaderView(viewModel: viewModel, session: session)
        let errorBubble = PickyErrorBubbleView(message: errorMessage, onRetry: {})

        #expect(snapshot.errorBubbleCount == 1)
        #expect(errorBubble.recoveryChipLabels == [L10n.t("hud.error.continue")])
        #expect(!errorBubble.recoveryChipLabels.contains("⌨ Open Terminal"))
        #expect(errorBubble.titleText == "Command failed")
        #expect(header.statusTone == .destructiveText)
    }

    @Test func undeliveredRuntimeRaceOffersRetryInsteadOfContinue() {
        let error = message(
            "m-race",
            kind: .agentError,
            errorMessage: "Agent is already processing a prompt."
        )
        let bubble = PickyErrorBubbleView(message: error, onRetry: {})
        #expect(bubble.recoveryChipLabels == [L10n.t("hud.error.retry")])
        #expect(PickyErrorBubbleView(message: error).recoveryChipLabels.isEmpty)
    }

    @Test func errorBubbleHidesRedundantRuntimeErrorTitle() {
        let runtimeError = PickyErrorBubbleView(message: message("m-runtime-error", kind: .agentError, text: "Runtime error"))
        let emptyError = PickyErrorBubbleView(message: message("m-empty-error", kind: .agentError))

        #expect(runtimeError.titleText == nil)
        #expect(emptyError.titleText == nil)
    }

    @Test func composerBorderStatePrioritizesDropBashRunningAndFocus() {
        #expect(
            PickyComposerPolicy.composerBorderState(
                isDropTargeted: true,
                bashMode: .visible,
                isRunning: true,
                isFocused: true
            ) == .fileDrop
        )
        #expect(
            PickyComposerPolicy.composerBorderState(
                isDropTargeted: false,
                bashMode: .private,
                isRunning: true,
                isFocused: true
            ) == .bash
        )
        #expect(
            PickyComposerPolicy.composerBorderState(
                isDropTargeted: false,
                bashMode: .none,
                isRunning: true,
                isFocused: true
            ) == .running
        )
        #expect(
            PickyComposerPolicy.composerBorderState(
                isDropTargeted: false,
                bashMode: .none,
                isRunning: false,
                isFocused: true
            ) == .focused
        )
        #expect(
            PickyComposerPolicy.composerBorderState(
                isDropTargeted: false,
                bashMode: .none,
                isRunning: false,
                isFocused: false
            ) == .rest
        )
    }

    @Test func composerReturnKeyMappingKeepsShiftReturnForNewlines() {
        #expect(PickyComposerPolicy.returnKeyAction(for: []) == .submitDefault)
        #expect(PickyComposerPolicy.returnKeyAction(for: [.option]) == .submitOptionReturn)
        #expect(PickyComposerPolicy.returnKeyAction(for: [.shift]) == .insertNewline)
        #expect(PickyComposerPolicy.returnKeyAction(for: [.shift, .option]) == .insertNewline)
    }

    @Test func optionModifierMakesTheSendButtonTargetFollowUpWhileRunning() {
        let session = makeConversationSession(status: .running)
        let defaultComposer = PickyConversationComposerView(session: session, viewModel: makeViewModel())
        let optionComposer = PickyConversationComposerView(
            session: session,
            viewModel: makeViewModel(),
            isOptionModifierPressed: true
        )

        #expect(defaultComposer.activeSubmitKind == .steer)
        #expect(optionComposer.activeSubmitKind == .followUp)
    }

    @Test func composerUpArrowMappingRestoresQueuedMessagesWithOption() {
        #expect(PickyComposerPolicy.upArrowKeyAction(for: []) == .recallPreviousMessage)
        #expect(PickyComposerPolicy.upArrowKeyAction(for: [.shift]) == .navigateAutocomplete)
        #expect(PickyComposerPolicy.upArrowKeyAction(for: [.option]) == .restoreQueue)
        #expect(PickyComposerPolicy.upArrowKeyAction(for: [.option, .shift]) == .restoreQueue)
    }

    @Test func composerDownArrowMappingRecallsNextMessageOnlyWithoutModifiers() {
        #expect(PickyComposerPolicy.downArrowKeyAction(for: []) == .recallNextMessage)
        #expect(PickyComposerPolicy.downArrowKeyAction(for: [.shift]) == .navigateAutocomplete)
        #expect(PickyComposerPolicy.downArrowKeyAction(for: [.option]) == .navigateAutocomplete)
    }

    @Test func composerHistorySkipsEmptyAndNonUserMessages() {
        let context = PickyComposerMessageContext(messages: [
            message("m-agent", kind: .agentText, text: "assistant"),
            message("m-empty", kind: .userText, text: "   \n"),
            message("m-user", kind: .userText, text: "last request")
        ])

        let step = PickyComposerHistoryNavigationPolicy.step(
            .older, in: context, draft: "", caretLocation: nil, position: nil
        )
        #expect(step?.draft == "last request")
        #expect(PickyComposerHistoryNavigationPolicy.step(
            .older,
            in: PickyComposerMessageContext(messages: [message("m-agent", kind: .agentText, text: "assistant")]),
            draft: "",
            caretLocation: nil,
            position: nil
        ) == nil)
    }

    @Test func composerHistoryWalksBackThroughEveryMessageAndStopsAtTheOldest() throws {
        let context = composerHistoryContext(["first", "second", "third"])

        let third = try #require(historyStep(.older, context, draft: "", position: nil))
        let second = try #require(historyStep(.older, context, draft: third.draft, position: third.position))
        let first = try #require(historyStep(.older, context, draft: second.draft, position: second.position))

        #expect([third.draft, second.draft, first.draft] == ["third", "second", "first"])
        #expect(historyStep(.older, context, draft: first.draft, position: first.position) == nil)
    }

    @Test func composerHistoryWalksForwardAndRestoresTheDraftPastTheNewest() throws {
        let context = composerHistoryContext(["first", "second"])
        let second = try #require(historyStep(.older, context, draft: " ", position: nil))
        let first = try #require(historyStep(.older, context, draft: second.draft, position: second.position))

        let forward = try #require(historyStep(.newer, context, draft: first.draft, position: first.position))
        #expect(forward.draft == "second")
        let restored = try #require(historyStep(.newer, context, draft: forward.draft, position: forward.position))
        #expect(restored.draft == " ")
        #expect(restored.position == nil)
        #expect(historyStep(.newer, context, draft: restored.draft, position: restored.position) == nil)
    }

    @Test func composerHistoryLeavesTypedTextAndEditedRecallsAlone() throws {
        let context = composerHistoryContext(["first", "second"])

        #expect(historyStep(.older, context, draft: "typing", position: nil) == nil)
        #expect(historyStep(.newer, context, draft: "", position: nil) == nil)

        let recalled = try #require(historyStep(.older, context, draft: "", position: nil))
        #expect(historyStep(.older, context, draft: recalled.draft + "!", position: recalled.position) == nil)
        #expect(historyStep(.newer, context, draft: recalled.draft + "!", position: recalled.position) == nil)
    }

    @Test func composerHistoryKeepsArrowKeysForCaretMovementInsideMultilineRecalls() throws {
        let context = composerHistoryContext(["older", "line one\nline two"])
        let recalled = try #require(historyStep(.older, context, draft: "", position: nil))
        let firstLineEnd = "line one".utf16.count

        #expect(PickyComposerHistoryNavigationPolicy.step(
            .older, in: context, draft: recalled.draft, caretLocation: recalled.draft.utf16.count, position: recalled.position
        ) == nil)
        #expect(PickyComposerHistoryNavigationPolicy.step(
            .older, in: context, draft: recalled.draft, caretLocation: firstLineEnd, position: recalled.position
        )?.draft == "older")
        #expect(PickyComposerHistoryNavigationPolicy.step(
            .newer, in: context, draft: recalled.draft, caretLocation: firstLineEnd, position: recalled.position
        ) == nil)
        #expect(PickyComposerHistoryNavigationPolicy.step(
            .newer, in: context, draft: recalled.draft, caretLocation: recalled.draft.utf16.count, position: recalled.position
        )?.draft == "")
    }

    private func composerHistoryContext(_ texts: [String]) -> PickyComposerMessageContext {
        PickyComposerMessageContext(messages: texts.enumerated().map { index, text in
            message("m-\(index)", kind: .userText, text: text)
        })
    }

    private func historyStep(
        _ direction: PickyComposerHistoryDirection,
        _ context: PickyComposerMessageContext,
        draft: String,
        position: PickyComposerHistoryPosition?
    ) -> PickyComposerHistoryStep? {
        PickyComposerHistoryNavigationPolicy.step(
            direction, in: context, draft: draft, caretLocation: nil, position: position
        )
    }

    @Test func composerEditorHeightReservesTwoLinesAndCapsAtFourLines() {
        #expect(PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: 0) == 48)
        #expect(PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: 49.2) == 50)
        #expect(PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: 61.2) == 62)
        #expect(PickyComposerEditorHeightPolicy.height(forMeasuredContentHeight: 120) == 78)
        #expect(PickyComposerEditorHeightPolicy.height(for: "one\ntwo\nthree\nfour") == 76)
        #expect(PickyComposerEditorHeightPolicy.height(for: "one\ntwo\nthree\nfour\nfive") == 78)
    }

    @Test func composerDroppedFilePathsAppendAsPlainDraftText() {
        #expect(PickyComposerPolicy.draftText(afterAppendingDroppedFilePaths: ["/tmp/a.png"], to: "") == "/tmp/a.png")
        #expect(PickyComposerPolicy.draftText(afterAppendingDroppedFilePaths: ["/tmp/a.png", "/tmp/b.txt"], to: "Please inspect") == "Please inspect\n/tmp/a.png\n/tmp/b.txt")
        #expect(PickyComposerPolicy.draftText(afterAppendingDroppedFilePaths: ["  /tmp/c.log  "], to: "Existing\n") == "Existing\n/tmp/c.log")
        #expect(PickyComposerPolicy.draftText(afterAppendingDroppedFilePaths: ["", "  "], to: "Existing") == "Existing")
    }

    @Test func composerSubmissionTextMergesAttachmentsAtSendTime() {
        // No attachments → submission text is just the trimmed draft.
        #expect(PickyComposerPolicy.submissionText(draft: "  hello  ", attachmentPaths: []) == "hello")
        // Draft + attachments → newline-joined paths after the draft (existing helper behavior).
        #expect(
            PickyComposerPolicy.submissionText(
                draft: "Please inspect",
                attachmentPaths: ["/tmp/a.png", "/tmp/b.txt"]
            ) == "Please inspect\n/tmp/a.png\n/tmp/b.txt"
        )
        // Attachments-only submit is allowed.
        #expect(PickyComposerPolicy.submissionText(draft: "", attachmentPaths: ["/tmp/a.png"]) == "/tmp/a.png")
        #expect(PickyComposerPolicy.submissionText(draft: "   ", attachmentPaths: ["/tmp/a.png"]) == "/tmp/a.png")
        // Empty draft + empty attachments → empty payload (caller treats as no-op).
        #expect(PickyComposerPolicy.submissionText(draft: "   ", attachmentPaths: []).isEmpty)
    }

    @Test func composerFailedSendComesBackWithoutLosingTextTypedInFlight() {
        typealias Restore = PickyComposerFailedSubmissionRestorePolicy
        // Nothing typed since the send: the failed message returns as it was.
        #expect(Restore.draft(restoring: "hello", into: "") == "hello")
        // Typed while in flight: the failed message comes first, the new text is kept.
        #expect(Restore.draft(restoring: "hello", into: "and more") == "hello\n\nand more")
        // An attachment-only send does not add a blank line.
        #expect(Restore.draft(restoring: "", into: "and more") == "and more")
        // Attachments return ahead of new ones, without duplicating a re-added file.
        #expect(
            Restore.attachmentPaths(restoring: ["/tmp/a.png", "/tmp/b.png"], into: ["/tmp/b.png", "/tmp/c.png"])
                == ["/tmp/a.png", "/tmp/b.png", "/tmp/c.png"]
        )
    }

    @Test func composerBashModeMirrorsAgentdParser() {
        // Plain text → no bash mode.
        #expect(PickyComposerPolicy.bashMode(in: "") == .none)
        #expect(PickyComposerPolicy.bashMode(in: "hello") == .none)
        #expect(PickyComposerPolicy.bashMode(in: "   hello world") == .none)

        // Bare `!` / `!!` without an actual command → still no bash mode
        // (agentd's parser treats them as regular messages).
        #expect(PickyComposerPolicy.bashMode(in: "!") == .none)
        #expect(PickyComposerPolicy.bashMode(in: "!!") == .none)
        #expect(PickyComposerPolicy.bashMode(in: "!   ") == .none)
        #expect(PickyComposerPolicy.bashMode(in: "!!   ") == .none)

        // `!` + command → visible bash. `!!` + command → private bash.
        #expect(PickyComposerPolicy.bashMode(in: "!ls") == .visible)
        #expect(PickyComposerPolicy.bashMode(in: "! ls -la") == .visible)
        #expect(PickyComposerPolicy.bashMode(in: "  ! ls\n") == .visible)
        #expect(PickyComposerPolicy.bashMode(in: "!!ls") == .private)
        #expect(PickyComposerPolicy.bashMode(in: "!! ls -la") == .private)
        #expect(PickyComposerPolicy.bashMode(in: "  !! pwd  ") == .private)
    }

    @Test func composerSubmissionTextEscapesBashPrefixWhenAttachmentsArePresent() {
        // Without attachments, the `!` prefix is preserved so agentd handles
        // it as a bash execution (this path is unchanged).
        #expect(PickyComposerPolicy.submissionText(draft: "!ls", attachmentPaths: []) == "!ls")
        #expect(PickyComposerPolicy.submissionText(draft: "!! pwd", attachmentPaths: []) == "!! pwd")

        // With attachments present, the file paths must not become part of a
        // bash command. The paths go first, so the message does not start
        // with `!` however it is trimmed on the way to agentd.
        let attached = PickyComposerPolicy.submissionText(draft: "  !ls  ", attachmentPaths: ["/tmp/a.png"])
        #expect(attached == "/tmp/a.png\n!ls")
        #expect(PickyComposerPolicy.bashMode(in: attached) == .none)
        #expect(PickyComposerPolicy.bashMode(in: "  \(attached)\n") == .none)
        #expect(
            PickyComposerPolicy.submissionText(
                draft: "!! rm -rf",
                attachmentPaths: ["/tmp/a.png", "/tmp/b.txt"]
            ) == "/tmp/a.png\n/tmp/b.txt\n!! rm -rf"
        )
        // Attachments-only (no `!` prefix) submit is unchanged.
        #expect(
            PickyComposerPolicy.submissionText(
                draft: "please look",
                attachmentPaths: ["/tmp/a.png"]
            ) == "please look\n/tmp/a.png"
        )
    }

    @Test func composerAttachmentImageDetectionMatchesCommonExtensions() {
        #expect(PickyComposerAttachment.isImagePath("/tmp/a.png"))
        #expect(PickyComposerAttachment.isImagePath("/tmp/a.JPG"))
        #expect(PickyComposerAttachment.isImagePath("/tmp/a.heic"))
        #expect(!PickyComposerAttachment.isImagePath("/tmp/a.txt"))
        #expect(!PickyComposerAttachment.isImagePath("/tmp/no-extension"))
        let attachment = PickyComposerAttachment(path: "/Users/x/Pictures/screenshot.png")
        #expect(attachment.displayName == "screenshot.png")
        #expect(attachment.isImage)
    }

    @Test func composerDropTargetPlaceholderMentionsWholeCardDrop() {
        let composer = PickyConversationComposerView(
            session: makeConversationSession(status: .running),
            viewModel: makeViewModel(),
            isFileDropTargeted: true
        )

        #expect(composer.placeholderText == L10n.t("hud.composer.placeholder.drop"))
    }

    @Test func fileDropAcceptsImageProviders() {
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            completion(Data("image".utf8), nil)
            return nil
        }

        #expect(PickyConversationFileDrop.acceptsDrop(provider))
        #expect(!PickyConversationFileDrop.acceptsFileURL(provider))
    }

    @Test func imageDropsAreCopiedToLocalTemporaryFilesBeforeInsertingPath() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let imageData = Data("picky screenshot bytes".utf8)
        let provider = NSItemProvider()
        provider.suggestedName = "Screenshot 2026-05-06 at 11.53.32 AM.png"
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            completion(imageData, nil)
            return nil
        }

        let paths = await PickyConversationFileDrop.filePaths(from: [provider], destinationDirectory: directory)

        #expect(paths.count == 1)
        let path = try #require(paths.first)
        #expect(path.hasPrefix(directory.path))
        #expect(path.contains("Screenshot 2026-05-06"))
        #expect(URL(fileURLWithPath: path).pathExtension == "png")
        #expect(FileManager.default.contents(atPath: path) == imageData)
    }

    @Test func composerDefaultSubmitKindAndPlaceholderMatchSessionStatus() {
        let viewModel = makeViewModel()

        for status in [PickySessionStatus.running, .queued, .waiting_for_input] {
            let composer = PickyConversationComposerView(session: makeConversationSession(status: status), viewModel: viewModel)
            #expect(composer.defaultSubmitKind == .steer)
            #expect(composer.optionReturnSubmitKind == .followUp)
            let placeholderKey = status == .waiting_for_input
                ? "hud.composer.placeholder.question" : "hud.composer.placeholder.steer"
            #expect(composer.placeholderText == L10n.t(placeholderKey))
        }

        for status in [PickySessionStatus.completed, .blocked] {
            let composer = PickyConversationComposerView(session: makeConversationSession(status: status), viewModel: viewModel)
            #expect(composer.defaultSubmitKind == .followUp)
            #expect(composer.optionReturnSubmitKind == .followUp)
            #expect(composer.placeholderText == L10n.t("hud.composer.placeholder.followUp"))
        }

        let cancelledComposer = PickyConversationComposerView(session: makeConversationSession(status: .cancelled), viewModel: viewModel)
        #expect(cancelledComposer.defaultSubmitKind == .steer)
        #expect(cancelledComposer.optionReturnSubmitKind == nil)
        #expect(cancelledComposer.placeholderText == L10n.t("hud.composer.placeholder.resume"))

        let failedComposer = PickyConversationComposerView(session: makeConversationSession(status: .failed), viewModel: viewModel)
        #expect(failedComposer.defaultSubmitKind == .steer)
        #expect(failedComposer.optionReturnSubmitKind == nil)
        #expect(failedComposer.placeholderText == L10n.t("hud.composer.placeholder.recovery"))
    }

    @Test func composerSubmitFailureUpdatesLastError() async throws {
        struct SendFailure: LocalizedError {
            var errorDescription: String? { "command failed" }
        }
        let client = ConversationCardFakeClient()
        client.sendError = SendFailure()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: sessionProjectionSnapshotJSON(id: "x", status: "running"))))
        try await waitForSession(viewModel, id: "x")

        await #expect(throws: SendFailure.self) {
            try await viewModel.steer(text: "test", sessionID: "x")
        }

        #expect(viewModel.lastError == "command failed")
        #expect(client.sentCommands.isEmpty)
    }

    @Test func composerSubmitSteerSendsSteerEnvelope() async throws {
        let client = ConversationCardFakeClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: sessionProjectionSnapshotJSON(id: "x", status: "running"))))
        try await waitForSession(viewModel, id: "x")

        try await viewModel.steer(text: "test", sessionID: "x")

        // Filter by intent rather than trusting `.last` so unrelated commands
        // from connection handling cannot slot in after the steer.
        let command = try #require(client.sentCommands.last { $0.type == .steer })
        #expect(command.text == "test")
        #expect(command.sessionId == "x")
    }

    @Test func composerSubmitFollowUpSendsFollowUpEnvelope() async throws {
        let client = ConversationCardFakeClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: sessionProjectionSnapshotJSON(id: "x", status: "completed"))))
        try await waitForSession(viewModel, id: "x")

        try await viewModel.followUp(text: "test", sessionID: "x")

        // Filter by intent rather than trusting `.last` so unrelated commands
        // from connection handling cannot slot in after the follow-up.
        let command = try #require(client.sentCommands.last { $0.type == .followUp })
        #expect(command.text == "test")
        #expect(command.sessionId == "x")
    }

    @Test func composerEscOnEmptyAbortsAbortableSession() async throws {
        let client = ConversationCardFakeClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())

        try await viewModel.abort(sessionID: "running-session")

        let command = try #require(client.sentCommands.last)
        #expect(command.type == .abort)
        #expect(command.sessionId == "running-session")
    }

    @Test func composerRestoresQueuedMessagesIntoDraftInQueueOrder() {
        let earlyFollowUp = PickyQueueItem(text: "follow first", enqueuedAt: baseDate.addingTimeInterval(1))
        let laterSteer = PickyQueueItem(text: "steer second", enqueuedAt: baseDate.addingTimeInterval(2))

        let restored = PickyQueuedInputDraftPolicy.draftRestoringQueuedInputs(
            draft: "existing draft",
            visibleQueue: PickyVisibleQueue(queuedSteers: [laterSteer], queuedFollowUps: [earlyFollowUp], committedUserMessages: []),
            kind: .all
        )

        #expect(restored == "existing draft\n\nfollow first\n\nsteer second")
    }

    @Test func composerQueuedMessageRestoreReturnsNilWhenQueueHasNoText() {
        let restored = PickyQueuedInputDraftPolicy.draftRestoringQueuedInputs(
            draft: "existing draft",
            visibleQueue: PickyVisibleQueue(queuedSteers: [PickyQueueItem(text: "", enqueuedAt: baseDate)], queuedFollowUps: [], committedUserMessages: []),
            kind: .all
        )

        #expect(restored == nil)
    }

    @Test func menuEnablementMatchesSessionStatus() {
        let viewModel = makeViewModel()
        let activeWithPiSession = makeConversationSession(status: .running, logs: ["pi session: /tmp/picky.pi-session"])
        let terminalWithoutPiSession = makeConversationSession(status: .completed)
        let activeMenu = PickyConversationMenu(session: activeWithPiSession, viewModel: viewModel)
        #expect(activeMenu.canCopyResumeCommand)
        #expect(activeMenu.canSyncFromPiSession)
        #expect(activeMenu.canStop)

        let noPiMenu = PickyConversationMenu(session: terminalWithoutPiSession, viewModel: viewModel)
        #expect(!noPiMenu.canCopyResumeCommand)
        #expect(!noPiMenu.canSyncFromPiSession)
        #expect(!noPiMenu.canStop)
    }

    @Test func userBubbleShowsByMainAgentLabelWhenOriginated() {
        let bubble = PickyUserBubbleView(message: message("m-main", kind: .userText, text: "delegated", originatedBy: .mainAgent))

        // The label names the role, not the user's name for the main agent, so a
        // Pickle bubble never needs the identity store.
        #expect(bubble.displayedOriginLabel == L10n.t("hud.message.fromMainAgent"))
        #expect(bubble.displayedOriginLabel?.contains("Picky") == false)
    }

    @Test func userBubbleHidesOriginLabelForPiExtensionMessages() {
        let bubble = PickyUserBubbleView(message: message("m-pi", kind: .userText, text: "from terminal", originatedBy: .piExtension))

        #expect(bubble.displayedOriginLabel == nil)
    }

    @Test func piSkillInvocationShowsSkillNameAndInstructionSuffixWhilePreservingExpansion() {
        let skillMessage = """
        <skill name="i18n-upload" location="/Users/example/.pi/skills/i18n-upload/SKILL.md">
        References are relative to /Users/example/.pi/skills/i18n-upload.

        # i18n Upload Skill

        Upload local locale changes through the Admin API.
        </skill>

        Upload the changed Korean strings now.
        """
        let bubble = PickyUserBubbleView(
            message: message("m-skill", kind: .userText, text: skillMessage, originatedBy: .piExtension)
        )

        #expect(bubble.displayedSkillName == "i18n-upload")
        #expect(bubble.displayedMarkdownPreview == "Upload the changed Korean strings now.")
        #expect(bubble.displayedMarkdown == "Upload the changed Korean strings now.")
        #expect(bubble.shouldOfferExpansion)
    }

    @Test func rawSlashSkillUserMessageRendersChipWithInstructionPreview() {
        let bubble = PickyUserBubbleView(
            message: message("m-raw-skill", kind: .userText, text: "/skill:i-have-adhd \n\n아래 리뷰 대응해줘")
        )

        #expect(bubble.displayedSkillName == "i-have-adhd")
        #expect(bubble.displayedMarkdownPreview == "아래 리뷰 대응해줘")
        #expect(bubble.shouldOfferExpansion)
    }

    @Test func rawSlashSkillWithoutInstructionRendersChipOnly() {
        let bubble = PickyUserBubbleView(message: message("m-raw-bare", kind: .userText, text: "/skill:create-pr"))

        #expect(bubble.displayedSkillName == "create-pr")
        #expect(bubble.displayedMarkdownPreview.isEmpty)
        #expect(bubble.shouldOfferExpansion)
    }

    @Test func slashSkillMentionedMidSentenceDoesNotRenderChip() {
        let bubble = PickyUserBubbleView(
            message: message("m-mention", kind: .userText, text: "이전에 /skill:create-pr 쓰던 거 기억나?")
        )

        #expect(bubble.displayedSkillName == nil)
        #expect(bubble.displayedMarkdownPreview == "이전에 /skill:create-pr 쓰던 거 기억나?")
    }

    @Test func piSkillInvocationWithoutInstructionShowsChipOnly() {
        let skillMessage = "<skill name=\"create-pr\">\nbody\n</skill>"
        let bubble = PickyUserBubbleView(
            message: message("m-skill-bare", kind: .userText, text: skillMessage, originatedBy: .piExtension)
        )

        #expect(bubble.displayedSkillName == "create-pr")
        #expect(bubble.displayedMarkdownPreview.isEmpty)
        #expect(bubble.shouldOfferExpansion)
    }

    @Test func piSkillInvocationTrimsUnicodeInstructionSuffix() {
        let skillMessage = """
        <skill name="릴리즈-노트">
        내부 skill 설명
        </skill>

          한국어 변경사항을 정리해줘 👩🏽‍💻
        """
        let bubble = PickyUserBubbleView(
            message: message("m-unicode-skill", kind: .userText, text: skillMessage, originatedBy: .piExtension)
        )

        #expect(bubble.displayedSkillName == "릴리즈-노트")
        #expect(bubble.displayedMarkdownPreview == "한국어 변경사항을 정리해줘 👩🏽‍💻")
    }

    @Test func malformedPiSkillInvocationKeepsOriginalMessagePreview() {
        let malformed = "<skill name=\"i18n-upload\">\nmissing closing marker"
        let bubble = PickyUserBubbleView(
            message: message("m-malformed-skill", kind: .userText, text: malformed, originatedBy: .piExtension)
        )

        #expect(bubble.displayedSkillName == nil)
        #expect(bubble.displayedMarkdownPreview == malformed)
        #expect(!bubble.shouldOfferExpansion)
    }

    @Test func activeToolRowShowsProjectSkillNameInsteadOfManifestFilename() {
        let row = PickyToolCallInlineRow(
            tool: PickyToolActivity(
                toolCallId: "read-skill",
                name: "read",
                status: "running",
                argsPreview: #"{"path":".agents/skills/picky-design-guide/SKILL.md"}"#
            ),
            onTap: {}
        )

        #expect(row.displayedToolName == "skill")
        #expect(row.displayedDetail == "picky-design-guide")
    }

    @Test func activeBashRowPrefersTitleOverCommand() {
        let row = PickyToolCallInlineRow(
            tool: PickyToolActivity(
                toolCallId: "bash-titled",
                name: "bash",
                status: "running",
                argsPreview: #"{"command":"pnpm test --run","title":"에이전트 테스트 실행"}"#
            ),
            onTap: {}
        )

        #expect(row.displayedDetail == "에이전트 테스트 실행")
    }

    @Test func activeBashRowFallsBackToCommandWithoutTitle() {
        let row = PickyToolCallInlineRow(
            tool: PickyToolActivity(
                toolCallId: "bash-untitled",
                name: "bash",
                status: "running",
                argsPreview: #"{"command":"pnpm test --run"}"#
            ),
            onTap: {}
        )

        #expect(row.displayedDetail == "pnpm test --run")
    }

    @Test func ordinaryPiExtensionMessageKeepsItsOriginalPreview() {
        let bubble = PickyUserBubbleView(
            message: message("m-pi-note", kind: .userText, text: "custom extension note", originatedBy: .piExtension)
        )

        #expect(bubble.displayedMarkdownPreview == "custom extension note")
        #expect(!bubble.shouldOfferExpansion)
    }

    @Test func screenContextDetailsShowTwoLinesOfALongSelectionAndSkipEmptyFields() {
        let attachment = PickyScreenContextAttachment(
            screenshots: [.init(path: "/tmp/a.jpg", widthInPixels: 1920, heightInPixels: 1200, isCursorScreen: true)],
            appName: "Safari",
            windowTitle: "   ",
            selectedText: String(repeating: "긴 선택 ", count: 300)
        )

        let rows = PickyScreenContextDetailsPresentation.rows(for: attachment)

        #expect(rows.map(\.label) == [
            L10n.t("hud.screenContext.details.app"),
            L10n.t("hud.screenContext.details.selection"),
            L10n.t("hud.screenContext.details.screens"),
        ])
        #expect(rows.first { $0.label == L10n.t("hud.screenContext.details.selection") }?.lineLimit == 2)
        #expect(rows.last?.value == "\(L10n.t("hud.screenContext.details.screen.cursor")) 1920×1200")
    }

    @Test func userBubblePreviewUsesSameLineAndCharacterLimitsAsAgentResponses() {
        let eightLines = (1...8).map { "line \($0)" }.joined(separator: "\n")
        let nineLines = eightLines + "\nline 9"
        let exactCharacters = String(repeating: "가", count: 500)
        let longCharacters = exactCharacters + "나다라"

        let multilineBubble = PickyUserBubbleView(message: message("m-user-lines", kind: .userText, text: nineLines))
        let longBubble = PickyUserBubbleView(message: message("m-user-chars", kind: .userText, text: longCharacters, originatedBy: .mainAgent))

        #expect(multilineBubble.displayedMarkdownPreview == eightLines + "...")
        #expect(longBubble.displayedMarkdownPreview == exactCharacters + "...")
    }

    @Test func latestTurnAgentSegmentsShowFullMarkdownWhileOnlyNewestOwnsShortcutState() {
        let eightLines = (1...8).map { "A longer response line \($0)" }.joined(separator: "\n")
        let nineLines = eightLines + "\nline 9"
        let agentMessage = message("m-agent", kind: .agentText, text: nineLines)

        let olderBubble = PickyAgentBubbleView(message: agentMessage, onOpenAsReport: {})
        let latestTurnSegment = PickyAgentBubbleView(
            message: agentMessage,
            onOpenAsReport: {},
            rendersFullResponse: true
        )
        let latestBubble = PickyAgentBubbleView(
            message: agentMessage,
            onOpenAsReport: {},
            isLatestAgentResponse: true,
            isLatestResponseShortcutHintVisible: true
        )

        #expect(olderBubble.displayedMarkdown == nineLines)
        #expect(olderBubble.shouldOfferReport)
        #expect(latestTurnSegment.displayedMarkdown == nineLines)
        #expect(!latestTurnSegment.isLatestResponseShortcutHintVisible)
        #expect(latestTurnSegment.shouldOfferReport)
        #expect(latestBubble.displayedMarkdown == nineLines)
        #expect(latestBubble.isLatestResponseShortcutHintVisible)
        #expect(latestBubble.shouldOfferReport)
    }

    @Test(arguments: [0, 149, 150, 151])
    func everyAgentBubbleOffersReportFrom150Characters(characterCount: Int) {
        let text = String(repeating: "가", count: characterCount)
        let agentMessage = message("m-agent", kind: .agentText, text: text)
        let expected = characterCount >= 150
        let olderBubble = PickyAgentBubbleView(message: agentMessage, onOpenAsReport: {})
        let intermediateBubble = PickyAgentBubbleView(
            message: agentMessage, onOpenAsReport: {}, rendersFullResponse: true
        )
        let latestBubble = PickyAgentBubbleView(
            message: agentMessage, onOpenAsReport: {}, isLatestAgentResponse: true
        )

        #expect(olderBubble.shouldOfferReport == expected)
        #expect(intermediateBubble.shouldOfferReport == expected)
        #expect(latestBubble.shouldOfferReport == expected)
    }

    @Test func agentBubblesNeverFoldLongText() {
        // Only user bubbles fold long text behind show-more. LLM replies,
        // older or latest, and system text always render in full.
        let longText = (1...200).map { "line \($0)" }.joined(separator: "\n")

        let olderBubble = PickyAgentBubbleView(message: message("m-older", kind: .agentText, text: longText))
        let latestBubble = PickyAgentBubbleView(
            message: message("m-latest", kind: .agentText, text: longText),
            isLatestAgentResponse: true
        )
        let systemBubble = PickyAgentBubbleView(message: message("m-system", kind: .system, text: longText))

        #expect(olderBubble.displayedMarkdown == longText)
        #expect(latestBubble.displayedMarkdown == longText)
        #expect(systemBubble.displayedMarkdown == longText)
    }

    @Test func latestTurnVisibilityPolicyExpandsEveryAgentSegmentOnlyInLatestTurn() {
        let agentMessage = message("m-agent", kind: .agentText, text: "answer")
        let thinkingMessage = message("m-thinking", kind: .agentThinking, text: "reasoning")

        #expect(PickyAgentResponseVisibilityPolicy.rendersFullResponse(
            message: agentMessage,
            isLatestTurn: true,
            isLatestAgentResponse: false
        ))
        #expect(!PickyAgentResponseVisibilityPolicy.rendersFullResponse(
            message: agentMessage,
            isLatestTurn: false,
            isLatestAgentResponse: false
        ))
        #expect(!PickyAgentResponseVisibilityPolicy.rendersFullResponse(
            message: thinkingMessage,
            isLatestTurn: true,
            isLatestAgentResponse: false
        ))
    }

    // MARK: - PR11 regression: per-turn agent_activity snapshot

    @Test func multipleTurnsRenderSeparateActivitySnapshots() {
        let snap1 = PickyActivitySummary(edit: 1, bash: 0, thinking: 2, other: 0)
        let snap2 = PickyActivitySummary(edit: 0, bash: 3, thinking: 1, other: 0)
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u1", kind: .userText, text: "first task"),
                message("a1-act", kind: .agentActivity, activitySnapshot: snap1),
                message("a1", kind: .agentText, text: "first reply"),
                message("u2", kind: .userText, text: "second task"),
                message("a2-act", kind: .agentActivity, activitySnapshot: snap2),
                message("a2", kind: .agentText, text: "second reply")
            ],
            activitySummary: PickyActivitySummary(edit: 1, bash: 3, thinking: 3, other: 0)
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 2)
        #expect(snapshot.showsActivitySummary)
    }

    @Test func zeroCountActivitySnapshotIsHidden() {
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u", kind: .userText, text: "hello"),
                message("a-act", kind: .agentActivity, activitySnapshot: .zero),
                message("a", kind: .agentText, text: "hi")
            ]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 0, "zero-count snapshot should not render a visible activity strip")
        #expect(!snapshot.showsActivitySummary, "zero-count snapshot should not surface in UI")
    }

    @Test func activitySummaryOmitsTodoAndKeepsConcreteToolCategories() {
        let summary = PickyActivitySummary(
            edit: 3,
            other: 5,
            read: 2,
            todo: 4,
            subagent: 6
        )
        let items = summary.visibleToolCallItems

        #expect(items.map(\.id) == ["read", "edit", "subagent", "other"])
        #expect(items.map(\.count) == [2, 3, 6, 5])
        #expect(summary.totalToolCalls == 16)
    }

    @Test func activitySummaryDurationOmitsZeroParts() {
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(PickyActivityDurationFormat.completionText(seconds: 0) == "즉시 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 5) == "즉시 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 6) == "6초 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 59) == "59초 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 60) == "1분 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 125) == "2분 5초 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 1_140) == "19분 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 3_600) == "1시간 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 3_605) == "1시간 5초 동안 완료")
            #expect(PickyActivityDurationFormat.completionText(seconds: 3_725) == "1시간 2분 5초 동안 완료")
        }
    }

    @Test func activitySnapshotWithOnlyTodoIsHidden() {
        let session = makeConversationSession(
            status: .completed,
            messages: [
                message("u", kind: .userText, text: "hello"),
                message("a-act", kind: .agentActivity, activitySnapshot: PickyActivitySummary(todo: 4)),
                message("a", kind: .agentText, text: "done")
            ]
        )
        let snapshot = PickyConversationListView(
            session: session,
            viewModel: makeViewModel()
        ).renderSnapshot

        #expect(snapshot.activitySummaryCount == 0)
        #expect(!snapshot.showsActivitySummary)
    }

    @Test func activitySnapshotWithOnlyThinkingIsHidden() {
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u", kind: .userText, text: "hello"),
                message("a-act", kind: .agentActivity, activitySnapshot: PickyActivitySummary(thinking: 2)),
                message("a", kind: .agentText, text: "hi")
            ]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 0)
        #expect(!snapshot.showsActivitySummary)
    }

    // MARK: - Last turn-only visibility (View as TUI)

    @Test func bottomScrollTriggerChangesForNewUserVisibleContent() {
        let viewModel = makeViewModel()
        let baseSession = makeConversationSession(
            status: .running,
            messages: [message("u1", kind: .userText, text: "first")]
        )
        let baseTrigger = PickyConversationListView(session: baseSession, viewModel: viewModel).bottomScrollTrigger

        let newMessageSession = makeConversationSession(
            status: .running,
            messages: [
                message("u1", kind: .userText, text: "first"),
                message("u2", kind: .userText, text: "second")
            ]
        )
        #expect(PickyConversationListView(session: newMessageSession, viewModel: viewModel).bottomScrollTrigger != baseTrigger)

        let queuedFollowUpSession = makeConversationSession(
            status: .running,
            messages: baseSession.messages,
            queuedFollowUps: [queueItem("queued follow-up")]
        )
        #expect(PickyConversationListView(session: queuedFollowUpSession, viewModel: viewModel).bottomScrollTrigger != baseTrigger)

        let queuedSteerSession = makeConversationSession(
            status: .running,
            messages: baseSession.messages,
            queuedSteers: [queueItem("queued steer")]
        )
        #expect(PickyConversationListView(session: queuedSteerSession, viewModel: viewModel).bottomScrollTrigger != baseTrigger)

        var localRequestSession = baseSession
        localRequestSession.lastRequestAt = baseDate.addingTimeInterval(1)
        #expect(PickyConversationListView(session: localRequestSession, viewModel: viewModel).bottomScrollTrigger != baseTrigger)

        let request = extensionUiRequest()
        let pendingQuestionSession = makeConversationSession(
            status: .waiting_for_input,
            messages: [message("u1", kind: .userText, text: "first"), message("q1", kind: .agentQuestion, question: request)],
            pendingExtensionUiRequest: request
        )
        let answeredQuestionSession = makeConversationSession(
            status: .running,
            messages: pendingQuestionSession.messages
        )
        #expect(PickyConversationListView(session: pendingQuestionSession, viewModel: viewModel).bottomScrollTrigger != PickyConversationListView(session: answeredQuestionSession, viewModel: viewModel).bottomScrollTrigger)
    }

    @Test func todoProgressRepinsOnlyWhenOverlayVisibilityChanges() {
        let viewModel = makeViewModel()
        var first = makeConversationSession(status: .running, messages: [message("u1", kind: .userText, text: "first")])
        first.todoState = PickyTodoState(
            tasks: [PickyTodoTask(id: "todo-1", content: "Implement HUD", status: .inProgress)],
            updatedAt: Date(timeIntervalSince1970: 1_800_000_000)
        )
        var updated = first
        updated.todoState = PickyTodoState(
            tasks: [PickyTodoTask(id: "todo-1", content: "Implement HUD", status: .completed)],
            updatedAt: Date(timeIntervalSince1970: 1_800_000_010)
        )

        let firstTrigger = PickyConversationListView(
            session: first,
            viewModel: viewModel,
            hasProgressOverlay: true
        ).bottomScrollTrigger
        let updatedTrigger = PickyConversationListView(
            session: updated,
            viewModel: viewModel,
            hasProgressOverlay: true
        ).bottomScrollTrigger
        let clearedTrigger = PickyConversationListView(
            session: updated,
            viewModel: viewModel,
            hasProgressOverlay: false
        ).bottomScrollTrigger

        #expect(firstTrigger == updatedTrigger)
        #expect(firstTrigger != clearedTrigger)
    }

    @Test func questionCollapseScrollPolicyRepinsOnlyWhenActiveQuestionCloses() {
        let open = PickyConversationBottomScrollTrigger(
            latestMessageID: "q1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: "request-1"
        )
        let closed = PickyConversationBottomScrollTrigger(
            latestMessageID: "q1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )
        let opened = PickyConversationBottomScrollTrigger(
            latestMessageID: "q1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: "request-2"
        )

        #expect(PickyConversationScrollPolicy.shouldRepinAfterQuestionCollapse(from: open, to: closed))
        #expect(PickyConversationScrollPolicy.shouldAutoScroll(from: open, to: closed, isPinnedToBottom: false))
        #expect(!PickyConversationScrollPolicy.shouldRepinAfterQuestionCollapse(from: closed, to: opened))
        #expect(!PickyConversationScrollPolicy.shouldRepinAfterQuestionCollapse(from: open, to: opened))
    }

    @Test func conversationScrollPolicyKeepsUnpinnedRemoteMessagesInPlace() {
        let current = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )
        let remoteMessage = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-2",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )

        #expect(PickyConversationScrollPolicy.shouldAutoScroll(from: current, to: remoteMessage, isPinnedToBottom: true))
        #expect(!PickyConversationScrollPolicy.shouldAutoScroll(from: current, to: remoteMessage, isPinnedToBottom: false))
    }

    @Test func conversationScrollPolicyReturnsUnpinnedUsersToTheirOwnSubmission() {
        let current = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )
        let localSubmission = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: baseDate,
            pendingExtensionUiRequestID: nil
        )

        #expect(PickyConversationScrollPolicy.shouldAutoScroll(from: current, to: localSubmission, isPinnedToBottom: true))
        #expect(PickyConversationScrollPolicy.shouldAutoScroll(from: current, to: localSubmission, isPinnedToBottom: false))
    }

    @Test func conversationScrollPolicyPinsSessionSwitches() {
        let initialTrigger = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )

        #expect(PickyConversationScrollPolicy.shouldAutoScroll(from: nil, to: initialTrigger, isPinnedToBottom: true))
        #expect(PickyConversationScrollPolicy.shouldAutoScroll(from: nil, to: initialTrigger, isPinnedToBottom: false))
    }

    /// Sending from an idle Pickle adds the user bubble, then the running
    /// presence row arrives without a scroll trigger. That growth must keep a
    /// pinned reader pinned; reporting "unpinned" flashed the "running below"
    /// pill above the transcript and shifted the whole list for a moment.
    @Test func conversationScrollPolicyFollowsGrowthUnderAPinnedReader() {
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: false, contentTopShift: 0
        ) == .followGrowth)
        // A reader scrolling up moves the content top as well: that unpins.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: false, contentTopShift: 120
        ) == .unpinned)
        // Without a recorded pinned position there is nothing to compare against.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: false, contentTopShift: nil
        ) == .unpinned)
        // A reader who already scrolled away is not dragged back by growth.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: false, isAwaitingProgrammaticPin: false, contentTopShift: 0
        ) == .unpinned)
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: true, contentTopShift: 0
        ) == .unchanged)
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: true, wasPinned: false, isAwaitingProgrammaticPin: false, contentTopShift: 300
        ) == .pinned)
    }

    /// After sending, the list scrolls to the end with an animation, and the
    /// journaled message or a thinking row can land before it finishes. The
    /// content top then moved by the list's own scroll, not the reader's; that
    /// frame unpinned and flashed "running below" until the scroll arrived.
    @Test func conversationScrollPolicyKeepsFollowingWhileItsOwnScrollSettles() {
        let requested = Date(timeIntervalSinceReferenceDate: 1_000)
        let settling = PickyConversationScrollPolicy.isSettlingProgrammaticScroll(
            requestedAt: requested, isUserScrolling: false, lastUserScrollEndedAt: nil,
            now: requested.addingTimeInterval(0.1)
        )
        #expect(settling)
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: false, contentTopShift: 14,
            isSettlingProgrammaticScroll: settling
        ) == .followGrowth)
        // A reader who left before the scroll was requested stays where they are.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: false, isAwaitingProgrammaticPin: false, contentTopShift: 14,
            isSettlingProgrammaticScroll: settling
        ) == .unpinned)
        // The reader scrolling takes over from the list's scroll.
        #expect(!PickyConversationScrollPolicy.isSettlingProgrammaticScroll(
            requestedAt: requested, isUserScrolling: true, lastUserScrollEndedAt: nil,
            now: requested.addingTimeInterval(0.1)
        ))
        #expect(!PickyConversationScrollPolicy.isSettlingProgrammaticScroll(
            requestedAt: requested, isUserScrolling: false,
            lastUserScrollEndedAt: requested.addingTimeInterval(0.05),
            now: requested.addingTimeInterval(0.1)
        ))
        // Once the scroll has had time to land, a moved top is the reader again.
        #expect(!PickyConversationScrollPolicy.isSettlingProgrammaticScroll(
            requestedAt: requested, isUserScrolling: false, lastUserScrollEndedAt: nil,
            now: requested.addingTimeInterval(1)
        ))
    }

    /// Following a new message stops once its first line reaches the viewport
    /// top, even mid-scroll, and never re-engages for a reader who left.
    @Test func conversationScrollPolicyStopsFollowingAtTheReadingAnchor() {
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: true,
            contentTopShift: 400, readingAnchorTopY: 0.5
        ) == .reachedReadingAnchor)
        // Still below the top: the reply fits so far, keep following it.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: true, isAwaitingProgrammaticPin: false,
            contentTopShift: 0, readingAnchorTopY: 120
        ) == .followGrowth)
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: false, isAwaitingProgrammaticPin: false,
            contentTopShift: 0, readingAnchorTopY: 0
        ) == .unpinned)
        // A reopened card starts at the end, above an unread long reply: an
        // end already in view is not where the scroll was headed.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: true, wasPinned: true, isAwaitingProgrammaticPin: true,
            contentTopShift: 0, hasReadingAnchor: true, readingAnchorTopY: -3_000
        ) == .unchanged)
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: true, wasPinned: true, isAwaitingProgrammaticPin: true,
            contentTopShift: 0, hasReadingAnchor: true, readingAnchorTopY: 40
        ) == .pinned)
        // Holding: the reply keeps growing below while its top stays put.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: false, isAwaitingProgrammaticPin: false,
            contentTopShift: 0, readingAnchorTopY: 0, isHoldingAtReadingAnchor: true
        ) == .unchanged)
        // The reader scrolling either way moves the anchor and ends the hold.
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: false, isAwaitingProgrammaticPin: false,
            contentTopShift: 60, readingAnchorTopY: 60, isHoldingAtReadingAnchor: true
        ) == .unpinned)
        #expect(PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: false, wasPinned: false, isAwaitingProgrammaticPin: false,
            contentTopShift: -60, readingAnchorTopY: -60, isHoldingAtReadingAnchor: true
        ) == .unpinned)

        // Scrolling down past the anchor's start retires it; an unmeasured new
        // anchor survives until its row lays out.
        #expect(PickyConversationScrollPolicy.keepsReadingAnchorWhilePinned(anchorTopY: 40))
        #expect(PickyConversationScrollPolicy.keepsReadingAnchorWhilePinned(anchorTopY: nil))
        #expect(!PickyConversationScrollPolicy.keepsReadingAnchorWhilePinned(anchorTopY: -200))

        // "Jump to latest" never pulls the reader back above unread content
        // they already scrolled into.
        #expect(PickyConversationScrollPolicy.jumpToLatestAnchorID(unreadAnchorID: "a2", unreadAnchorTopY: 300) == "a2")
        #expect(PickyConversationScrollPolicy.jumpToLatestAnchorID(unreadAnchorID: "a2", unreadAnchorTopY: nil) == "a2")
        #expect(PickyConversationScrollPolicy.jumpToLatestAnchorID(unreadAnchorID: "a2", unreadAnchorTopY: -80) == nil)
        #expect(PickyConversationScrollPolicy.jumpToLatestAnchorID(unreadAnchorID: nil, unreadAnchorTopY: nil) == nil)
    }

    @Test func conversationScrollPolicyAnchorsOnTheNewestReadableMessage() {
        let messages = [
            message("u1", kind: .userText, text: "Question"),
            message("a1", kind: .agentText, text: "Seen"),
            message("a2", kind: .agentText, text: "Progress note"),
            message("thinking", kind: .agentThinking, text: "hmm"),
            message("a3", kind: .agentText, text: "Final reply"),
        ]
        // A turn's progress notes come before its reply; reading resumes at the reply.
        #expect(PickyConversationScrollPolicy.lastReadableMessageID(in: messages, after: "a1") == "a3")
        // The tool summary that closes a turn is not the reply.
        let withActivity = messages + [message("act", kind: .agentActivity, activitySnapshot: PickyActivitySummary(bash: 2))]
        #expect(PickyConversationScrollPolicy.lastReadableMessageID(in: withActivity, after: "a1") == "a3")
        #expect(PickyConversationScrollPolicy.lastReadableMessageID(in: withActivity, after: "a3") == "act")
        // The user's own request is never the place reading resumes.
        let afterRequest = messages + [
            message("u2", kind: .userText, text: String(repeating: "pasted\n", count: 100)),
        ]
        #expect(PickyConversationScrollPolicy.lastReadableMessageID(in: afterRequest, after: "a3") == nil)
        #expect(PickyConversationScrollPolicy.lastReadableMessageID(in: messages, after: "a3") == nil)
        #expect(PickyConversationScrollPolicy.lastReadableMessageID(in: messages, after: nil) == nil)
        // A thinking row is never the reference point; it disappears at commit.
        #expect(PickyConversationScrollPolicy.lastDurableMessageID(in: messages + [
            message("thinking-tail", kind: .agentThinking, text: "hmm"),
        ]) == "a3")
        // Reopening: no stored position, or one a rewind removed, opens at the end.
        #expect(PickyConversationScrollPolicy.openingReadingAnchorID(in: messages, lastReadMessageID: "a1") == "a3")
        #expect(PickyConversationScrollPolicy.openingReadingAnchorID(in: messages, lastReadMessageID: nil) == nil)
        #expect(PickyConversationScrollPolicy.openingReadingAnchorID(in: messages, lastReadMessageID: "rewound") == nil)
    }

    @Test func arrivingMessagesMoveTheListOnlyAfterTwentyQuietSeconds() {
        let now = Date(timeIntervalSince1970: 1_000)
        #expect(PickyConversationScrollPolicy.followsArrivingMessage(
            isUserScrolling: false, lastUserScrollEndedAt: nil, now: now))
        #expect(PickyConversationScrollPolicy.followsArrivingMessage(
            isUserScrolling: false, lastUserScrollEndedAt: now.addingTimeInterval(-20), now: now))
        #expect(!PickyConversationScrollPolicy.followsArrivingMessage(
            isUserScrolling: false, lastUserScrollEndedAt: now.addingTimeInterval(-19), now: now))
        #expect(!PickyConversationScrollPolicy.followsArrivingMessage(
            isUserScrolling: true, lastUserScrollEndedAt: nil, now: now))
    }

    @Test func conversationScrollPolicyTreatsOnlyNearViewportBottomAsPinned() {
        let viewportHeight: CGFloat = 320
        let threshold = PickyConversationScrollPolicy.bottomPinThreshold

        #expect(PickyConversationScrollPolicy.isBottomAnchorPinned(
            maxY: viewportHeight + threshold,
            viewportHeight: viewportHeight
        ))
        #expect(!PickyConversationScrollPolicy.isBottomAnchorPinned(
            maxY: viewportHeight + threshold + 0.1,
            viewportHeight: viewportHeight
        ))
    }

    @Test func conversationScrollPolicyReportsInitialReadyOnlyForFirstCompletedProgrammaticPin() {
        #expect(PickyConversationScrollPolicy.shouldReportInitialBottomPinReady(
            completedProgrammaticBottomPin: true,
            hasReported: false
        ))
        #expect(!PickyConversationScrollPolicy.shouldReportInitialBottomPinReady(
            completedProgrammaticBottomPin: false,
            hasReported: false
        ))
        #expect(!PickyConversationScrollPolicy.shouldReportInitialBottomPinReady(
            completedProgrammaticBottomPin: true,
            hasReported: true
        ))
    }

    @Test func conversationScrollPolicyShowsAndHidesJumpToLatestForUnreadRemoteContent() {
        let current = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-1",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )
        let remoteMessage = PickyConversationBottomScrollTrigger(
            latestMessageID: "message-2",
            queuedSteers: [],
            queuedFollowUps: [],
            steeringMode: .oneAtATime,
            followUpMode: .oneAtATime,
            lastRequestAt: nil,
            pendingExtensionUiRequestID: nil
        )

        #expect(PickyConversationScrollPolicy.shouldMarkContentUnread(from: current, to: remoteMessage, isPinnedToBottom: false))
        #expect(!PickyConversationScrollPolicy.shouldMarkContentUnread(from: current, to: remoteMessage, isPinnedToBottom: true))
        func action(pinned: Bool = false, holding: Bool = false, unread: Bool = false, running: Bool = false)
            -> PickyConversationScrollPolicy.LatestAction {
            PickyConversationScrollPolicy.latestAction(
                isPinnedToBottom: pinned,
                isHoldingAtReadingAnchor: holding,
                hasUnreadContent: unread,
                isRunning: running
            )
        }
        #expect(action(unread: true) == .latest)
        #expect(action(pinned: true, unread: true, running: true) == .hidden)
        #expect(action() == .hidden)
        // A reader who scrolled away hears that work continues below.
        #expect(action(running: true) == .runningBelow)
        #expect(action(unread: true, running: true) == .runningBelow)
        // Holding at the newest reply's first line is not "away".
        #expect(action(holding: true, running: true) == .hidden)
        #expect(action(holding: true, unread: true, running: true) == .runningBelow)
        #expect(action(holding: true, unread: true) == .latest)
    }

    @Test func visibleMessagesContainsLastTwoUserTurnsOnward() {
        // With exactly two user turns, both turns (and everything after) stay
        // visible — nothing gets pushed into "View as TUI".
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u1", kind: .userText, text: "first"),
                message("a1", kind: .agentText, text: "reply 1"),
                message("u2", kind: .userText, text: "second"),
                message("a2-act", kind: .agentActivity, activitySnapshot: PickyActivitySummary(edit: 0, bash: 1, thinking: 0, other: 0)),
                message("a2", kind: .agentText, text: "reply 2")
            ]
        )
        let viewModel = makeViewModel()
        let list = PickyConversationListView(session: session, viewModel: viewModel)

        #expect(list.visibleMessages.map(\.id) == ["u1", "a1", "u2", "a2-act", "a2"])
        #expect(list.hiddenHistoryCount == 0)
    }

    @Test func visibleMessagesShowsLastFiveUserTurnsWhenMoreExist() {
        // With more than five user turns, only the last five turns (from the
        // fifth-to-last user_text to the end of the message list) stay visible.
        // Earlier turns load in steps via the "load earlier turns" pill.
        let session = makeConversationSession(
            status: .running,
            messages: turnMessages(count: 17)
        )
        let viewModel = makeViewModel()
        let list = PickyConversationListView(session: session, viewModel: viewModel)

        #expect(list.visibleMessages.first?.id == "u13")
        #expect(list.visibleMessages.count == 10)
        #expect(list.hiddenHistoryCount == 24)
    }

    @Test func historyWindowPolicyDefaultsToBaseWindow() {
        let messages = turnMessages(count: 20)

        let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: nil)

        #expect(start.map { messages[$0].id } == "u16")
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: nil) == 15)
    }

    @Test func historyWindowPolicyShowsEverythingAtOrBelowBaseTurnCount() {
        let messages = turnMessages(count: 5)

        #expect(PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: nil) == nil)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: nil) == 0)
    }

    @Test func topMarkerAppearsOnlyOnceTheWindowCanHideTurns() {
        func shows(_ messages: [PickySessionMessage], anchor: String? = nil) -> Bool {
            let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: anchor)
            return PickyConversationHistoryWindowPolicy.showsTopMarker(
                hiddenTurns: PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: anchor),
                visibleMessages: start.map { Array(messages[$0...]) } ?? messages
            )
        }

        // A fresh conversation starts at its first message: no marker row.
        #expect(!shows(turnMessages(count: 1)))
        #expect(!shows(turnMessages(count: 4)))
        #expect(shows(turnMessages(count: 5)))

        // Hidden turns keep the load-earlier pill reachable, and loading all
        // of them keeps the row, so the swap never moves the list.
        let long = turnMessages(count: 8)
        #expect(shows(long))
        let expanded = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(messages: long, expandedAnchorID: nil)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: long, expandedAnchorID: expanded) == 0)
        #expect(shows(long, anchor: expanded))
    }

    @Test func historyWindowPolicyLoadsOlderTurnsInStepsAndClampsAtStart() {
        let messages = turnMessages(count: 13)

        // Base window starts at u9; first load steps back five turns to u4.
        let firstAnchor = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(messages: messages, expandedAnchorID: nil)
        #expect(firstAnchor == "u4")
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: firstAnchor) == 3)

        // Second load clamps at the very first turn and reveals everything.
        let secondAnchor = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(messages: messages, expandedAnchorID: firstAnchor)
        #expect(secondAnchor == "u1")
        #expect(PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: secondAnchor) == nil)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: secondAnchor) == 0)
    }

    @Test func historyWindowPolicyPreservesExpandedHistoryWhenNewTurnsArrive() {
        var messages = turnMessages(count: 30)
        let anchor = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(messages: messages, expandedAnchorID: nil)
        #expect(anchor == "u21")

        // Streaming five more turns must not slide the expanded window forward.
        messages += turnMessages(count: 5, startingAt: 31)

        let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: anchor)
        #expect(start.map { messages[$0].id } == "u21")
    }

    @Test func historyWindowPinnedAtOpenDoesNotTrimWhenNewTurnsArrive() {
        // Opened with five turns: everything is visible. A sixth turn sent while
        // the card stays open must not hide u1 (that shifted every row up).
        var messages = turnMessages(count: 5)
        let openAnchor = PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: nil)
        messages += turnMessages(count: 1, startingAt: 6)
        let anchor = PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: openAnchor)

        #expect(PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: anchor) == nil)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: anchor) == 0)

        // Reopening (no carried anchor) trims back to the default window.
        let reopenAnchor = PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: nil)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: reopenAnchor) == 1)
    }

    @Test func historyWindowPinnedAtOpenKeepsHiddenCountWhenNewTurnsArrive() {
        var messages = turnMessages(count: 70)
        let openAnchor = PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: nil)
        #expect(openAnchor == "u66")

        messages += turnMessages(count: 3, startingAt: 71)
        let anchor = PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: openAnchor)

        #expect(anchor == "u66")
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: anchor) == 65)
    }

    @Test func historyWindowPinRecoversFromVanishedAnchor() {
        // Compaction can rewrite ids; a stale anchor re-pins to the default window.
        let messages = turnMessages(count: 20)

        #expect(PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: "missing-id") == "u16")
        #expect(PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: [], currentAnchorID: nil) == nil)
    }

    @Test func historyWindowPolicyFallsBackToBaseWindowForUnknownAnchor() {
        let messages = turnMessages(count: 20)

        let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: "missing-id")

        #expect(start.map { messages[$0].id } == "u16")
    }

    @Test func historyWindowHidesLongRequestsEvenWithinFiveTurns() {
        // 2026-11-29: a dynamic-workflow Pickle with five requests of 213, 201,
        // 74, 4, and 3 messages rendered all 495 rows and offered nothing to fold.
        let messages = sizedTurnMessages([213, 201, 74, 4, 3])
        let list = PickyConversationListView(
            session: makeConversationSession(status: .completed, messages: messages),
            viewModel: makeViewModel()
        )

        #expect(list.visibleMessages.first?.id == "u3")
        #expect(list.visibleMessages.count == 81)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: nil) == 2)

        // Each load reveals at most 150 messages; a request longer than that
        // comes back in slices, and the whole conversation is reachable.
        var anchor: String?
        var loads: [PickyConversationHistoryWindowPolicy.LoadMore] = []
        while let load = PickyConversationHistoryWindowPolicy.nextLoad(messages: messages, expandedAnchorID: anchor) {
            loads.append(load)
            anchor = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(messages: messages, expandedAnchorID: anchor)
        }
        #expect(loads == [.messages(count: 150), .messages(count: 51), .messages(count: 150), .messages(count: 63)])
        #expect(PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: anchor) == nil)
    }

    @Test func historyWindowCutsInsideOnlyANewestTurnLongerThanTheBudget() {
        let messages = sizedTurnMessages([400])

        let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: nil)
        #expect(start == 250)
        #expect(PickyConversationHistoryWindowPolicy.hiddenTurnCount(messages: messages, expandedAnchorID: nil) == 1)
        #expect(PickyConversationHistoryWindowPolicy.nextLoad(messages: messages, expandedAnchorID: nil) == .messages(count: 150))

        // The cut anchor holds while the request keeps streaming.
        let openAnchor = PickyConversationHistoryWindowPolicy.pinnedAnchorID(messages: messages, currentAnchorID: nil)
        let grown = messages + (0..<30).map { message("late-\($0)", kind: .agentText, text: "more") }
        #expect(PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: grown, expandedAnchorID: openAnchor) == 250)
    }

    @Test func historyWindowStopsAtWholeTurnsWhenTheBudgetRunsOut() {
        // Eight requests of 40 messages: three fit in 150, the fourth would not.
        let messages = sizedTurnMessages(Array(repeating: 40, count: 8))

        let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(messages: messages, expandedAnchorID: nil)
        #expect(start.map { messages[$0].id } == "u6")
        #expect(PickyConversationHistoryWindowPolicy.nextLoad(messages: messages, expandedAnchorID: nil) == .turns(count: 3, hidden: 5))

        let anchor = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(messages: messages, expandedAnchorID: nil)
        #expect(anchor == "u3")
        #expect(PickyConversationHistoryWindowPolicy.nextLoad(messages: messages, expandedAnchorID: anchor) == .turns(count: 2, hidden: 2))
    }

    @Test func visibleMessagesShowsAllWhenNoUserTextExists() {
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("a1", kind: .agentText, text: "hello"),
                message("a2", kind: .agentThinking, text: "thinking")
            ]
        )
        let viewModel = makeViewModel()
        let list = PickyConversationListView(session: session, viewModel: viewModel)

        #expect(list.visibleMessages.count == 2)
        #expect(list.hiddenHistoryCount == 0)
    }

    @Test func hiddenHistoryCountIsZeroWhenOnlyOneTurnExists() {
        let session = makeConversationSession(
            status: .completed,
            messages: [
                message("u", kind: .userText, text: "one"),
                message("a", kind: .agentText, text: "done")
            ]
        )
        let viewModel = makeViewModel()
        let list = PickyConversationListView(session: session, viewModel: viewModel)

        #expect(list.hiddenHistoryCount == 0)
        #expect(list.visibleMessages.count == 2)
    }

    @Test func runningSessionExposesActiveToolOnCurrentTurnCard() {
        // The active turn must surface the currently running tool so the user
        // gets a live "what's the agent doing right now" signal. Past turns
        // collapse to the aggregate chip, so this assertion focuses on the
        // current-turn slot only.
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u", kind: .userText, text: "hello"),
                message("a", kind: .agentText, text: "hi")
            ],
            tools: [
                toolActivity("t1", name: "bash", secondsOffset: 1, status: "running")
            ],
            activitySummary: PickyActivitySummary(bash: 1)
        )
        let view = PickyConversationListView(session: session, viewModel: makeViewModel())

        #expect(view.turnGroups.last?.isCurrent == true)
        #expect(session.activeTool?.toolCallId == "t1")
        // No agentActivity message yet means no aggregate chip rendered.
        #expect(view.renderSnapshot.activitySummaryCount == 0)
        #expect(!view.renderSnapshot.showsActivitySummary)
    }

    @Test func newUserTurnDoesNotShowPreviousLiveActivityBeforeAgentStarts() {
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u", kind: .userText, text: "is this backend-only?")
            ],
            activitySummary: PickyActivitySummary(edit: 3, bash: 31, thinking: 0, other: 7, read: 15, write: 1)
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 0)
        #expect(!snapshot.showsActivitySummary)
    }

    @Test func previousTurnSnapshotKeepsItsInlineRowWhileNewTurnStarts() {
        // Previously this case asserted that a *second* aggregate chip was
        // appended at the bottom of the list to represent live activity in the
        // new turn. The bottom chip was removed; the previous turn's
        // agentActivity message still renders as an inline row, and live
        // activity in the new turn now surfaces through the turn header.
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u1", kind: .userText, text: "first"),
                message("a1-act", kind: .agentActivity, activitySnapshot: PickyActivitySummary(edit: 1, bash: 1, thinking: 1, other: 0)),
                message("a1", kind: .agentText, text: "done"),
                message("u2", kind: .userText, text: "continue"),
                message("a2-thinking", kind: .agentThinking, text: "Working…")
            ],
            activitySummary: PickyActivitySummary(edit: 0, bash: 3, thinking: 2, other: 0)
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 1)
        #expect(snapshot.showsActivitySummary)
    }

    @Test func completedSessionDoesNotAutoInsertLifetimeActivitySummary() {
        let session = makeConversationSession(
            status: .completed,
            messages: [
                message("u", kind: .userText, text: "hello"),
                message("a", kind: .agentText, text: "hi")
            ],
            activitySummary: PickyActivitySummary(edit: 5, bash: 5, thinking: 5, other: 5)
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.activitySummaryCount == 0)
        #expect(!snapshot.showsActivitySummary)
    }

    // MARK: - Turn card grouping

    @Test func turnGroupsExposeOneCardPerVisibleUserText() {
        // visibleMessages 정책 (마지막 5개 user_text 부터) 과 turn 그룹화가 함께
        // 동작해 세 개의 turn card 가 생기는지 검증.
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("u1", kind: .userText, text: "first"),
                message("a1", kind: .agentText, text: "reply 1"),
                message("u2", kind: .userText, text: "second"),
                message("a2-act", kind: .agentActivity, activitySnapshot: PickyActivitySummary(bash: 1)),
                message("a2", kind: .agentText, text: "reply 2"),
                message("u3", kind: .userText, text: "third"),
                message("a3", kind: .agentText, text: "reply 3")
            ]
        )
        let viewModel = makeViewModel()
        let list = PickyConversationListView(session: session, viewModel: viewModel)
        let snapshot = list.renderSnapshot

        #expect(list.turnGroups.map(\.id) == ["u1", "u2", "u3"])
        #expect(list.turnGroups.map(\.isCurrent) == [false, false, true])
        #expect(snapshot.turnCardCount == 3)
    }

    @Test func turnCardCountIsZeroWhenNoUserTextExists() {
        // user_text 가 없는 슬라이스는 pre-turn 그룹으로 나오고 turn card 가 생기지 않는다.
        let session = makeConversationSession(
            status: .running,
            messages: [
                message("a1", kind: .agentText, text: "hello"),
                message("a2", kind: .agentThinking, text: "thinking")
            ]
        )
        let viewModel = makeViewModel()
        let snapshot = PickyConversationListView(session: session, viewModel: viewModel).renderSnapshot

        #expect(snapshot.turnCardCount == 0)
    }

    @Test func focusStackRendersAChapterForAUserTurnWithoutBodyMessages() {
        let session = makeConversationSession(
            status: .completed,
            messages: [message("u1", kind: .userText, text: "Keep this request")]
        )

        let snapshot = PickyConversationListView(session: session, viewModel: makeViewModel()).renderSnapshot

        // A collapsed Focus Stack chapter retains this request even when its
        // response has not arrived, instead of dropping back to an ungrouped
        // user bubble.
        #expect(snapshot.turnCardCount == 1)
    }

    @Test func completedSessionMarksAllTurnsAsNonCurrent() {
        // 완료된 세션은 마지막 turn 까지 collapsed 정책의 대상 (isCurrent == false).
        let session = makeConversationSession(
            status: .completed,
            messages: [
                message("u1", kind: .userText, text: "first"),
                message("a1", kind: .agentText, text: "reply 1"),
                message("u2", kind: .userText, text: "second"),
                message("a2", kind: .agentText, text: "reply 2")
            ]
        )
        let viewModel = makeViewModel()
        let list = PickyConversationListView(session: session, viewModel: viewModel)

        #expect(list.turnGroups.map(\.isCurrent) == [false, false])
    }

}

private let baseDate = Date(timeIntervalSince1970: 1_777_777_777)
/// A list at its end still shows the transcript's 2pt bottom inset; the rest
/// absorbs rounding. `bottomPinThreshold` is far looser and hid a 9pt shortfall.
private let transcriptEndSlack: CGFloat = 2.5

private func toolActivity(
    _ id: String,
    name: String,
    secondsOffset: TimeInterval,
    status: String = "succeeded"
) -> PickyToolActivity {
    PickyToolActivity(
        toolCallId: id,
        name: name,
        status: status,
        startedAt: baseDate.addingTimeInterval(secondsOffset)
    )
}

private func turnMessages(count: Int, startingAt first: Int = 1) -> [PickySessionMessage] {
    (first..<(first + count)).flatMap { index in
        [
            message("u\(index)", kind: .userText, text: "turn \(index)"),
            message("a\(index)", kind: .agentText, text: "reply \(index)")
        ]
    }
}

/// One request per size: `u<n>` followed by `size - 1` agent messages.
private func sizedTurnMessages(_ sizes: [Int]) -> [PickySessionMessage] {
    sizes.enumerated().flatMap { offset, size in
        let turn = offset + 1
        return [message("u\(turn)", kind: .userText, text: "turn \(turn)")]
            + (1..<max(size, 1)).map { message("a\(turn)-\($0)", kind: .agentText, text: "reply") }
    }
}

private func settle() async throws {
    try await Task.sleep(nanoseconds: 20_000_000)
}

@MainActor
private func waitForSession(
    _ viewModel: PickySessionListViewModel,
    id: String,
    timeout: Duration = .seconds(1),
    interval: Duration = .milliseconds(5)
) async throws {
    let clock = ContinuousClock()
    let deadline = clock.now + timeout
    while !viewModel.sessions.contains(where: { $0.id == id }) {
        if clock.now >= deadline {
            Issue.record("Timed out waiting for session \(id)")
            throw CancellationError()
        }
        try await Task.sleep(for: interval)
    }
}

private func sessionProjectionSnapshotJSON(
    id: String = "session-1",
    status: String = "running",
    revision: Int = 1
) -> String {
    """
    {"id":"evt-\(id)","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"\(id)","epoch":"conversation-card-test","revision":\(revision),"complete":true,"omittedFields":[],"projection":{"id":"\(id)","title":"Test session","status":"\(status)","cwd":"/tmp/picky","createdAt":"2026-05-01T00:00:00.000Z","updatedAt":"2026-05-01T00:00:00.000Z","lastSummary":"summary","logs":[],"tools":[],"artifacts":[],"changedFiles":[]}}
    """
}

private extension PickyEventEnvelope {
    static func fixture(eventJSON: String) -> PickyEventEnvelope {
        try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(eventJSON.utf8))
    }
}

@MainActor
private func makeViewModel(
    readPositions: PickyConversationReadPositionStoring = PickyInMemoryConversationReadPositionStore()
) -> PickySessionListViewModel {
    PickySessionListViewModel(
        client: ConversationCardFakeClient(),
        notificationCenter: PickyNoopNotificationCenter(),
        composerDraftStore: ConversationCardComposerDraftStore(),
        composerAttachmentDraftStore: ConversationCardComposerAttachmentStore(),
        conversationReadPositionStore: readPositions
    )
}

private func makeConversationSession(
    id: String = "session-1",
    status: PickySessionStatus,
    messages: [PickySessionMessage] = [],
    queuedSteers: [PickyQueueItem] = [],
    queuedFollowUps: [PickyQueueItem] = [],
    steeringMode: PickyQueueMode = .oneAtATime,
    followUpMode: PickyQueueMode = .oneAtATime,
    tools: [PickyToolActivity] = [],
    todoState: PickyTodoState? = nil,
    activitySummary: PickyActivitySummary = .zero,
    contextUsage: PickyContextUsage? = nil,
    pendingExtensionUiRequest: PickyExtensionUiRequest? = nil,
    artifacts: [PickyArtifact] = [],
    logs: [String] = [],
    notifyMainOnCompletion: Bool? = nil,
    notifyMacOSOnCompletion: Bool? = nil,
    lastSummary: String = "summary"
) -> PickySessionListViewModel.SessionCard {
    PickySessionListViewModel.SessionCard.fromAgentSession(
        PickyAgentSession(
            id: id,
            title: "Test session",
            status: status,
            cwd: "/tmp/picky",
            createdAt: baseDate,
            updatedAt: baseDate,
            lastSummary: lastSummary,
            logs: logs,
            tools: tools,
            todoState: todoState,
            artifacts: artifacts,
            changedFiles: [],
            messages: messages,
            queuedSteers: queuedSteers,
            queuedFollowUps: queuedFollowUps,
            steeringMode: steeringMode,
            followUpMode: followUpMode,
            activitySummary: activitySummary,
            contextUsage: contextUsage,
            pendingExtensionUiRequest: pendingExtensionUiRequest,
            notifyMainOnCompletion: notifyMainOnCompletion,
            notifyMacOSOnCompletion: notifyMacOSOnCompletion
        )
    )
}

private func message(
    _ id: String,
    kind: PickySessionMessageKind,
    text: String? = nil,
    originatedBy: PickyMessageOrigin? = nil,
    question: PickyExtensionUiRequest? = nil,
    activitySnapshot: PickyActivitySummary? = nil,
    assistantRun: PickyAssistantRunMetadata? = nil,
    errorContext: String? = nil,
    errorMessage: String? = nil,
    notifyType: PickyExtensionNotifyType? = nil,
    commandReceipt: PickyCommandReceipt? = nil,
    subagentInvocation: PickySubagentInvocation? = nil,
    attachedImagesCount: Int? = nil
) -> PickySessionMessage {
    PickySessionMessage(
        id: id,
        kind: kind,
        createdAt: baseDate,
        originatedBy: originatedBy,
        text: text,
        question: question,
        cancelledAt: nil,
        activitySnapshot: activitySnapshot,
        assistantRun: assistantRun,
        errorContext: errorContext,
        errorMessage: errorMessage,
        notifyType: notifyType,
        commandReceipt: commandReceipt,
        subagentInvocation: subagentInvocation,
        attachedImagesCount: attachedImagesCount
    )
}

private func descendantScrollViews(in root: NSView) -> [NSScrollView] {
    ((root as? NSScrollView).map { [$0] } ?? []) + root.subviews.flatMap(descendantScrollViews(in:))
}

/// Distance from the transcript viewport's top to the top of the first text
/// view containing `marker`; negative once that text scrolled above it.
@MainActor
private func textTopBelowViewportTop(_ host: NSView, containing marker: String) throws -> CGFloat {
    let scrollView = try #require(descendantScrollViews(in: host).max {
        ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0)
    })
    let textView = try #require(descendantTextViews(in: host).first { $0.string.contains(marker) })
    return scrollView.convert(scrollView.bounds, to: nil).maxY - textView.convert(textView.bounds, to: nil).maxY
}

@MainActor
private func accessibilityElement(in root: Any, label: String) -> NSAccessibilityProtocol? {
    guard let element = root as? NSAccessibilityProtocol else { return nil }
    if element.accessibilityLabel() == label { return element }
    for child in element.accessibilityChildren() ?? [] {
        if let match = accessibilityElement(in: child, label: label) { return match }
    }
    return nil
}

private func descendantTextViews(in root: NSView) -> [NSTextView] {
    let nested = root.subviews.flatMap { descendantTextViews(in: $0) }
    if let textView = root as? NSTextView {
        return [textView] + nested
    }
    return nested
}

private func queueItem(_ text: String, displayText: String? = nil) -> PickyQueueItem {
    PickyQueueItem(text: text, enqueuedAt: baseDate, displayText: displayText)
}

private func extensionUiRequest(title: String? = "Need a decision", prompt: String? = "Pick one") -> PickyExtensionUiRequest {
    PickyExtensionUiRequest(
        id: "request-1",
        sessionId: "session-1",
        method: "askUserQuestion",
        title: title,
        prompt: prompt,
        description: nil,
        options: nil,
        questions: [
            PickyExtensionUiQuestion(
                id: "choice",
                type: .radio,
                prompt: "Choose",
                label: "Choice",
                options: [PickyExtensionUiQuestionOption(value: "a", label: "A")],
                allowOther: false,
                required: true,
                placeholder: nil,
                defaultValue: nil
            )
        ],
        createdAt: baseDate
    )
}
