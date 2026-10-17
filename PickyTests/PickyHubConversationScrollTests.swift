import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubConversationScrollTests {
    /// Opening Recent Conversation must show the newest messages on the first
    /// committed frame. A deferred `proxy.scrollTo` leaves the oldest message
    /// visible until the next run-loop turn, then jumps.
    @Test func longConversationFirstLayoutShowsLatestMessages() throws {
        guard #available(macOS 15.0, *) else { return }
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let start = Date(timeIntervalSince1970: 1_784_000_000)
        fixture.dependencies.companionManager.mainConversation.replaceMessages((0..<60).map { index in
            PickyMainAgentMessage(
                role: index.isMultiple(of: 2) ? .user : .assistant,
                text: "Message \(index) " + String(repeating: "lorem ipsum ", count: 12),
                createdAt: start.addingTimeInterval(Double(index))
            )
        })
        let size = NSSize(width: 1020, height: 720)
        let host = NSHostingView(rootView: PickyHubConversationPage(dependencies: fixture.dependencies)
            .frame(width: size.width, height: size.height))
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }

        // One synchronous layout pass: deferred scroll work has not run yet.
        host.layoutSubtreeIfNeeded()

        let transcript = try #require(transcriptScrollView(in: host))
        let documentHeight = try #require(transcript.documentView).frame.height
        let visible = transcript.documentVisibleRect
        #expect(documentHeight > visible.height * 2, "fixture must overflow the viewport")
        #expect(isNearBottom(transcript), "first frame showed \(visible) of \(documentHeight)")
    }

    // MARK: - Explicit reply navigation

    /// The reply a first request produced is asked for before the daemon has
    /// sent the transcript. When the transcript arrives, the explicit request
    /// must win over the automatic scroll to the newest message.
    @Test func replyRequestedBeforeTheTranscriptLoadsIsShownNotTheBottom() async throws {
        guard #available(macOS 15.0, *) else { return }
        let fixture = try PickyHubRenderGalleryFixture(seedMainConversation: false)
        defer { fixture.removeTemporaryState() }
        let messages = longConversation()
        let reply = messages[11]
        #expect(reply.role == .assistant)
        fixture.dependencies.navigator.showConversation(replyDate: reply.createdAt)

        let mounted = mount(fixture)
        defer { mounted.window.close() }
        await settle(mounted.host)
        // Nothing loaded yet: the request is held, not dropped.
        #expect(fixture.dependencies.navigator.pendingConversationReplyDate == reply.createdAt)

        fixture.dependencies.companionManager.mainConversation.replaceMessages(messages)
        await settle(mounted.host)

        let transcript = try #require(transcriptScrollView(in: mounted.host))
        #expect(!isNearBottom(transcript), "the page followed the newest message instead of the reply: \(transcript.documentVisibleRect)")
        #expect(transcript.documentVisibleRect.minY < (transcript.documentView?.frame.height ?? 0) / 2)
        #expect(fixture.dependencies.navigator.pendingConversationReplyDate == nil)
    }

    @Test func replyRequestedAfterTheTranscriptLoadedIsShown() async throws {
        guard #available(macOS 15.0, *) else { return }
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let messages = longConversation()
        fixture.dependencies.companionManager.mainConversation.replaceMessages(messages)
        fixture.dependencies.navigator.showConversation(replyDate: messages[11].createdAt)

        let mounted = mount(fixture)
        defer { mounted.window.close() }
        await settle(mounted.host)

        let transcript = try #require(transcriptScrollView(in: mounted.host))
        #expect(!isNearBottom(transcript))
        #expect(fixture.dependencies.navigator.pendingConversationReplyDate == nil)
    }

    /// A reply that is not in the transcript (a new session replaced it) must
    /// not leave the request pending for ever; the page shows the latest message.
    @Test func replyMissingFromALoadedTranscriptEndsTheRequestAtTheLatestMessage() async throws {
        guard #available(macOS 15.0, *) else { return }
        let fixture = try PickyHubRenderGalleryFixture(seedMainConversation: false)
        defer { fixture.removeTemporaryState() }
        let messages = longConversation()
        fixture.dependencies.navigator.showConversation(replyDate: messages[11].createdAt.addingTimeInterval(-1_000))

        let mounted = mount(fixture)
        defer { mounted.window.close() }
        await settle(mounted.host)
        #expect(fixture.dependencies.navigator.pendingConversationReplyDate != nil)

        fixture.dependencies.companionManager.mainConversation.replaceMessages(messages)
        await settle(mounted.host)

        let transcript = try #require(transcriptScrollView(in: mounted.host))
        #expect(isNearBottom(transcript), "visible \(transcript.documentVisibleRect)")
        #expect(fixture.dependencies.navigator.pendingConversationReplyDate == nil)
    }

    // MARK: - Draft across setup

    /// Setup replaces the page after a blocked send. The words the user had
    /// typed must be in the field again when the conversation returns.
    @Test func typedDraftIsBackInTheFieldAfterSetupReplacesThePage() async throws {
        guard #available(macOS 15.0, *) else { return }
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let dependencies = fixture.dependencies
        var settings = dependencies.settingsStore.load()
        settings.onboardingProgress = .legacyCompleted
        try dependencies.settingsStore.save(settings)
        let store = PickyOnboardingStore(settingsStore: dependencies.settingsStore)
        let manager = dependencies.companionManager
        dependencies.permissions.refresh()
        let coordinator = PickyOnboardingCoordinator(
            store: store, companion: manager, settingsStore: dependencies.settingsStore, navigator: dependencies.navigator
        )
        let model = PickyMainAgentModelOption(provider: "fixture", modelId: "test", displayName: "Test", pattern: "fixture/test")
        manager.applyAgentEvent(.mainAgentModelsSnapshot([model]))
        coordinator.refreshReadiness()
        #expect(store.readiness.canStartRequests)
        let host = NSHostingView(rootView: PickyHubOnboardingShell(store: store, coordinator: coordinator, dependencies: dependencies) {
            PickyHubConversationPage(dependencies: dependencies)
        }.frame(width: 1020, height: 720))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1020, height: 720), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.close() }
        await settle(host)

        dependencies.conversationDraft.text = "Plan three days in Seoul"
        await settle(host)
        #expect(composerText(in: host) == "Plan three days in Seoul")

        manager.applyAgentEvent(.mainAgentModelsSnapshot([]))
        #expect(await dependencies.conversationDraft.submit(using: { await manager.sendDirectMessage($0) }) == false)
        await settle(host)
        #expect(store.isPresented)
        #expect(composerText(in: host) == nil, "the real readiness gate replaced the conversation")

        manager.applyAgentEvent(.mainAgentModelsSnapshot([model]))
        coordinator.refreshReadiness()
        await settle(host)
        #expect(!store.isPresented)
        #expect(composerText(in: host) == "Plan three days in Seoul")
    }

    // MARK: - Helpers

    private func longConversation() -> [PickyMainAgentMessage] {
        let start = Date(timeIntervalSince1970: 1_784_000_000)
        return (0..<60).map { index in
            PickyMainAgentMessage(
                role: index.isMultiple(of: 2) ? .user : .assistant,
                text: "Message \(index) " + String(repeating: "lorem ipsum ", count: 12),
                createdAt: start.addingTimeInterval(Double(index))
            )
        }
    }

    private func mount(_ fixture: PickyHubRenderGalleryFixture) -> (host: NSView, window: NSWindow) {
        let size = NSSize(width: 1020, height: 720)
        let host = NSHostingView(rootView: PickyHubConversationPage(dependencies: fixture.dependencies)
            .frame(width: size.width, height: size.height))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        return (host, window)
    }

    /// Yield the main actor so queued scroll commands can run. Spinning a nested
    /// run loop inside a synchronous test leaves that main-queue job occupied.
    /// The window is never shown.
    private func settle(_ host: NSView) async {
        for _ in 0..<25 {
            host.layoutSubtreeIfNeeded()
            try? await Task.sleep(for: .milliseconds(20))
        }
        host.layoutSubtreeIfNeeded()
    }

    private func transcriptScrollView(in host: NSView) -> NSScrollView? {
        scrollViews(in: host).max { ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0) }
    }

    /// Same tolerance the page uses to decide that the reader is at the bottom.
    private func isNearBottom(_ transcript: NSScrollView) -> Bool {
        let documentHeight = transcript.documentView?.frame.height ?? 0
        let visible = transcript.documentVisibleRect
        let distanceFromBottom = transcript.documentView?.isFlipped == false
            ? visible.minY
            : documentHeight - visible.maxY
        return PickyHubConversationPolicy.isNearBottom(
            bottom: visible.height + distanceFromBottom,
            viewportHeight: visible.height
        )
    }

    private func composerText(in root: NSView) -> String? {
        if let field = root as? PickyIMENSTextView { return field.string }
        for child in root.subviews {
            if let text = composerText(in: child) { return text }
        }
        return nil
    }

    private func scrollViews(in root: NSView) -> [NSScrollView] {
        ((root as? NSScrollView).map { [$0] } ?? []) + root.subviews.flatMap(scrollViews(in:))
    }
}
