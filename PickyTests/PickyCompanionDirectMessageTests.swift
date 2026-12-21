//
//  PickyCompanionDirectMessageTests.swift
//  PickyTests
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

private final class FakeDirectMessageClient: PickyAgentClient {
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>
    private(set) var submissions: [PickyAgentSubmission] = []
    private(set) var sentCommands: [PickyCommandEnvelope] = []

    init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { continuation.yield(.connected) }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        submissions.append(submission)
        return PickyAgentSubmissionReceipt(sessionID: "typed-session", message: "")
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        sentCommands.append(command)
    }
    func disconnect() { continuation.yield(.disconnected) }
}

@MainActor
private final class FakeDirectMessageSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    let displayName = "Fake Speech"
    private(set) var spokenUtterances: [String] = []
    private var onFinish: ((Bool) -> Void)?
    var isSpeaking = false

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        spokenUtterances.append(utterance)
        self.onFinish = onFinish
        isSpeaking = true
        return true
    }

    func stopSpeaking() {
        onFinish = nil
        isSpeaking = false
    }

    func finishSpeaking(didFinish: Bool = true) {
        guard let onFinish else { return }
        self.onFinish = nil
        isSpeaking = false
        onFinish(didFinish)
    }
}

@MainActor
struct PickyCompanionDirectMessageTests {
    @Test func resetMainAgentSessionClearsMessagesAndSendsResetCommand() async throws {
        let client = FakeDirectMessageClient()
        let speechProvider = FakeDirectMessageSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: client,
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeDirectMessageContextCaptureCoordinator()
        )
        manager.applyAgentEvent(.mainMessageAppended(PickyMainAgentMessage(role: .user, text: "old prompt", createdAt: Date(timeIntervalSince1970: 1_800_000_000))))
        manager.applyAgentEvent(.mainMessageAppended(PickyMainAgentMessage(role: .assistant, text: "old reply", createdAt: Date(timeIntervalSince1970: 1_800_000_001))))
        #expect(manager.quickInputPanelManager.viewModelForTesting.recentMessages.count == 2)
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "old-cli-context",
            text: "old spoken reply",
            originSource: .cli,
            replyKind: .main
        )))
        try await waitUntil { speechProvider.isSpeaking && manager.voiceState == .responding }

        let didReset = await manager.resetMainAgentSession()
        try await waitUntil { !speechProvider.isSpeaking && manager.voiceState == .idle }

        #expect(didReset)
        #expect(client.sentCommands.map(\.type) == [.resetMainAgent])
        #expect(manager.mainConversation.messages.isEmpty)
        #expect(manager.quickInputPanelManager.viewModelForTesting.recentMessages.isEmpty)
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.newConversation"))
    }

    /// A reply that arrived just before the reset is still waiting its turn when the reset is asked for.
    /// It is shown first and the reset after it, so the summary has to end on the new conversation.
    @Test func resetSummaryIsNotReplacedByAReplyThatWasAlreadyOnItsWay() async throws {
        let client = FakeDirectMessageClient()
        let speechProvider = FakeDirectMessageSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: client,
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeDirectMessageContextCaptureCoordinator()
        )
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "old-cli-context",
            text: "old spoken reply",
            originSource: .cli,
            replyKind: .main
        )))
        try await waitUntil { speechProvider.isSpeaking && manager.voiceState == .responding }

        // Nothing is awaited between the two, so the second reply is still queued when the reset starts.
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "old-cli-context-2",
            text: "old second reply",
            originSource: .cli,
            replyKind: .main
        )))
        let didReset = await manager.resetMainAgentSession()
        try await waitUntil { !speechProvider.isSpeaking && manager.voiceState == .idle }

        #expect(didReset)
        #expect(speechProvider.spokenUtterances == ["old spoken reply"])
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.newConversation"))
    }

    @Test func directMessageRoutesTypedContextAndDoesNotSpeakQuickReply() async throws {
        let client = FakeDirectMessageClient()
        let speechProvider = FakeDirectMessageSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: client,
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeDirectMessageContextCaptureCoordinator()
        )

        let didSend = await manager.sendDirectMessage("  hello from messages  ")

        #expect(didSend)
        #expect(client.submissions.count == 1)
        #expect(client.submissions.first?.transcript == "hello from messages")
        #expect(client.submissions.first?.context.source == "text")
        #expect(client.submissions.first?.context.transcript == "hello from messages")

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: "typed-context", text: "typed reply")))
        try await waitUntil { manager.latestAgentSessionSummary == "typed reply" }

        #expect(manager.latestAgentSessionSummary == "typed reply")
        #expect(manager.voiceState != .responding)
        #expect(speechProvider.spokenUtterances.isEmpty)
    }

    /// Pi's refused sign-in tells the user to run `/login`, which Picky does not
    /// offer; the reply the user sees is Picky's own sentence instead.
    @Test func refusedSignInReplyShowsPickysSentenceInsteadOfPisLoginAdvice() async throws {
        let client = FakeDirectMessageClient()
        let speechProvider = FakeDirectMessageSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: client,
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeDirectMessageContextCaptureCoordinator()
        )
        #expect(await manager.sendDirectMessage("summarize this"))

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "typed-context",
            text: "No API key found for anthropic.\n\nUse /login to sign in.",
            presentation: PickyMessagePresentation(code: .providerAuthRequired)
        )))

        let expected = L10n.t("main.reply.providerAuthRequired")
        try await waitUntil { manager.latestAgentSessionSummary == expected }
        #expect(manager.latestAgentSessionSummary?.contains("/login") == false)
    }

    /// The Korean input method answers Return mid-composition by committing the syllable and forwarding a newline. In the Hub's
    /// conversation that one press sent nothing: the user had to press Return again. It now sends the committed text once,
    /// and Shift-Return still commits and starts a line without sending.
    @Test func hubComposerSendsComposingHangulOnOneReturnAndShiftReturnStartsALine() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("hub-composer-ime-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let client = FakeDirectMessageClient()
        let manager = CompanionManager(
            agentClient: client,
            voiceContextCaptureCoordinator: fakeDirectMessageContextCaptureCoordinator()
        )
        let draft = PickyHubConversationDraftStore()
        let host = NSHostingView(rootView: PickyHubConversationComposer(
            companionManager: manager,
            identity: PickyMainAgentIdentityStore(settingsStore: PickySettingsStore(appSupportRoot: root)),
            draftStore: draft
        ).frame(width: 480, height: 120))
        host.frame = NSRect(x: 0, y: 0, width: 480, height: 120)
        host.layoutSubtreeIfNeeded()
        func textViews(in view: NSView) -> [PickyIMENSTextView] {
            ((view as? PickyIMENSTextView).map { [$0] } ?? []) + view.subviews.flatMap { textViews(in: $0) }
        }
        let editor = try #require(textViews(in: host).first)
        func pressReturnWhileComposing(_ syllable: String, modifiers: NSEvent.ModifierFlags = []) {
            editor.setMarkedText(syllable, selectedRange: NSRange(location: 1, length: 0), replacementRange: editor.selectedRange())
            let returnKey = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: 0,
                context: nil, characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false,
                keyCode: PickyIMENSTextView.returnKeyCode)!
            editor.handleMarkedTextReturn(returnKey) { _ in
                editor.insertText(syllable, replacementRange: NSRange(location: NSNotFound, length: 0))
                editor.insertNewline(nil)
                return true
            }
        }

        editor.insertText("안녕하세", replacementRange: NSRange(location: NSNotFound, length: 0))
        pressReturnWhileComposing("요")
        try await waitUntil { client.submissions.count == 1 && draft.text.isEmpty }
        #expect(client.submissions.map(\.transcript) == ["안녕하세요"])
        host.layoutSubtreeIfNeeded()
        #expect(editor.string.isEmpty)

        editor.insertText("첫 줄", replacementRange: NSRange(location: NSNotFound, length: 0))
        pressReturnWhileComposing("끝", modifiers: .shift)
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(client.submissions.count == 1)
        #expect(draft.text == "첫 줄끝\n")
    }

    @Test func quickInputPassesPerDisplayOverridesIntoContextCapture() async throws {
        var capturedOverrides: PickyScreenContextDisplayOverrides = [:]
        let coordinator = PickyVoiceContextCaptureCoordinator(
            screenCapture: { _, _, _, _, displayOverrides, _ in
                capturedOverrides = displayOverrides
                return []
            },
            contextPreflightCapture: {
                PickyContextPacketPreflight(
                    capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
                    activeApp: nil,
                    activeWindow: nil,
                    browser: nil,
                    selectedText: nil,
                    warnings: []
                )
            },
            contextPreparer: { _, source, _, _ in
                PickyPreparedContextPacket(
                    id: "typed-context",
                    source: source,
                    capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
                    selectedText: nil,
                    cwd: nil,
                    activeApp: nil,
                    activeWindow: nil,
                    browser: nil,
                    screenshots: [],
                    inkMarks: [],
                    warnings: []
                )
            }
        )
        let manager = CompanionManager(
            agentClient: FakeDirectMessageClient(),
            voiceContextCaptureCoordinator: coordinator
        )
        let displayOverrides: PickyScreenContextDisplayOverrides = [
            1: .excluded,
            2: .included
        ]

        let didSend = await manager.sendDirectMessage(
            "screen choices",
            source: .quickInput,
            displayOverrides: displayOverrides
        )

        #expect(didSend)
        #expect(capturedOverrides == displayOverrides)
    }

    @Test func quickInputMessageShowsCursorLoadingAndSpeaksQuickReply() async throws {
        let client = FakeDirectMessageClient()
        let speechProvider = FakeDirectMessageSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: client,
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeDirectMessageContextCaptureCoordinator()
        )

        let didSend = await manager.sendDirectMessage("  hello from cursor  ", source: .quickInput)

        #expect(didSend)
        #expect(client.submissions.count == 1)
        #expect(client.submissions.first?.transcript == "hello from cursor")
        #expect(manager.voiceState == .processing)
        #expect(manager.isWaitingForCursorResponse)
        #expect(manager.overlayVisibility.overlayVisibilityReasons.contains(.waitingForVoiceResponse))

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: "typed-context", text: "cursor reply")))
        try await waitUntil { speechProvider.spokenUtterances == ["cursor reply"] }

        #expect(manager.latestAgentSessionSummary == "cursor reply")
        #expect(manager.voiceState == .responding)
        #expect(!manager.isWaitingForCursorResponse)
    }

    private func waitUntil(_ predicate: @escaping @MainActor () -> Bool) async throws {
        for _ in 0..<50 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        #expect(predicate())
    }

    private func fakeDirectMessageContextCaptureCoordinator() -> PickyVoiceContextCaptureCoordinator {
        PickyVoiceContextCaptureCoordinator(
            screenCapture: { _, _, _, _, _, _ in [] },
            contextPreflightCapture: {
                PickyContextPacketPreflight(
                    capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
                    activeApp: nil,
                    activeWindow: nil,
                    browser: nil,
                    selectedText: nil,
                    warnings: []
                )
            },
            contextPreparer: { _, source, _, _ in
                PickyPreparedContextPacket(
                    id: "typed-context",
                    source: source,
                    capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
                    selectedText: nil,
                    cwd: "/tmp/project",
                    activeApp: nil,
                    activeWindow: nil,
                    browser: nil,
                    screenshots: [],
                    inkMarks: [],
                    warnings: []
                )
            }
        )
    }
}
