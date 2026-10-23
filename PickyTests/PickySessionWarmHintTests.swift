//
//  PickySessionWarmHintTests.swift
//  PickyTests
//
//  A hint wakes a sleeping Pickle's child before the first message. It goes out
//  at most once per session per 30 s, never for the main agent, and never
//  waits on the Host.
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

private enum HintSendError: Error { case failed }

@MainActor
private final class HintRecorder {
    var now = Date(timeIntervalSince1970: 1_800_000_000)
    private(set) var sessionIDs: [String] = []
    var failNextSend = false

    func send(_ command: PickyCommandEnvelope) async throws {
        if failNextSend {
            failNextSend = false
            throw HintSendError.failed
        }
        guard command.type == .warmSession else { return }
        sessionIDs.append(command.sessionId ?? "")
    }

    func waitForCount(_ count: Int) async throws {
        for _ in 0..<400 {
            if sessionIDs.count >= count { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        Issue.record("Timed out waiting for \(count) hint(s); got \(sessionIDs.count)")
    }

    /// The send runs in a task the controller starts; give it the turns it needs before a "none" check.
    func settle() async throws {
        try await Task.sleep(for: .milliseconds(60))
    }
}

@MainActor
struct PickySessionWarmHintControllerTests {
    private func makeController(_ recorder: HintRecorder) -> PickySessionWarmHintController {
        PickySessionWarmHintController(sendCommand: { try await recorder.send($0) }, now: { recorder.now })
    }

    @Test func sendsOneHintPerSessionPerThirtySeconds() async throws {
        let recorder = HintRecorder()
        let controller = makeController(recorder)

        controller.hint(sessionID: "pickle-a")
        controller.hint(sessionID: "pickle-a")
        recorder.now.addTimeInterval(29)
        controller.hint(sessionID: "pickle-a")
        try await recorder.waitForCount(1)
        try await recorder.settle()
        #expect(recorder.sessionIDs == ["pickle-a"])

        recorder.now.addTimeInterval(1)
        controller.hint(sessionID: "pickle-a")
        try await recorder.waitForCount(2)
        #expect(recorder.sessionIDs == ["pickle-a", "pickle-a"])
    }

    @Test func sessionsAreThrottledIndependently() async throws {
        let recorder = HintRecorder()
        let controller = makeController(recorder)

        controller.hint(sessionID: "pickle-a")
        controller.hint(sessionID: "pickle-b")
        controller.hint(sessionID: "pickle-a")
        try await recorder.waitForCount(2)
        try await recorder.settle()

        #expect(recorder.sessionIDs.sorted() == ["pickle-a", "pickle-b"])
    }

    @Test(arguments: ["", "   ", "picky", "main"])
    func neverHintsForAnEmptyOrMainAgentID(sessionID: String) async throws {
        let recorder = HintRecorder()
        let controller = makeController(recorder)

        controller.hint(sessionID: sessionID)
        try await recorder.settle()

        #expect(recorder.sessionIDs.isEmpty)
    }

    @Test func aFailedSendIsSwallowedAndTheWindowStillHolds() async throws {
        let recorder = HintRecorder()
        recorder.failNextSend = true
        let controller = makeController(recorder)

        controller.hint(sessionID: "pickle-a")
        controller.hint(sessionID: "pickle-a")
        try await recorder.settle()

        #expect(recorder.sessionIDs.isEmpty)
    }
}

/// The real composer, hosted with a real view model. Focus reaches the hint through the editor's
/// first-responder change; a keystroke reaches it through the draft change.
@MainActor
struct PickyComposerWarmHintTests {
    @MainActor
    private struct Harness {
        let client = FakePickyAgentClient()
        let clock = HintRecorder()
        let model: PickySessionListViewModel
        let window: NSWindow
        let host: NSHostingView<PickyConversationComposerView>

        init(sessionID: String) {
            let suite = "PickyComposerWarmHint-\(UUID().uuidString)"
            let defaults = UserDefaults(suiteName: suite)!
            defaults.removePersistentDomain(forName: suite)
            let clock = clock
            model = PickySessionListViewModel(
                client: client,
                notificationCenter: PickyNoopNotificationCenter(),
                composerDraftStore: PickyUserDefaultsComposerDraftStore(defaults: defaults),
                composerAttachmentDraftStore: PickyUserDefaultsComposerAttachmentDraftStore(defaults: defaults),
                warmHintNow: { clock.now }
            )
            let date = Date(timeIntervalSince1970: 1_800_000_000)
            let session = PickyConversationSessionCard.fromAgentSession(PickyAgentSession(
                id: sessionID, title: "Warm hint", status: .completed, cwd: "/tmp/picky",
                createdAt: date, updatedAt: date, logs: [], tools: [], artifacts: [], changedFiles: []))
            host = NSHostingView(rootView: PickyConversationComposerView(session: session, viewModel: model))
            host.frame = NSRect(x: 0, y: 0, width: 520, height: 200)
            window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
        }

        var warmSessionIDs: [String] { client.sentCommands.filter { $0.type == .warmSession }.compactMap(\.sessionId) }

        func editor() -> PickyIMENSTextView? { find(in: host) }

        private func find(in view: NSView) -> PickyIMENSTextView? {
            if let editor = view as? PickyIMENSTextView { return editor }
            return view.subviews.lazy.compactMap { find(in: $0) }.first
        }

        func waitForHints(_ count: Int) async throws {
            for _ in 0..<400 {
                if warmSessionIDs.count >= count { return }
                try await Task.sleep(for: .milliseconds(5))
            }
            Issue.record("Timed out waiting for \(count) warmSession command(s); got \(warmSessionIDs.count)")
        }
    }

    private func mountedEditor(_ harness: Harness) async throws -> PickyIMENSTextView {
        for _ in 0..<200 {
            if let editor = harness.editor() { return editor }
            try await Task.sleep(for: .milliseconds(5))
        }
        throw HintTestError.noEditor
    }

    @Test func focusingAPickleComposerSendsOneHintAndTypingWithinThirtySecondsSendsNone() async throws {
        let harness = Harness(sessionID: "pickle-a")
        let editor = try await mountedEditor(harness)
        try await Task.sleep(for: .milliseconds(60))
        #expect(harness.warmSessionIDs.isEmpty, "mounting alone is not an intent signal")

        #expect(harness.window.makeFirstResponder(editor))
        try await harness.waitForHints(1)
        editor.insertText("h", replacementRange: NSRange(location: 0, length: 0))
        try await Task.sleep(for: .milliseconds(100))

        #expect(harness.warmSessionIDs == ["pickle-a"])
    }

    @Test func aKeystrokeAfterTheThirtySecondWindowSendsAFreshHint() async throws {
        let harness = Harness(sessionID: "pickle-a")
        let editor = try await mountedEditor(harness)
        #expect(harness.window.makeFirstResponder(editor))
        try await harness.waitForHints(1)

        harness.clock.now.addTimeInterval(31)
        editor.insertText("h", replacementRange: NSRange(location: 0, length: 0))
        try await harness.waitForHints(2)

        #expect(harness.warmSessionIDs == ["pickle-a", "pickle-a"])
    }

    @Test func theMainAgentsIDNeverGetsAHint() async throws {
        let harness = Harness(sessionID: PickyCliCallerContext.mainAgentSessionID)
        let editor = try await mountedEditor(harness)

        #expect(harness.window.makeFirstResponder(editor))
        editor.insertText("h", replacementRange: NSRange(location: 0, length: 0))
        try await Task.sleep(for: .milliseconds(100))

        #expect(harness.warmSessionIDs.isEmpty)
    }

    private enum HintTestError: Error { case noEditor }
}
