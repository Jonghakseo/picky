//
//  PickyCompanionManagerTests.swift
//  PickyTests
//

import AppKit
import AVFoundation
import Combine
import Foundation
import ScreenCaptureKit
import Testing
@testable import Picky

private actor FakeAbortGate {
    private var didRelease = false
    private var continuation: CheckedContinuation<Void, Never>?

    func wait() async {
        guard !didRelease else { return }
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { continuation = $0 }
        }, onCancel: {
            Task { await self.cancelWait() }
        })
    }

    func release() {
        didRelease = true
        continuation?.resume()
        continuation = nil
    }

    private func cancelWait() {
        continuation?.resume()
        continuation = nil
    }
}

private actor FakeCaptureGate {
    private var didEnter = false
    private var didRelease = false
    private var enteredContinuation: CheckedContinuation<Void, Never>?
    private var releaseContinuation: CheckedContinuation<Void, Never>?

    func wait() async {
        didEnter = true
        enteredContinuation?.resume()
        enteredContinuation = nil
        guard !didRelease else { return }
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { releaseContinuation = $0 }
        }, onCancel: {
            Task { await self.cancelReleaseWait() }
        })
    }

    func waitUntilEntered() async throws {
        try await withPickyTestTimeout("voice context capture entry") {
            await self.waitForEntry()
        }
    }

    func release() {
        didRelease = true
        releaseContinuation?.resume()
        releaseContinuation = nil
    }

    private func waitForEntry() async {
        guard !didEnter else { return }
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { continuation in
                if didEnter {
                    continuation.resume()
                } else {
                    enteredContinuation = continuation
                }
            }
        }, onCancel: {
            Task { await self.cancelEntryWait() }
        })
    }

    private func cancelEntryWait() {
        enteredContinuation?.resume()
        enteredContinuation = nil
    }

    private func cancelReleaseWait() {
        releaseContinuation?.resume()
        releaseContinuation = nil
    }
}

private enum FakeVoiceClientError: Error {
    case submissionFailed
}

private final class FakeVoiceClient: PickyAgentClient, @unchecked Sendable {
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>
    // CompanionManager dispatches several commands through detached
    // `Task { agentClient.send(...) }` blocks, so writes happen off the main
    // actor while assertions read from MainActor. Guard the fake's state with
    // a lock so cross-thread observations are always consistent.
    private let lock = NSLock()
    private var _submissions: [PickyAgentSubmission] = []
    private var _commands: [PickyCommandEnvelope] = []
    private var _calls: [String] = []
    private var _disconnectCalls = 0
    private var _sendAwaitingErrorResult: PickyErrorEvent?
    private var _abortMainAgentGate: FakeAbortGate?
    private var _pickleDeliveryGate: FakeCaptureGate?
    private var _acknowledgesCommands = false
    private var _acknowledgesPickleDelivery = true
    private var _shouldFailSubmissions = false
    var submissions: [PickyAgentSubmission] { lock.withLock { _submissions } }
    var commands: [PickyCommandEnvelope] { lock.withLock { _commands } }
    /// What reached a session beyond the early wake-up hint a Pickle target now gets on key down.
    var deliveries: [PickyCommandEnvelope] { commands.filter { $0.type != .warmSession } }
    var calls: [String] { lock.withLock { _calls } }
    var disconnectCalls: Int { lock.withLock { _disconnectCalls } }
    var sendAwaitingErrorResult: PickyErrorEvent? {
        get { lock.withLock { _sendAwaitingErrorResult } }
        set { lock.withLock { _sendAwaitingErrorResult = newValue } }
    }
    var abortMainAgentGate: FakeAbortGate? {
        get { lock.withLock { _abortMainAgentGate } }
        set { lock.withLock { _abortMainAgentGate = newValue } }
    }
    var pickleDeliveryGate: FakeCaptureGate? {
        get { lock.withLock { _pickleDeliveryGate } }
        set { lock.withLock { _pickleDeliveryGate = newValue } }
    }
    var acknowledgesCommands: Bool {
        get { lock.withLock { _acknowledgesCommands } }
        set { lock.withLock { _acknowledgesCommands = newValue } }
    }
    var acknowledgesPickleDelivery: Bool {
        get { lock.withLock { _acknowledgesPickleDelivery } }
        set { lock.withLock { _acknowledgesPickleDelivery = newValue } }
    }
    var shouldFailSubmissions: Bool {
        get { lock.withLock { _shouldFailSubmissions } }
        set { lock.withLock { _shouldFailSubmissions = newValue } }
    }

    init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { continuation.yield(.connected) }
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        let shouldFail = lock.withLock {
            _calls.append("submit")
            _submissions.append(submission)
            return _shouldFailSubmissions
        }
        if shouldFail {
            throw FakeVoiceClientError.submissionFailed
        }
        return PickyAgentSubmissionReceipt(sessionID: "created-session", message: "")
    }
    func send(_ command: PickyCommandEnvelope) async throws {
        lock.withLock {
            _calls.append("send:\(command.type.rawValue)")
            _commands.append(command)
        }
        let isPickleDelivery = command.type == .followUp || command.type == .steer
        if acknowledgesCommands, !isPickleDelivery || acknowledgesPickleDelivery {
            emit(.protocolEvent(PickyEventEnvelope(
                id: "ack-\(command.id)",
                protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(),
                event: .ack(PickyAckEvent(commandId: command.id))
            )))
        }
    }
    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval,
        requireAcknowledgement: Bool
    ) async throws -> PickyErrorEvent? {
        try await send(command)
        if command.type == .abortMainAgent {
            await abortMainAgentGate?.wait()
        } else if command.type == .followUp || command.type == .steer {
            await pickleDeliveryGate?.wait()
        }
        return lock.withLock { _sendAwaitingErrorResult }
    }
    func disconnect() {
        lock.withLock { _disconnectCalls += 1 }
        continuation.yield(.disconnected)
    }

    func emit(_ event: PickyClientEvent) {
        continuation.yield(event)
    }
}

@MainActor
private final class FakeInkCaptureCoordinator: PickyInkCaptureCoordinating {
    struct BeginCall {
        let source: PickyInkCaptureSource
        let priorCapture: PickyInkCapture?
    }

    var isActive = false
    var onStateChange: (PickyInkOverlayState) -> Void = { _ in }
    var shouldPassThroughMouseEvent: (CGPoint, PickyInkCaptureSource) -> Bool = { _, _ in false }
    private(set) var beginCalls: [BeginCall] = []
    private(set) var finishCallCount = 0
    private(set) var finishWarpRequests: [Bool] = []
    var capturesToFinish: [PickyInkCapture?] = []

    func begin(source: PickyInkCaptureSource, origin: CGPoint) -> Bool {
        begin(source: source, origin: origin, priorCapture: nil)
    }

    func begin(
        source: PickyInkCaptureSource,
        origin: CGPoint,
        priorCapture: PickyInkCapture?
    ) -> Bool {
        beginCalls.append(BeginCall(source: source, priorCapture: priorCapture))
        isActive = true
        return true
    }

    func finish(warpSystemCursor: Bool) -> PickyInkCapture? {
        finishCallCount += 1
        finishWarpRequests.append(warpSystemCursor)
        isActive = false
        guard !capturesToFinish.isEmpty else { return nil }
        return capturesToFinish.removeFirst()
    }

    func cancel() {
        isActive = false
    }
}

private final class FakeVoiceSelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky: Bool = false
    private(set) var screenContextTargetRevision: UInt64 = 0

    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        let normalizedSticky = sessionID == nil ? false : sticky
        guard screenContextTargetSessionID != sessionID || screenContextTargetSticky != normalizedSticky else { return }
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = normalizedSticky
        screenContextTargetRevision &+= 1
    }
}

@MainActor
private final class FakeSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    let displayName = "Fake Speech"
    var supportsIncrementalPlayback = false
    private(set) var spokenUtterances: [String] = []
    private var onFinish: ((Bool) -> Void)?
    var shouldStartSpeaking = true
    var isSpeaking = false
    private(set) var stopCount = 0

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        spokenUtterances.append(utterance)
        guard shouldStartSpeaking else { return false }
        self.onFinish = onFinish
        isSpeaking = true
        return true
    }

    func stopSpeaking() {
        stopCount += 1
        isSpeaking = false
        onFinish = nil
    }

    func finishSpeaking(didFinish: Bool = true) {
        guard let onFinish else { return }
        self.onFinish = nil
        isSpeaking = false
        onFinish(didFinish)
    }
}

private enum FakeTranscriptionProviderError: Error {
    case unsupported
}

private final class FakeTranscriptionProvider: BuddyTranscriptionProvider {
    let displayName = "Fake Transcription"
    let requiresSpeechRecognitionPermission = false
    let isConfigured = true
    let unavailableExplanation: String? = nil

    func startStreamingSession(
        hints: BuddyTranscriptionHints,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) async throws -> any BuddyStreamingTranscriptionSession {
        throw FakeTranscriptionProviderError.unsupported
    }
}

@MainActor
private final class FakeVoiceProviderFactory {
    private(set) var transcriptionSettings: [PickySettings] = []
    private(set) var speechSettings: [PickySettings] = []
    private(set) var speechProviders: [FakeSpeechPlaybackProvider] = []

    func makeTranscriptionProvider(settings: PickySettings) -> any BuddyTranscriptionProvider {
        transcriptionSettings.append(settings)
        return FakeTranscriptionProvider()
    }

    func makeSpeechPlaybackProvider(settings: PickySettings) -> any PickySpeechPlaybackProvider {
        speechSettings.append(settings)
        let provider = FakeSpeechPlaybackProvider()
        speechProviders.append(provider)
        return provider
    }
}

@MainActor
private final class FakeInteractionTimerScheduler: PickyInteractionTimerScheduling {
    private struct ScheduledOperation {
        let delay: TimeInterval
        let operation: @MainActor () -> Void
    }

    private var scheduledOperations: [ScheduledOperation] = []
    var scheduledDelays: [TimeInterval] { scheduledOperations.map(\.delay) }
    var pendingOperationCount: Int { scheduledOperations.count }

    func schedule(after delay: TimeInterval, operation: @escaping @MainActor () -> Void) {
        scheduledOperations.append(ScheduledOperation(delay: delay, operation: operation))
    }

    func fireNext() {
        scheduledOperations.removeFirst().operation()
    }

    func fireAll() {
        while !scheduledOperations.isEmpty {
            fireNext()
        }
    }
}

@MainActor
private final class FakeNSSpeechSynthesizer: PickyNSSpeechSynthesizing {
    var delegate: NSSpeechSynthesizerDelegate?
    var isSpeaking = false
    var startSpeakingResult = true
    private(set) var spokenStrings: [String] = []
    private(set) var stopCount = 0

    func startSpeaking(_ string: String) -> Bool {
        spokenStrings.append(string)
        if startSpeakingResult {
            isSpeaking = true
        }
        return startSpeakingResult
    }

    func stopSpeaking() {
        stopCount += 1
        isSpeaking = false
    }
}

@MainActor
struct PickyCompanionManagerTests {
    private let events = PickyProjectionEventFixtures()

    @Test func onboardingGateStopsCaptureAndVoiceBeforeAnyExternalEffect() async throws {
        for legacy in [false, true] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let settings = try onboardingSettings(at: root)
            if legacy {
                var previous = settings.load()
                previous.onboardingProgress = .legacyCompleted
                try settings.save(previous)
            }
            let client = FakeVoiceClient()
            var captures = 0
            var probes = PickyPermissionMonitor.Probes()
            probes.accessibility = { true }
            probes.screenRecording = { true }
            probes.microphone = { false }
            probes.persistedScreenContent = { true }
            let manager = CompanionManager(
                agentClient: client,
                selectionStore: FakeVoiceSelectionStore(),
                initialSettings: settings.load(),
                voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(onScreenCapture: { _ in captures += 1 }),
                permissions: PickyPermissionMonitor(probes: probes, forceMissing: false)
            )
            defer { manager.stop() }
            let store = PickyOnboardingStore(settingsStore: settings)
            let navigator = PickyHubNavigator()
            let coordinator = PickyOnboardingCoordinator(store: store, companion: manager, settingsStore: settings, navigator: navigator)
            var presented = false
            coordinator.showHub = { presented = true }
            manager.applyAgentEvent(.mainAgentModelsSnapshot([onboardingModel]))

            #expect(await manager.sendDirectMessage("should stay local") == false)
            manager.handleShortcutTransition(.pressed)

            #expect(presented)
            #expect(store.isPresented)
            #expect(store.stage == .permissions)
            #expect(!manager.isPushToTalkShortcutHeld)
            #expect(captures == 0)
            #expect(client.submissions.isEmpty)
            #expect(client.commands.isEmpty)
        }
    }

    @Test(arguments: [false, true])
    func onboardingInitialModelLookupOnlyBlocksUnconfiguredInstalls(completed: Bool) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        if completed {
            var previous = settings.load()
            previous.onboardingProgress = .legacyCompleted
            try settings.save(previous)
        }
        let client = FakeVoiceClient()
        var captures = 0
        let manager = CompanionManager(
            agentClient: client, selectionStore: FakeVoiceSelectionStore(), initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(onScreenCapture: { _ in captures += 1 }),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        let coordinator = PickyOnboardingCoordinator(
            store: store, companion: manager, settingsStore: settings, navigator: PickyHubNavigator()
        )
        #expect(store.readiness.modelState == .checking)
        // At launch the Host refuses the first connections until its primary is
        // ready. That drop says nothing about the account.
        manager.handleAgentClientDisconnected()
        #expect(store.readiness.modelState == .checking)
        #expect(await manager.sendDirectMessage("startup request") == completed)
        #expect(store.isPresented == !completed)
        #expect(client.submissions.count == (completed ? 1 : 0))
        let capturesBeforeMissing = captures

        manager.applyAgentEvent(.mainAgentModelsSnapshot([]))
        #expect(await manager.sendDirectMessage("account missing") == false)
        #expect(store.isPresented)
        #expect(store.stage == .account)
        #expect(captures == capturesBeforeMissing)
        withExtendedLifetime(coordinator) {}
    }

    @Test func onboardingMatchingReplyPersistsAndReopensTheActualConversation() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: FakeSpeechPlaybackProvider(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        let navigator = PickyHubNavigator()
        let coordinator = PickyOnboardingCoordinator(store: store, companion: manager, settingsStore: settings, navigator: navigator)
        manager.applyAgentEvent(.mainAgentModelsSnapshot([onboardingModel]))
        coordinator.refreshReadiness()
        store.confirmPermissions()
        store.beginPractice()
        #expect(await manager.sendDirectMessage("summarize the sample"))
        #expect(client.submissions.count == 1)
        let contextID = try #require(client.submissions.first?.context.id)
        let preamble = PickyMainAgentMessage(role: .assistant, text: "Checking the sample…", createdAt: Date(timeIntervalSince1970: 1_800_000_001))
        manager.applyAgentEvent(.mainMessageAppended(preamble))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: contextID, text: preamble.text, replyKind: .main, isFinal: false)))
        manager.applyAgentEvent(.mainTurnSettled(contextId: contextID, isFinal: false))
        #expect(store.requestState == .waitingForReply)
        #expect(!store.hasCompletedFirstRequest)
        let reply = PickyMainAgentMessage(role: .assistant, text: "Four days in Seoul.", createdAt: Date(timeIntervalSince1970: 1_800_000_002.125))
        manager.applyAgentEvent(.mainMessageAppended(reply))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: "unrelated", text: reply.text, replyKind: .main)))
        #expect(!store.hasCompletedFirstRequest)

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: contextID, text: reply.text, replyKind: .main, isFinal: true)))
        coordinator.openConversation()
        await store.flushPersistence()

        #expect(navigator.selectedPage == .conversation)
        #expect(navigator.pendingConversationReplyDate == reply.createdAt)
        let restored = PickyOnboardingStore(settingsStore: settings)
        restored.restoreReply(from: manager.mainConversation.messages)
        #expect(restored.hasCompletedFirstRequest)
        #expect(restored.firstReplyDate == reply.createdAt)
        #expect(restored.firstReplyText == reply.text)
        #expect(!restored.isPresented)
        #expect(client.submissions.count == 1)
    }

    @Test func onboardingCancelledRequestCannotCompleteFromALateReply() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: FakeSpeechPlaybackProvider(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        manager.onboarding = PickyOnboardingRequestTracker(store: store)
        store.updateReadiness(.allReady())
        store.beginPractice()
        #expect(await manager.sendDirectMessage("summarize the sample"))
        #expect(await manager.cancelMainTurn())
        let contextID = try #require(client.submissions.first?.context.id)
        let reply = PickyMainAgentMessage(role: .assistant, text: "Late response", createdAt: Date(timeIntervalSince1970: 1_800_000_003))
        manager.applyAgentEvent(.mainMessageAppended(reply))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: contextID, text: reply.text, replyKind: .main)))
        await store.flushPersistence()
        #expect(!store.hasCompletedFirstRequest)
        #expect(settings.load().onboardingProgress.firstReplyDate == nil)
    }

    @Test(arguments: [PickyQuickReplyKind.error, .main, .taskCompletion, .pickleCompletion])
    func onboardingFailedReplyNeverCountsAsFirstSuccess(kind: PickyQuickReplyKind) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: FakeSpeechPlaybackProvider(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        manager.onboarding = PickyOnboardingRequestTracker(store: store)
        store.updateReadiness(.allReady())
        store.beginPractice()
        #expect(await manager.sendDirectMessage("summarize the sample"))
        let contextID = try #require(client.submissions.first?.context.id)
        let presentation = kind == .main ? PickyMessagePresentation(code: .providerAuthRequired) : nil
        manager.applyAgentEvent(.mainMessageAppended(PickyMainAgentMessage(
            role: .assistant, text: "request failed", createdAt: Date(timeIntervalSince1970: 1_800_000_004), presentation: presentation
        )))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: contextID, text: "request failed", replyKind: kind, presentation: presentation,
            isError: kind == .taskCompletion || kind == .pickleCompletion ? true : nil
        )))
        await store.flushPersistence()
        #expect(!store.hasCompletedFirstRequest)
        #expect(settings.load().onboardingProgress.firstReplyDate == nil)
        if case .failed = store.requestState {} else { Issue.record("A failed request must offer recovery") }
    }

    @Test func onboardingSampleArmsPracticeOnlyAfterThePageOpenedAndRetryReturnsToInstructions() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        var opened: [URL] = []
        var canOpen = false
        var hasSample = true
        let sample = URL(fileURLWithPath: "/tmp/onboarding-sample.html")
        let coordinator = PickyOnboardingCoordinator(
            store: store,
            companion: manager,
            settingsStore: settings,
            navigator: PickyHubNavigator(),
            environment: .init(
                sampleURL: { hasSample ? sample : nil },
                openURL: { url in
                    opened.append(url)
                    return canOpen
                }
            )
        )
        manager.applyAgentEvent(.mainAgentModelsSnapshot([onboardingModel]))
        coordinator.refreshReadiness()
        #expect(store.stage == .ready)

        // A page that cannot open never arms the practice, and the user is told.
        coordinator.actions.openSamplePage()
        #expect(!store.isPracticing)
        #expect(store.stage == .ready)
        #expect(store.sampleOpenFailure != nil)
        hasSample = false
        coordinator.actions.openSamplePage()
        #expect(opened.count == 1)
        #expect(store.sampleOpenFailure != nil)

        hasSample = true
        canOpen = true
        coordinator.actions.openSamplePage()
        #expect(opened == [sample, sample])
        #expect(store.isPracticing)
        #expect(store.sampleOpenFailure == nil)

        // A failed request returns to the instructions only once the page reopened.
        let input = UUID()
        store.beginRequest(inputID: input)
        store.requestFailed(inputID: input, message: "offline")
        canOpen = false
        coordinator.actions.retryPractice()
        #expect(store.requestState == .failed("offline"))
        #expect(store.sampleOpenFailure != nil)

        canOpen = true
        coordinator.actions.retryPractice()
        #expect(store.requestState == .idle)
        #expect(store.sampleOpenFailure == nil)
    }

    @Test func onboardingExampleIsCopiedOnlyOnClickAndNeverSent() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        var copied: [String] = []
        let coordinator = PickyOnboardingCoordinator(
            store: PickyOnboardingStore(settingsStore: settings),
            companion: manager,
            settingsStore: settings,
            navigator: PickyHubNavigator(),
            environment: .init(copyText: { copied.append($0) })
        )
        #expect(copied.isEmpty)
        coordinator.actions.copyExample()
        #expect(copied == [L10n.t("onboarding.practice.example.text")])
        #expect(client.submissions.isEmpty)
        #expect(client.commands.isEmpty)
    }

    @Test func onboardingModelRefreshKeepsAUsableListButFreshLookupWaitsAndRealFailureIsReported() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        let coordinator = PickyOnboardingCoordinator(
            store: store, companion: manager, settingsStore: settings, navigator: PickyHubNavigator()
        )

        manager.mainConversation.beginLoadingModelOptions()
        coordinator.refreshReadiness()
        #expect(store.readiness.modelState == .checking)
        manager.mainConversation.failLoadingModelOptions(message: "offline")
        coordinator.refreshReadiness()
        #expect(store.readiness.modelState == .failed("offline"))

        manager.applyAgentEvent(.mainAgentModelsSnapshot([onboardingModel]))
        manager.mainConversation.beginLoadingModelOptions()
        coordinator.refreshReadiness()
        #expect(store.readiness.modelState == .ready)
        manager.handleAgentClientDisconnected()
        coordinator.refreshReadiness()
        #expect(store.readiness.modelState == .ready, "A daemon disconnect does not mean the account was disconnected")

        manager.applyAgentEvent(.mainAgentModelsSnapshot([]))
        coordinator.refreshReadiness()
        #expect(store.readiness.modelState == .missing)
    }

    @Test func onboardingVoiceChoiceOpensTheGuidesFeed() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        let navigator = PickyHubNavigator()
        var shown = false
        let coordinator = PickyOnboardingCoordinator(
            store: PickyOnboardingStore(settingsStore: settings), companion: manager, settingsStore: settings, navigator: navigator
        )
        coordinator.showHub = { shown = true }
        coordinator.openVoicePractice()
        #expect(navigator.selectedPage == .guides)
        #expect(shown)
    }

    @Test func onboardingTurnThatSettlesWithoutAReplyLeavesRecoveryInsteadOfWaiting() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try onboardingSettings(at: root)
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: FakeSpeechPlaybackProvider(),
            initialSettings: settings.load(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        defer { manager.stop() }
        let store = PickyOnboardingStore(settingsStore: settings)
        manager.onboarding = PickyOnboardingRequestTracker(store: store)
        store.updateReadiness(.allReady())
        store.beginPractice()
        #expect(await manager.sendDirectMessage("summarize the sample"))
        let contextID = try #require(client.submissions.first?.context.id)
        #expect(store.requestState == .waitingForReply)

        manager.applyAgentEvent(.mainTurnSettled(contextId: contextID, isFinal: false))
        #expect(store.requestState == .waitingForReply)
        manager.applyAgentEvent(.mainTurnSettled(contextId: contextID, isFinal: true))
        if case .failed = store.requestState {} else { Issue.record("A turn that ended without a reply must offer recovery") }
        #expect(!store.hasCompletedFirstRequest)
    }

    private var onboardingModel: PickyMainAgentModelOption {
        PickyMainAgentModelOption(provider: "test", modelId: "sample", displayName: "Sample", pattern: "test/sample")
    }

    private func onboardingSettings(at root: URL) throws -> PickySettingsStore {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = root.path
        settings.mainAgentCwd = root.path
        settings.worktreeParent = ""
        settings.piCodingAgentDir = ""
        settings.piBinaryPath = ""
        try store.save(settings)
        return store
    }

    @Test func screenContextDisplayToggleExcludesAndReincludesOneDisplay() {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore()
        )
        let displayID: CGDirectDisplayID = 42

        #expect(manager.isScreenIncludedAsContext(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        ))

        manager.toggleScreenContextDisplay(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        )
        #expect(!manager.isScreenIncludedAsContext(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        ))

        manager.toggleScreenContextDisplay(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        )
        #expect(manager.isScreenIncludedAsContext(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        ))
    }

    @Test func resetScreenContextDisplayOverridesRestoresAutomaticPolicy() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.attachScreenshotsOnlyWhenInked = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings
        )
        let displayID: CGDirectDisplayID = 42

        #expect(!manager.isScreenIncludedAsContext(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        ))
        manager.toggleScreenContextDisplay(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        )
        #expect(manager.isScreenIncludedAsContext(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        ))

        manager.resetScreenContextDisplayOverrides()

        #expect(!manager.isScreenIncludedAsContext(
            displayID: displayID,
            isFocused: true,
            hasInk: false
        ))
    }

    @Test func textInkCapturePassesThroughCaptureContextControlPanels() {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore()
        )
        let controlPoint = CGPoint(x: 240, y: 160)
        manager.setScreenContextControlHitTest { $0 == controlPoint }

        #expect(manager.shouldPassThroughInkMouseEvent(point: controlPoint, source: .text))
        #expect(manager.shouldPassThroughInkMouseEvent(point: controlPoint, source: .voice))
    }

    @Test func inkCaptureUpdatesPreserveStrokesAndClearOnCancellation() async throws {
        let ink = FakeInkCaptureCoordinator()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            inkCaptureCoordinator: ink
        )
        let drawing = PickyInkOverlayState(
            isActive: true, source: .text,
            virtualCursorGlobalPoint: CGPoint(x: 30, y: 40),
            strokes: [PickyInkOverlayStroke(
                id: "stroke", points: [CGPoint(x: 10, y: 20), CGPoint(x: 30, y: 40)],
                strokeWidth: 8, opacity: 0.34
            )],
            didCrossThreshold: true,
            thresholdFeedbackGlobalPoint: CGPoint(x: 30, y: 40), cursorTrailPoints: []
        )
        ink.onStateChange(drawing)
        try await waitUntil { manager.inkOverlayState == drawing }
        #expect(manager.overlayVisibility.overlayVisibilityReasons.contains(.activeInkCapture))

        ink.onStateChange(.inactive)
        try await waitUntil { manager.inkOverlayState == .inactive }
        #expect(!manager.overlayVisibility.overlayVisibilityReasons.contains(.activeInkCapture))
        manager.stop()
    }

    @Test func stopHidesTheOverlayThroughItsVisibilityOwner() {
        // `stop()` used to hide the overlay window directly, which left the
        // visibility owner reporting a visible overlay that no longer existed.
        let ink = FakeInkCaptureCoordinator()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            inkCaptureCoordinator: ink
        )
        ink.onStateChange(PickyInkOverlayState(
            isActive: true, source: .text, virtualCursorGlobalPoint: CGPoint(x: 1, y: 2),
            strokes: [], didCrossThreshold: false, thresholdFeedbackGlobalPoint: nil, cursorTrailPoints: []
        ))
        #expect(manager.overlayVisibility.isOverlayVisible)

        manager.stop()

        #expect(!manager.overlayVisibility.isOverlayVisible)
        #expect(manager.overlayVisibility.overlayVisibilityReasons.isEmpty)
    }

    @Test func restartedCompanionStillReleasesTheCursorOnATerminalTransition() throws {
        // `stop()` drops the projection subscription, so a Companion that is
        // stopped and started again must re-subscribe. The app binds the
        // publisher once, before the view model consumes its first event.
        let (manager, viewModel) = makeProjectionWiredCompanion()
        apply(events.snapshotEnvelope(session: session(id: "pickle-restart", status: .running)), to: viewModel)
        manager.stop()
        manager.start()

        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-restart")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "진행 상황")
        #expect(manager.voiceState == .processing)

        apply(statusTransactionEnvelope(sessionID: "pickle-restart", status: .completed), to: viewModel)

        #expect(manager.voiceState == .idle)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        manager.stop()
    }

    @Test func pointerUpdatesDoNotInvalidateGlobalCompanionObservers() {
        let ink = FakeInkCaptureCoordinator()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            inkCaptureCoordinator: ink
        )
        var globalUpdates = 0
        let observation = manager.objectWillChange.sink { globalUpdates += 1 }
        func pointerState(_ x: CGFloat) -> PickyInkOverlayState {
            PickyInkOverlayState(
                isActive: true, source: .text, virtualCursorGlobalPoint: CGPoint(x: x, y: 20),
                strokes: [], didCrossThreshold: false, thresholdFeedbackGlobalPoint: nil, cursorTrailPoints: []
            )
        }
        ink.onStateChange(pointerState(0))
        let updatesAfterBegin = globalUpdates
        #expect(manager.overlayVisibility.overlayVisibilityReasons.contains(.activeInkCapture))
        for x in 1...100 { ink.onStateChange(pointerState(CGFloat(x))) }

        #expect(manager.inkOverlayState.virtualCursorGlobalPoint == CGPoint(x: 100, y: 20))
        #expect(globalUpdates == updatesAfterBegin)
        ink.onStateChange(.inactive)
        #expect(!manager.overlayVisibility.overlayVisibilityReasons.contains(.activeInkCapture))
        #expect(manager.inkOverlayStore.state == .inactive)
        withExtendedLifetime(observation) {}
        manager.stop()
    }

    @Test func pttDoesNotOverlapAnInFlightQuickInputSubmission() {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore()
        )
        manager.quickInputPanelManager.viewModelForTesting.isSending = true

        manager.handleShortcutTransition(.pressed)

        #expect(manager.voiceState == .idle)
        manager.stop()
    }

    @MainActor
    private final class FakeMeetingShortcut: PickyVirtualMeetingShortcutTarget {
        var shortcutConversation: PickyVoiceShortcutRoutePolicy.Conversation = .none
        var onConversationStarts: (() -> Void)?
        var keys: [Bool] = []
        var holds: [Bool] = []
        func conversationPushToTalk(_ isDown: Bool) { keys.append(isDown) }
        func conversationHoldListening(_ held: Bool) { holds.append(held) }
    }

    @Test func aPushToTalkVirtualMeetingTakesTheShortcutAndTheMainVoiceStateIsUntouched() {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        defer { manager.stop() }
        let meeting = FakeMeetingShortcut()
        meeting.shortcutConversation = .pushToTalk
        manager.virtualMeetingShortcut = meeting

        manager.handleShortcutTransition(.pressed)
        #expect(meeting.keys == [true])
        #expect(!manager.isPushToTalkShortcutHeld && manager.voiceState == .idle && manager.interactionVoiceInputID == nil)
        // The meeting paused while the key was down: the release still goes to the meeting.
        meeting.shortcutConversation = .none
        manager.controlPushToTalkFromExternal(action: .release)
        #expect(meeting.keys == [true, false])
        #expect(!manager.isPushToTalkShortcutHeld && manager.voiceState == .idle)
    }

    /// The main Picky saying something aloud, with a virtual meeting attached.
    private func mainPickySpeaking() async throws -> (CompanionManager, FakeVoiceClient, FakeSpeechPlaybackProvider, FakeMeetingShortcut) {
        let providerFactory = FakeVoiceProviderFactory()
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: deterministicVoiceSettings(),
            transcriptionProviderFactory: { providerFactory.makeTranscriptionProvider(settings: $0) },
            speechPlaybackProviderFactory: { providerFactory.makeSpeechPlaybackProvider(settings: $0) },
            interactionTimerScheduler: FakeInteractionTimerScheduler()
        )
        let speech = try #require(providerFactory.speechProviders.first)
        let meeting = FakeMeetingShortcut()
        manager.virtualMeetingShortcut = meeting
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-meeting", text: "가상 회의를 시작했어요.", originSource: .cli, replyKind: .main
        )))
        try await waitUntil { speech.isSpeaking }
        return (manager, client, speech, meeting)
    }

    @Test func aVirtualMeetingThatStartsStopsTheMainPickysSpokenReply() async throws {
        // "메인 Picky에게 말로 시켜 시작": the main Picky is still saying that it started the meeting when the persona opens.
        let (manager, client, speech, meeting) = try await mainPickySpeaking()
        defer { manager.stop() }

        meeting.onConversationStarts?()

        #expect(!speech.isSpeaking)
        #expect(!client.calls.contains("send:abortMainAgent"))
    }

    @Test func aPressIntoAPushToTalkVirtualMeetingStopsTheMainPickysSpeechOnly() async throws {
        let (manager, client, speech, meeting) = try await mainPickySpeaking()
        defer { manager.stop() }
        meeting.shortcutConversation = .pushToTalk

        manager.handleShortcutTransition(.pressed)

        #expect(!speech.isSpeaking)
        #expect(meeting.keys == [true])
        // Only the sound stopped: the main Picky's input was not opened and its turn was not cancelled.
        #expect(!manager.isPushToTalkShortcutHeld && manager.interactionVoiceInputID == nil)
        #expect(!client.calls.contains("send:abortMainAgent"))
        manager.handleShortcutTransition(.released)
        #expect(meeting.keys == [true, false])
    }

    @Test func aHandsFreeVirtualMeetingLeavesTheShortcutToTheMainPickyAndStopsListeningMeanwhile() {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        defer { manager.stop() }
        let meeting = FakeMeetingShortcut()
        meeting.shortcutConversation = .handsFree
        manager.virtualMeetingShortcut = meeting

        manager.handleShortcutTransition(.pressed)
        #expect(meeting.holds == [true] && meeting.keys.isEmpty)
        #expect(manager.isPushToTalkShortcutHeld && manager.interactionVoiceInputID != nil)
        manager.handleShortcutTransition(.released)
        #expect(meeting.holds == [true, false])
        #expect(!manager.isPushToTalkShortcutHeld)
    }

    @Test func releasingPushToTalkMovesTheFrozenCursorToWhereTheInkCaptureEnded() {
        // The capture swallows mouse motion, which pins the system cursor to the
        // press point; the release must ask for the warp so the bubble, the
        // mascot, and the screen context follow the release point.
        let ink = FakeInkCaptureCoordinator()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            inkCaptureCoordinator: ink
        )
        defer { manager.stop() }

        manager.handleShortcutTransition(.pressed)
        #expect(ink.beginCalls.map(\.source) == [.voice])
        manager.handleShortcutTransition(.released)

        #expect(ink.finishWarpRequests == [true])
    }

    @Test func aShortcutResetReleasesTheKeyTheVirtualMeetingHadSoTheNextPressGoesToTheMainPicky() {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        defer { manager.stop() }
        let meeting = FakeMeetingShortcut()
        meeting.shortcutConversation = .pushToTalk
        manager.virtualMeetingShortcut = meeting
        manager.handleShortcutTransition(.pressed)

        // The shortcut monitor forgot the key (the user started recording a new shortcut); the meeting ended meanwhile.
        manager.resetVoiceShortcutRoute()
        meeting.shortcutConversation = .none
        #expect(meeting.keys == [true, false])

        manager.handleShortcutTransition(.pressed)
        #expect(manager.isPushToTalkShortcutHeld && meeting.keys == [true, false])
        manager.handleShortcutTransition(.released)
    }

    @Test func productionPTTPreservesDisplayOverridesAcrossReleaseAndFallbackCapture() async throws {
        let client = FakeVoiceClient()
        var capturedOverrides: PickyScreenContextDisplayOverrides = [:]
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator { overrides in
                capturedOverrides = overrides
            }
        )

        manager.handleShortcutTransition(.pressed)
        manager.toggleScreenContextDisplay(displayID: 42, isFocused: true, hasInk: false)
        manager.handleShortcutTransition(.released)
        manager.submitTranscriptToPickyAgent(transcript: "화면 제외 확인")

        try await waitUntil { !client.submissions.isEmpty }
        #expect(capturedOverrides[42] == .excluded)
        #expect(manager.screenContextDisplayOverrides.isEmpty)
        manager.stop()
    }

    @Test func productionPTTWithScreenContextTargetSendsFollowUpWhenConfigured() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "pickle-target"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: [screenshot(path: "/tmp/picky/ptt-follow-up.jpg")]),
            armedPickleDispatchMode: .followUp
        )

        manager.handleShortcutTransition(.pressed)
        manager.submitTranscriptToPickyAgent(transcript: "계속 진행해줘")

        try await waitUntil { client.deliveries.contains { $0.sessionId == "pickle-target" } }
        let command = try #require(client.deliveries.first { $0.sessionId == "pickle-target" })
        #expect(command.type == .followUp)
        #expect(command.text == "계속 진행해줘")
        #expect(command.visualDslEnabled == true)
        manager.stop()
    }

    @Test func pushToTalkKeyDownWithAPickleTargetWakesItsChildAndMainTargetWakesNothing() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "pickle-target"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: .followUp
        )
        defer { manager.stop() }

        manager.handleShortcutTransition(.pressed)
        try await waitUntil { client.commands.contains { $0.type == .warmSession } }
        let hints = client.commands.filter { $0.type == .warmSession }
        #expect(hints.map(\.sessionId) == ["pickle-target"])

        let mainClient = FakeVoiceClient()
        let mainManager = CompanionManager(
            agentClient: mainClient,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        defer { mainManager.stop() }
        mainManager.handleShortcutTransition(.pressed)
        try await Task.sleep(for: .milliseconds(100))
        #expect(!mainClient.commands.contains { $0.type == .warmSession })
    }

    @Test func quickInputScreenButtonCountsAttachedDisplaysAndTogglesTheWholeRequest() async throws {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.screenContextScope = .allScreens
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            inkCaptureCoordinator: FakeInkCaptureCoordinator()
        )
        manager.quickInputScreenContext.displays = {
            [.init(id: 1, frame: CGRect(x: 0, y: 0, width: 1000, height: 800)),
             .init(id: 2, frame: CGRect(x: 1000, y: 0, width: 1000, height: 800))]
        }
        manager.start()
        defer { manager.stop() }
        let input = manager.quickInputPanelManager.viewModelForTesting
        #expect(input.screenContextIncludedCount == nil)

        // Opened on display 1 with both displays attached: the button shows 2.
        manager.quickInputDoubleTapDetector.eventPublisher.send(QuickInputDoubleTapEvent(mouseLocation: CGPoint(x: 100, y: 100)))
        try await waitUntil { input.screenContextIncludedCount == 2 }
        #expect(manager.quickInputScreenContext.displayID == 1)

        // Any display attached: one click removes every display.
        input.toggleScreenContext()
        #expect(input.screenContextIncludedCount == 0)
        #expect(manager.screenContextDisplayOverrides == [1: .excluded, 2: .excluded])

        // Nothing attached: the next click brings back only Quick Input's display.
        input.toggleScreenContext()
        #expect(input.screenContextIncludedCount == 1)
        #expect(manager.screenContextDisplayOverrides == [1: .included, 2: .excluded])

        // Closing ends the per-request choice and hides the button.
        manager.quickInputPanelManager.dismiss()
        #expect(input.screenContextIncludedCount == nil)
        #expect(manager.screenContextDisplayOverrides.isEmpty)
        #expect(manager.quickInputScreenContext.displayID == nil)
    }

    @Test func quickInputOpenedForAPickleWakesItsChildOnceAndMainNotAtAll() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: false)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            inkCaptureCoordinator: FakeInkCaptureCoordinator()
        )
        manager.start()
        defer { manager.stop() }

        manager.quickInputDoubleTapDetector.eventPublisher.send(QuickInputDoubleTapEvent(mouseLocation: .zero))
        try await waitUntil { client.commands.contains { $0.type == .warmSession } }
        manager.quickInputPanelManager.dismiss()
        selection.setScreenContextTarget(sessionID: nil, sticky: false)
        manager.quickInputDoubleTapDetector.eventPublisher.send(QuickInputDoubleTapEvent(mouseLocation: .zero))
        try await Task.sleep(for: .milliseconds(150))

        #expect(client.commands.filter { $0.type == .warmSession }.map(\.sessionId) == ["pickle-target"])
    }

    @Test func productionPTTWithScreenContextTargetSendsSteerWhenConfigured() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "pickle-target"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: [screenshot(path: "/tmp/picky/ptt-steer.jpg")]),
            armedPickleDispatchMode: .steer
        )

        manager.handleShortcutTransition(.pressed)
        manager.submitTranscriptToPickyAgent(transcript: "방향을 바꿔줘")

        try await waitUntil { client.deliveries.contains { $0.sessionId == "pickle-target" } }
        let command = try #require(client.deliveries.first { $0.sessionId == "pickle-target" })
        #expect(command.type == .steer)
        #expect(command.text == "방향을 바꿔줘")
        #expect(command.visualDslEnabled == true)
        manager.stop()
    }

    /// The Host tells the app that another client deleted a session without closing the connection, so there is no
    /// bootstrap to carry the removal: a voice input already aimed at that session must still not go there.
    @Test func aSessionAnotherClientDeletedInvalidatesAVoiceInputAimedAtIt() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "removed-pickle"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: .steer
        )

        manager.handleShortcutTransition(.pressed)
        let inputID = try #require(manager.interactionVoiceInputID)
        manager.applyAgentEvent(.sessionProjectionRemoved(sessionId: "removed-pickle"))
        try await waitUntil { manager.invalidatedVoiceInputIDs.contains(inputID) }
        manager.submitTranscriptToPickyAgent(transcript: "이 대상은 이미 삭제됨")

        try await settle()
        #expect(!client.commands.contains { $0.sessionId == "removed-pickle" && ($0.type == .steer || $0.type == .followUp) })
        #expect(client.submissions.isEmpty)
        #expect(manager.latestAgentSessionSummary == L10n.t("error.voice.targetRemoved"))
        manager.stop()
    }

    @Test func projectionBootstrapEventInvalidatesCapturedPTTTargetWithoutRoutingTranscriptToMain() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "removed-pickle"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: .steer
        )
        manager.bindAgentEvents()

        manager.handleShortcutTransition(.pressed)
        let inputID = try #require(manager.interactionVoiceInputID)
        client.emit(.sessionProjectionBootstrapCompletion(
            removedSessionIDs: ["removed-pickle"]))
        try await waitUntil { manager.invalidatedVoiceInputIDs.contains(inputID) }
        manager.submitTranscriptToPickyAgent(transcript: "이 대상은 이미 삭제됨")

        try await settle()
        #expect(!client.commands.contains { $0.sessionId == "removed-pickle" && ($0.type == .steer || $0.type == .followUp) })
        #expect(client.submissions.isEmpty)
        #expect(manager.voiceInputTargetSnapshotsByInputID[inputID] == nil)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        #expect(manager.latestAgentSessionSummary == L10n.t("error.voice.targetRemoved"))
        manager.stop()
    }

    @Test func projectionRemovalClearsTombstoneAfterLateContextCaptureSettles() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "removed-pickle"
        let captureGate = FakeCaptureGate()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureGate: captureGate),
            armedPickleDispatchMode: .followUp
        )

        manager.handleShortcutTransition(.pressed)
        let inputID = try #require(manager.interactionVoiceInputID)
        manager.submitTranscriptToPickyAgent(transcript: "늦은 캡처")
        try await captureGate.waitUntilEntered()
        manager.applyAgentClientEvent(.sessionProjectionBootstrapCompletion(
            removedSessionIDs: ["removed-pickle"]))
        await captureGate.release()

        try await waitUntil { manager.interactionVoiceInputID == nil }
        #expect(!manager.invalidatedVoiceInputIDs.contains(inputID))
        #expect(!client.deliveries.contains { $0.sessionId == "removed-pickle" })
        #expect(client.submissions.isEmpty)
        #expect(manager.latestAgentSessionSummary == L10n.t("error.voice.targetRemoved"))
        manager.stop()
    }

    @Test func unrelatedAndDuplicateProjectionRemovalPreserveCapturedPTTTarget() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "kept-pickle"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: .followUp
        )

        manager.handleShortcutTransition(.pressed)
        let inputID = try #require(manager.interactionVoiceInputID)
        manager.applyAgentClientEvent(.sessionProjectionBootstrapCompletion(
            removedSessionIDs: ["unrelated-pickle"]))
        manager.applyAgentClientEvent(.sessionProjectionBootstrapCompletion(
            removedSessionIDs: ["unrelated-pickle"]))
        manager.submitTranscriptToPickyAgent(transcript: "계속 진행해줘")

        try await waitUntil { client.deliveries.contains { $0.sessionId == "kept-pickle" } }
        let command = try #require(client.deliveries.first { $0.sessionId == "kept-pickle" })
        #expect(command.type == .followUp)
        #expect(manager.voiceInputTargetSnapshotsByInputID[inputID] == nil)
        manager.stop()
    }

    @Test func newerPTTPressKeepsOlderSnapshotUntilItsEffectSettles() throws {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        let olderInputID = UUID()
        let olderSnapshot = PickyVoiceInputTargetSnapshot(
            inputID: olderInputID,
            target: .pickle(
                sessionID: "pickle-older",
                origin: .armed(dispatchMode: .steer, sticky: false, revision: 7)
            )
        )
        manager.interactionVoiceInputID = olderInputID
        manager.voiceInputTargetSnapshotsByInputID[olderInputID] = olderSnapshot

        manager.handleShortcutTransition(.pressed)

        #expect(manager.voiceInputTargetSnapshotsByInputID[olderInputID] == olderSnapshot)
        let newerInputID = try #require(manager.interactionVoiceInputID)
        #expect(newerInputID != olderInputID)
        manager.stop()
    }

    @Test func dictationErrorDoesNotClearSamePickleRearmedAtNewerRevision() async throws {
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: false)
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )

        manager.bindDictationErrors()
        manager.handleShortcutTransition(.pressed)
        let failedInputID = try #require(manager.interactionVoiceInputID)
        selection.setScreenContextTarget(sessionID: nil, sticky: false)
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: true)
        let newerRevision = selection.screenContextTargetRevision

        manager.buddyDictationManager.reportSessionError("dictation failed", inputID: failedInputID)

        try await waitUntil { manager.interactionVoiceInputID == nil }
        #expect(selection.screenContextTargetSessionID == "pickle-target")
        #expect(selection.screenContextTargetSticky == true)
        #expect(selection.screenContextTargetRevision == newerRevision)
        #expect(manager.voiceInputTargetSnapshotsByInputID[failedInputID] == nil)
        manager.stop()
    }

    /// A press that ends without a transcript (no speech, STT or microphone
    /// failure) sent nothing, so a pinned or one-shot armed Pickle must stay
    /// the target of the next input instead of falling back to main Picky.
    @Test(arguments: [true, false])
    func voiceInputFailingBeforeTranscriptKeepsArmedTarget(sticky: Bool) async throws {
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: sticky)
        let armedRevision = selection.screenContextTargetRevision
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )

        manager.bindDictationErrors()
        manager.handleShortcutTransition(.pressed)
        let failedInputID = try #require(manager.interactionVoiceInputID)
        #expect(manager.voiceInputTargetSnapshotsByInputID[failedInputID]?.sessionID == "pickle-target")

        manager.buddyDictationManager.reportSessionError(
            L10n.t("dictation.noSpeech"),
            inputID: failedInputID
        )

        try await waitUntil { manager.interactionVoiceInputID == nil }
        #expect(selection.screenContextTargetSessionID == "pickle-target")
        #expect(selection.screenContextTargetSticky == sticky)
        #expect(selection.screenContextTargetRevision == armedRevision)
        #expect(manager.voiceInputTargetSnapshotsByInputID[failedInputID] == nil)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        manager.stop()
    }

    /// Apple Speech refusing with kLSRErrorDomain 201 (macOS Dictation off)
    /// tells the user the cause in the reply bubble, and the session event the
    /// HUD toast follows carries the action that opens the Dictation setting.
    @Test func voiceInputRefusedBecauseDictationIsOffNamesTheCauseAndOffersTheSetting() async throws {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        var notices: [BuddyDictationRecoveryNotice] = []
        let subscription = manager.buddyDictationManager.sessionEventPublisher
            .compactMap(\.recoveryNotice)
            .sink { notices.append($0) }
        defer { subscription.cancel() }

        manager.bindDictationErrors()
        manager.handleShortcutTransition(.pressed)
        let failedInputID = try #require(manager.interactionVoiceInputID)
        let recognizerError = NSError(domain: "kLSRErrorDomain", code: 201, userInfo: [NSLocalizedDescriptionKey: "Siri and Dictation are disabled"])
        manager.buddyDictationManager.reportSessionFailure(
            BuddyDictationFailurePresentation.make(from: recognizerError, fallback: "couldn't transcribe that. try again."),
            inputID: failedInputID
        )

        let expected = L10n.t("dictation.appleSpeech.dictationDisabled")
        try await waitUntil { manager.latestAgentSessionSummary == expected }
        #expect(manager.interactionVoiceInputID == nil)
        #expect(notices.map(\.recovery) == [.openDictationSettings])
        manager.stop()
    }

    @Test func staleDictationErrorOnlyRetiresItsOwnSnapshot() throws {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        manager.bindDictationErrors()
        let olderInputID = UUID()
        let newerInputID = UUID()
        manager.voiceInputTargetSnapshotsByInputID[olderInputID] = PickyVoiceInputTargetSnapshot(
            inputID: olderInputID,
            target: .pickle(sessionID: "pickle-old", origin: .unarmed)
        )
        let newerSnapshot = PickyVoiceInputTargetSnapshot(
            inputID: newerInputID,
            target: .pickle(sessionID: "pickle-new", origin: .unarmed)
        )
        manager.voiceInputTargetSnapshotsByInputID[newerInputID] = newerSnapshot
        manager.interactionVoiceInputID = newerInputID
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-new", caller: #function)

        manager.buddyDictationManager.reportSessionError("stale failure", inputID: olderInputID)

        #expect(manager.interactionVoiceInputID == newerInputID)
        #expect(manager.voiceInputTargetSnapshotsByInputID[olderInputID] == nil)
        #expect(manager.voiceInputTargetSnapshotsByInputID[newerInputID] == newerSnapshot)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "pickle-new")
        manager.stop()
    }

    @Test func discardedVoiceInputRetiresCurrentSnapshotWithoutClearingArmedTarget() {
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-armed", sticky: true)
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )
        let inputID = UUID()
        manager.interactionVoiceInputID = inputID
        manager.voiceInputTargetSnapshotsByInputID[inputID] = PickyVoiceInputTargetSnapshot(
            inputID: inputID,
            target: .pickle(
                sessionID: "pickle-armed",
                origin: .armed(
                    dispatchMode: .followUp,
                    sticky: true,
                    revision: selection.screenContextTargetRevision
                )
            )
        )
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-armed", caller: #function)

        manager.handleDictationSessionEvent(.discarded(inputID: inputID))

        #expect(manager.interactionVoiceInputID == nil)
        #expect(manager.voiceInputTargetSnapshotsByInputID[inputID] == nil)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        #expect(selection.screenContextTargetSessionID == "pickle-armed")
        manager.stop()
    }

    @Test func rearmingSamePickleDuringVoiceTurnPreservesNewerTargetRevision() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: false)
        let captureGate = FakeCaptureGate()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureGate: captureGate),
            armedPickleDispatchMode: .followUp
        )

        manager.handleShortcutTransition(.pressed)
        manager.submitTranscriptToPickyAgent(transcript: "이전 입력")
        try await captureGate.waitUntilEntered()

        selection.setScreenContextTarget(sessionID: nil, sticky: false)
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: false)
        let newerRevision = selection.screenContextTargetRevision
        await captureGate.release()

        try await waitUntil { client.commands.contains { $0.sessionId == "pickle-target" } }
        #expect(selection.screenContextTargetSessionID == "pickle-target")
        #expect(selection.screenContextTargetRevision == newerRevision)
        manager.stop()
    }

    /// A capture macOS refused must not be reported as an agent connection
    /// problem: the reply names the permission, nothing is sent, and the
    /// screen-content grant is forgotten so Picky Hub asks for it again.
    @Test func voiceInputWhoseScreenCaptureIsRefusedNamesThePermission() async throws {
        let client = FakeVoiceClient()
        var forgotScreenContent = false
        let permissions = grantedPermissionMonitor(onForgetScreenContent: { forgotScreenContent = true })
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureError: screenCaptureDeclinedError()),
            permissions: permissions
        )

        manager.handleShortcutTransition(.pressed)
        manager.submitTranscriptToPickyAgent(transcript: "이 화면 설명해줘")

        let expected = L10n.t("error.screenCapture.permissionDenied")
        try await waitUntil { manager.latestAgentSessionSummary == expected }
        #expect(client.submissions.isEmpty)
        #expect(!client.commands.contains { $0.type == .followUp || $0.type == .steer })
        #expect(!permissions.hasScreenContent)
        #expect(forgotScreenContent)
        manager.stop()
    }

    @Test func voiceInputWithUnrecognizedCaptureErrorUsesLocalizedContextFailure() async throws {
        let client = FakeVoiceClient()
        let permissions = grantedPermissionMonitor()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(
                captureError: NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
            ),
            permissions: permissions
        )

        manager.handleShortcutTransition(.pressed)
        manager.submitTranscriptToPickyAgent(transcript: "요약해줘")

        let expected = L10n.t("error.directMessage.contextEmpty")
        try await waitUntil { manager.latestAgentSessionSummary == expected }
        #expect(client.submissions.isEmpty)
        #expect(permissions.hasScreenContent)
        manager.stop()
    }

    @Test func textRequestWhoseScreenCaptureIsRefusedNamesThePermission() async throws {
        let client = FakeVoiceClient()
        let permissions = grantedPermissionMonitor()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureError: screenCaptureDeclinedError()),
            permissions: permissions
        )

        let sent = await manager.sendDirectMessage("이 화면 요약해줘", source: .quickInput)

        #expect(sent == false)
        #expect(manager.directMessageError == L10n.t("error.screenCapture.permissionDenied"))
        #expect(client.submissions.isEmpty)
        #expect(!permissions.hasScreenContent)
        manager.stop()
    }

    /// Regression: after "Dismiss" on the cancel pill, a Quick Input turn that went on to answer
    /// left the cursor loading and the pill up. agentd ends an answering turn with its final
    /// quickReply and sends no mainTurnSettled, and the dismissed reply was dropped whole.
    @Test func dismissedQuickInputReplyStillEndsTheWaitWithoutShowingIt() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            permissions: grantedPermissionMonitor()
        )
        defer { manager.stop() }
        #expect(await manager.sendDirectMessage("로그 확인해줘", source: .quickInput))
        let contextID = try #require(client.submissions.first?.context.id)
        #expect(manager.isWaitingForCursorResponse)

        manager.dismissMainTurnReply()
        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: contextID, text: "로그를 확인해 볼게요.", originSource: .text, replyKind: .main, sessionId: nil
        )))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: contextID, text: "로그를 확인해 볼게요. 원인을 찾았어요.", originSource: .text, replyKind: .main,
            didStreamNarration: true, isFinal: true
        )))
        try await waitUntil {
            !manager.isWaitingForCursorResponse
                && manager.voiceState == .idle
                && manager.pendingAgentResponseStartedAt == nil
        }

        #expect(!manager.isWaitingForCursorResponse)
        #expect(manager.voiceState == .idle)
        #expect(manager.pendingAgentResponseStartedAt == nil)
        #expect(speechProvider.spokenUtterances.isEmpty)
        #expect(!manager.isProgressiveResponseVisible)
    }

    @Test func armedPickleTextWhoseScreenCaptureIsRefusedNamesThePermission() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: true)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureError: screenCaptureDeclinedError()),
            permissions: grantedPermissionMonitor()
        )

        let sent = await manager.sendDirectMessage("이어서 해줘", source: .quickInput)

        #expect(sent == false)
        #expect(manager.directMessageError == L10n.t("error.screenCapture.permissionDenied"))
        #expect(!client.commands.contains { $0.sessionId == "pickle-target" })
        manager.stop()
    }

    /// Errors that are not named capture failures keep the delivery message
    /// and its detail, and leave the screen-content grant alone.
    @Test func textRequestWithUnrecognizedCaptureErrorKeepsDeliveryFailureMessage() async throws {
        let permissions = grantedPermissionMonitor()
        let error = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError, userInfo: [NSLocalizedDescriptionKey: "disk full"])
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureError: error),
            permissions: permissions
        )

        let sent = await manager.sendDirectMessage("요약해줘", source: .quickInput)

        #expect(sent == false)
        #expect(manager.directMessageError == L10n.t("error.directMessage.deliverFailed", "disk full"))
        #expect(permissions.hasScreenContent)
        manager.stop()
    }

    /// Push to Talk no longer resolves the Pickle under the pointer. Without an
    /// armed target the utterance must reach the main agent, never a Pickle.
    @Test func pttWithoutArmedTargetSubmitsToMainAgent() async throws {
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )

        manager.handleShortcutTransition(.pressed)
        manager.submitTranscriptToPickyAgent(transcript: "메인에게 보내줘")

        try await waitUntil { client.submissions.contains { $0.transcript == "메인에게 보내줘" } }
        #expect(client.commands.allSatisfy { $0.sessionId == nil })
        manager.stop()
    }

    // Regression: between `stopPushToTalkFromKeyboardShortcut` and the eventual
    // `submitDraftText` -> `submitTranscriptToPickyAgent` callback, the dictation
    // publishers (isKeyboardRecording / isFinalizingTranscript / isPreparingToRecord)
    // can briefly all be false while `pendingAgentResponseStartedAt` is still nil.
    // The reducer reports idle in that window, and the previous implementation
    // cleared `voiceFollowUpSessionIDForCurrentUtterance` from inside
    // `updateVoicePresentation`, racing the response task into routing the voice
    // utterance to Picky instead of the hovered Pickle.
    @Test @MainActor func idleVoicePresentationDoesNotClearPressedHoverIDBeforeSubmit() async {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("session-hovered")
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "session-hovered")

        manager.updateVoicePresentation(
            isKeyboardRecording: false,
            isMicrophoneRecording: false,
            isFinalizing: false,
            isPreparing: false
        )

        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "session-hovered")
    }

    @Test func emptyVoiceFollowUpReceiptClearsProcessingState() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.beginAwaitingAgentResponse()

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "session-selected", message: ""),
            source: "voice-follow-up"
        )

        #expect(manager.voiceState == .idle)
        #expect(manager.latestAgentSessionSummary == L10n.t("directMessage.steerDelivered"))
    }

    @Test func recognizedVoiceFollowUpReceiptKeepsPromptVisibleUntilMinimumDisplayDuration() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.beginAwaitingAgentResponse(recognizedTranscript: "중복되는 느낌이야")

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "session-selected", message: ""),
            source: "voice-follow-up"
        )

        #expect(manager.voiceState == .processing)
        #expect(manager.voicePromptBubbleState == .recognized("중복되는 느낌이야"))
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.preparingResponse"))

        try await waitUntil {
            manager.voiceState == .idle
                && manager.voicePromptBubbleState == .hidden
                && manager.latestAgentSessionSummary == L10n.t("directMessage.steerDelivered")
        }

        #expect(manager.voiceState == .idle)
        #expect(manager.voicePromptBubbleState == .hidden)
        #expect(manager.latestAgentSessionSummary == L10n.t("directMessage.steerDelivered"))
    }

    @Test func recognizedVoiceSteerReceiptKeepsPromptVisibleUntilMinimumDisplayDuration() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.beginAwaitingAgentResponse(recognizedTranscript: "방향 바꿔줘")

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "session-selected", message: ""),
            source: "voice-steer"
        )

        #expect(manager.voiceState == .processing)
        #expect(manager.voicePromptBubbleState == .recognized("방향 바꿔줘"))
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.preparingResponse"))

        try await waitUntil {
            manager.voiceState == .idle
                && manager.voicePromptBubbleState == .hidden
                && manager.latestAgentSessionSummary == L10n.t("directMessage.steerDelivered")
        }

        #expect(manager.voiceState == .idle)
        #expect(manager.voicePromptBubbleState == .hidden)
        #expect(manager.latestAgentSessionSummary == L10n.t("directMessage.steerDelivered"))
    }

    @Test func terminalUpdateCancelsDeferredVoiceFollowUpReceiptAfterTargetWasCleared() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-race")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "중복되는 느낌이야")

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "pickle-race", message: ""),
            source: "voice-follow-up"
        )
        // Mirrors `finishVoiceSubmissionIfIdle`: the send task releases the
        // utterance-scoped target before the Pickle terminal event can arrive.
        manager.setVoiceFollowUpSessionIDForCurrentUtterance(nil, caller: "test-target-cleared-after-send")

        manager.handleSessionBecameTerminal(.init(sessionID: "pickle-race", status: .cancelled))
        manager.handleSessionSummaryPresentationChanged(summaryPresentation(id: "pickle-race", status: .cancelled))
        #expect(manager.latestAgentSessionSummary == "Pickle \u{B7} \(PickyConversationStatusPresentation(status: .cancelled).label)")

        // Wait past the deferred-receipt window to prove the cancelled
        // deferral never fires and overwrites the terminal summary.
        try await sleepPast(CompanionManager.minimumVoiceProcessingDisplayDuration)

        #expect(manager.voiceState == .idle)
        #expect(manager.voicePromptBubbleState == .hidden)
        #expect(manager.latestAgentSessionSummary == "Pickle \u{B7} \(PickyConversationStatusPresentation(status: .cancelled).label)")
    }

    @Test func emptyNewVoiceTaskReceiptKeepsWaitingForAgentEvents() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.beginAwaitingAgentResponse()

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: ""),
            source: "voice"
        )

        #expect(manager.voiceState == .processing)
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.preparingResponse"))
    }

    @Test func recognizedVoicePromptStaysVisibleUntilSpokenResponseStarts() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        manager.beginAwaitingAgentResponse(recognizedTranscript: "  설정 열어줘  ")

        #expect(manager.voiceState == .processing)
        #expect(manager.currentVoicePromptPreview == "설정 열어줘")
        #expect(manager.voicePromptBubbleState == .recognized("설정 열어줘"))

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: "열어볼게요."),
            source: "voice"
        )

        #expect(manager.currentVoicePromptPreview == nil)
        #expect(manager.voicePromptBubbleState == .hidden)
        #expect(manager.latestAgentSessionSummary == "열어볼게요.")
        #expect(manager.voiceState == .responding)
        #expect(speechProvider.spokenUtterances == ["열어볼게요."])
    }

    @Test func injectedSpeechProviderControlsResponseLifecycle() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        manager.beginAwaitingAgentResponse()

        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: "완료했어요."),
            source: "voice"
        )

        #expect(manager.voiceState == .responding)
        #expect(speechProvider.spokenUtterances == ["완료했어요."])

        speechProvider.finishSpeaking()
        await Task.yield()

        #expect(manager.voiceState == .idle)
    }

    @Test func recognizedVoicePromptDisplayTextIsCappedForOverlayOnly() async throws {
        let longPrompt = String(repeating: "긴", count: 350)
        let bubbleState = CompanionVoicePromptBubbleState.recognized(longPrompt)

        #expect(bubbleState.displayText.count == 281)
        #expect(bubbleState.displayText.hasSuffix("…"))
    }

    @Test func systemSpeechProviderDelaysPrerollWithoutEmbeddedMarkers() async throws {
        let synthesizer = FakeNSSpeechSynthesizer()
        let provider = PickySystemSpeechPlaybackProvider(speechSynthesizer: synthesizer, prerollDelay: 0.01)

        #expect(provider.speak("안녕하세요") { _ in })
        #expect(provider.isSpeaking)
        #expect(synthesizer.spokenStrings.isEmpty)

        try await waitUntil { synthesizer.spokenStrings == ["안녕하세요"] }
    }

    @Test func systemSpeechProviderDoesNotRetainItselfDuringPreroll() {
        let synthesizer = FakeNSSpeechSynthesizer()
        var provider: PickySystemSpeechPlaybackProvider? = PickySystemSpeechPlaybackProvider(
            speechSynthesizer: synthesizer,
            prerollDelay: 0.01
        )
        weak var releasedProvider = provider
        defer { releasedProvider?.stopSpeaking() }

        #expect(provider?.speak("Pending speech") { _ in } == true)
        provider = nil

        #expect(releasedProvider == nil)
    }

    @Test func systemSpeechProviderSuppressesRealAudioDuringUnitTests() async throws {
        let provider = PickySystemSpeechPlaybackProvider(prerollDelay: 0, suppressedPlaybackDuration: 0.01)
        var finishes: [Bool] = []

        #expect(provider.speak("기존 응답") { finishes.append($0) })
        #expect(provider.isSpeaking)

        try await waitUntil { finishes == [true] }
        #expect(!provider.isSpeaking)
    }

    @Test func speechFallbackProviderUsesFallbackWhenPrimaryFailsAsynchronously() async throws {
        let primary = FakeSpeechPlaybackProvider()
        let fallback = FakeSpeechPlaybackProvider()
        let provider = PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback)
        var finishes: [Bool] = []

        let started = provider.speak("안녕하세요") { finishes.append($0) }
        #expect(started)
        #expect(primary.spokenUtterances == ["안녕하세요"])
        #expect(fallback.spokenUtterances.isEmpty)

        primary.finishSpeaking(didFinish: false)
        try await settle()

        #expect(fallback.spokenUtterances == ["안녕하세요"])
        #expect(finishes.isEmpty)

        fallback.finishSpeaking(didFinish: true)
        try await settle()

        #expect(finishes == [true])
    }

    @Test func speechFallbackProviderUsesFallbackWhenPrimaryRefusesToStart() async throws {
        let primary = FakeSpeechPlaybackProvider()
        primary.shouldStartSpeaking = false
        let fallback = FakeSpeechPlaybackProvider()
        let provider = PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback)
        var finishes: [Bool] = []

        let started = provider.speak("안녕하세요") { finishes.append($0) }

        #expect(started)
        #expect(primary.spokenUtterances == ["안녕하세요"])
        #expect(fallback.spokenUtterances == ["안녕하세요"])
        #expect(finishes.isEmpty)
    }

    @Test func speechFallbackProviderIsSpeakingReflectsUnderlyingProvidersOnly() async throws {
        let primary = FakeSpeechPlaybackProvider()
        let fallback = FakeSpeechPlaybackProvider()
        let provider = PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback)

        let started = provider.speak("안녕하세요") { _ in }
        #expect(started)
        #expect(provider.isSpeaking)

        // Simulate the underlying provider stopping without delivering its
        // finish callback. The manager's polling safety net must be able to see
        // that real playback has ended so the cursor response bubble can clear.
        primary.isSpeaking = false

        #expect(!provider.isSpeaking)
    }

    @Test func quickReplyDoesNotEndVoiceProcessingBeforeMinimumDisplayDuration() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())

        manager.beginAwaitingAgentResponse(recognizedTranscript: "짧은 요청")
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: "context-voice", text: "바로 온 응답")))

        #expect(manager.voiceState == .processing)
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.preparingResponse"))
        #expect(manager.voicePromptBubbleState == .recognized("짧은 요청"))

        manager.stop()
    }

    @Test func progressEventsDoNotOverwriteVisibleCursorResponse() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: "기존 응답"),
            source: "voice"
        )
        #expect(manager.voiceState == .responding)

        manager.handleSessionSummaryPresentationChanged(summaryPresentation(
            id: "pickle-1",
            status: .running,
            lastSummary: "Follow-up queued"
        ))

        #expect(manager.latestAgentSessionSummary == "기존 응답")
    }

    @Test func voiceInputInterruptsSpokenResponseImmediately() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: "말하는 중"),
            source: "voice"
        )
        #expect(manager.voiceState == .responding)

        manager.interruptSpokenResponseForVoiceInput()

        #expect(manager.voiceState == .idle)
        #expect(manager.latestAgentSessionSummary == "말하는 중")
    }

    @Test func pttPressDuringSpokenResponseKeepsListeningThroughAsyncCleanup() async throws {
        // Regression: pressing PTT while a spoken response plays used to
        // flicker the cursor and strand it on idle. The canonical coordinator
        // drains `.voicePressed` asynchronously and its `.stopSpeech` effect
        // then reset the whole voice machine while the key was still held.
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            transcriptionProviderFactory: { _ in FakeTranscriptionProvider() }
        )
        manager.speakSystemMessage("긴 음성 응답을 재생하는 중입니다")
        #expect(manager.voiceState == .responding)

        manager.handleShortcutTransition(.pressed)
        #expect(manager.voiceState == .listening)
        #expect(speechProvider.isSpeaking == false)

        // Let the coordinator drain `.voicePressed`, run its `.stopSpeech`
        // effect, and let any dictation-start fallout land. The cursor must
        // stay listening the whole time the key is held.
        try await settle()
        #expect(manager.voiceState == .listening)

        manager.handleShortcutTransition(.released)
        manager.stop()
    }

    @Test func staleBargeInCancellationDoesNotResetHeldVoiceMachineInput() async throws {
        // Regression: barge-in fires `cancelMainTurn` for the interrupted turn.
        // Its daemon round trip can complete seconds later, and the settle used
        // to reduce `.abort` into the voice machine while the user was already
        // holding the next PTT input. The barge-in now opens a new turn
        // generation, so the stale settle must be rejected.
        let client = FakeVoiceClient()
        let gate = FakeAbortGate()
        client.abortMainAgentGate = gate
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.beginAwaitingAgentResponse(recognizedTranscript: "이전 질문")
        #expect(manager.voiceState == .processing)

        manager.interruptSpokenResponseForVoiceInput()
        // Model the held key exactly like the production press path: the raw
        // capture flag and the machine event must stay in sync, otherwise a
        // delayed dictation-state emission re-derives the presentation with
        // every capture flag false and legitimately resets the machine.
        manager.isPushToTalkShortcutHeld = true
        let inputID = UUID()
        manager.reduceVoiceInteraction(.pttPressed(inputID: inputID, targetSessionID: nil))
        #expect(manager.voiceInteractionState.phase == .pttInput)

        await gate.release()
        try await waitUntil { client.calls.contains("send:abortMainAgent") }
        try await settle()

        #expect(manager.voiceInteractionState.phase == .pttInput)
        #expect(manager.voiceInteractionState.context.inputID == inputID)
        manager.isPushToTalkShortcutHeld = false
        manager.stop()
    }

    @Test func voiceInputAbortPrecedesNewTaskSubmission() async throws {
        let client = FakeVoiceClient()
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())

        manager.interruptSpokenResponseForVoiceInput()
        try await waitUntil { client.calls == ["send:abortMainAgent"] }
        _ = try await manager.submitToMainAgent(PickyAgentSubmission(transcript: "새 작업", context: context(source: "voice")))

        #expect(client.calls == ["send:abortMainAgent", "submit"])
        #expect(client.commands.map(\.type) == [.abortMainAgent])
        #expect(client.submissions.first?.transcript == "새 작업")
    }

    @Test func voiceInputAbortAlsoAbortsInFlightPickleFollowUpTarget() async throws {
        let client = FakeVoiceClient()
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        // Simulate a previous voice utterance routed to a Pickle while the
        // response is still loading so the session-scoped abort must be
        // dispatched alongside `abortMainAgent`.
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-in-flight")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "이전 질문")

        manager.interruptSpokenResponseForVoiceInput()
        // `abortMainAgentForVoiceInput` dispatches two detached
        // `Task { agentClient.send(...) }` blocks; a fixed `settle()` sleep
        // races them under load. Poll until both commands have been recorded.
        try await waitUntil { Set(client.calls) == Set(["send:abortMainAgent", "send:abort"]) }

        let abortCommand = client.commands.first { $0.type == .abort }
        #expect(abortCommand?.sessionId == "pickle-in-flight")
    }

    @Test func voiceInputAbortDoesNotTouchPickleWhenNoResponseIsInFlight() async throws {
        // Regression guard: when the previous Pickle follow-up has already
        // completed (no pending response, voiceState != .responding) the PTT
        // interrupt must not send `.abort` for that stale session id, which
        // would otherwise overwrite a `done` Pickle to `cancelled` on agentd.
        let client = FakeVoiceClient()
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-already-done")

        manager.interruptSpokenResponseForVoiceInput()
        // Wait for the fire-and-forget `abortMainAgent` Task to flush so the
        // no-abort assertion below doesn't race the dispatch.
        try await waitUntil { client.calls == ["send:abortMainAgent"] }

        #expect(client.commands.contains { $0.type == .abort } == false)
    }

    @Test func successfulMainTurnCancelSettlesWaitingCursorProjection() async throws {
        let client = FakeVoiceClient()
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())

        manager.noteExternalSubmission(kind: .submitMain, text: "cancel this", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let didCancel = await manager.cancelMainTurn()
        #expect(didCancel)
        try await waitUntil { !manager.isWaitingForCursorResponse }
        #expect(client.commands.map(\.type) == [.abortMainAgent])
    }

    @Test func rejectedMainTurnCancelKeepsWaitingProjectionForRetry() async throws {
        let client = FakeVoiceClient()
        client.sendAwaitingErrorResult = PickyErrorEvent(
            code: "disconnected",
            message: "picky-agentd disconnected",
            commandId: nil
        )
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())

        manager.noteExternalSubmission(kind: .submitMain, text: "cancel this", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let didCancel = await manager.cancelMainTurn()
        #expect(!didCancel)
        #expect(manager.isWaitingForCursorResponse)
        #expect(client.commands.map(\.type) == [.abortMainAgent])
    }

    @Test func mainTurnCancelDispatchesPickleAbortBeforeMainAbortCompletes() async throws {
        let client = FakeVoiceClient()
        let gate = FakeAbortGate()
        client.abortMainAgentGate = gate
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-in-flight")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "cancel this")

        let cancellation = Task { await manager.cancelMainTurn() }
        try await waitUntil {
            Set(client.commands.map(\.type)) == Set([.abortMainAgent, .abort])
        }

        await gate.release()
        #expect(await cancellation.value)
    }

    @Test func lateMainTurnCancellationDoesNotSettleANewerSubmission() async throws {
        let client = FakeVoiceClient()
        let gate = FakeAbortGate()
        client.abortMainAgentGate = gate
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.noteExternalSubmission(kind: .submitMain, text: "first", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let cancellation = Task { await manager.cancelMainTurn() }
        try await waitUntil { client.commands.map(\.type) == [.abortMainAgent] }
        manager.noteExternalSubmission(kind: .submitMain, text: "second", context: context(source: "cli"))

        await gate.release()
        #expect(!(await cancellation.value))
        #expect(manager.isWaitingForCursorResponse)
    }

    @Test func noScreenshotArmedSubmissionPreventsLateCancellationFromSettlingTheNextArmedTurn() async throws {
        let client = FakeVoiceClient()
        let gate = FakeAbortGate()
        client.abortMainAgentGate = gate
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: true)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: []),
            armedPickleDispatchMode: .followUp
        )

        #expect(await manager.sendDirectMessage("first armed", source: .quickInput))
        let firstCancellation = Task { await manager.cancelMainTurn() }
        try await waitUntil { client.commands.contains { $0.type == .abortMainAgent } }

        let deliveryGate = FakeCaptureGate()
        client.pickleDeliveryGate = deliveryGate
        let secondDispatch = Task { await manager.sendDirectMessage("second armed", source: .quickInput) }
        try await deliveryGate.waitUntilEntered()
        await gate.release()
        #expect(!(await firstCancellation.value))

        #expect(await manager.cancelMainTurn())
        #expect(client.commands.filter { $0.type == .abort && $0.sessionId == "pickle-target" }.count == 1)
        await deliveryGate.release()
        #expect(!(await secondDispatch.value))
    }

    @Test(arguments: [PickyArmedPickleDispatchMode.followUp, .steer], [false, true])
    func deliveredQuickInputSurvivesMainTurnCancellation(
        mode: PickyArmedPickleDispatchMode,
        sticky: Bool
    ) async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: sticky)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: mode
        )
        manager.start()
        defer { manager.stop() }

        let input = manager.quickInputPanelManager.viewModelForTesting
        input.beginPresentation(recipient: .pickle(sessionID: "pickle-target", label: "Pickle"))
        input.draftText = "continue this work"
        input.submit()
        try await waitUntil { !manager.quickInputPanelManager.isSending }
        #expect(client.commands.contains { $0.type == (mode == .followUp ? .followUp : .steer) })
        #expect(!manager.quickInputPanelManager.isPanelVisible)
        #expect(selection.screenContextTargetSessionID == (sticky ? "pickle-target" : nil))

        #expect(await manager.cancelMainTurn())
        #expect(!client.commands.contains { $0.type == .abort })
    }

    @Test(arguments: [PickyArmedPickleDispatchMode.followUp, .steer], [false, true])
    func deliveredQuickInputSurvivesNextPushToTalkPress(
        mode: PickyArmedPickleDispatchMode,
        sticky: Bool
    ) async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: sticky)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: mode
        )
        defer { manager.stop() }
        #expect(await manager.sendDirectMessage("continue this work", source: .quickInput))

        manager.handleShortcutTransition(.pressed)
        try await waitUntil { client.commands.contains { $0.type == .abortMainAgent } }
        #expect(!client.commands.contains { $0.type == .abort })
        manager.handleShortcutTransition(.released)
    }

    @Test(arguments: [true, false])
    func handedOffPickleCompletesThroughV2AfterGlobalEscape(acknowledgesDelivery: Bool) async throws {
        let client = FakeVoiceClient()
        client.acknowledgesCommands = true
        client.acknowledgesPickleDelivery = acknowledgesDelivery
        let router = PickyAgentClientRouter(
            primaryClient: client,
            childReleaser: StubChildDaemonSpawner(),
            supportsSessionProjectionV2: true
        )
        let storage = PickyRegistrySessionProjectionStorage()
        let selection = FakeVoiceSelectionStore()
        let viewModel = PickySessionListViewModel(client: router, selectionStore: selection, sessionProjectionStorage: storage)
        let manager = CompanionManager(
            agentClient: router,
            ownsAgentClientLifecycle: false,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: .followUp
        )
        manager.bindAgentEvents()
        viewModel.start()
        defer { manager.stop(); viewModel.stop() }
        try await waitUntil { client.commands.contains { $0.type == .registerAppCapabilities } }
        let snapshotJSON = """
        {"sessionId":"pickle-v2","epoch":"companion-test","revision":1,"complete":true,"omittedFields":[],"projection":{"id":"pickle-v2","title":"Pickle","status":"running","createdAt":"2026-09-12T05:50:08Z","updatedAt":"2026-09-12T05:50:08Z"}}
        """
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickySessionProjectionSnapshot.self, from: Data(snapshotJSON.utf8)
        )
        client.emit(.protocolEvent(PickyEventEnvelope(
            id: "bootstrap", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
            event: .sessionProjectionSnapshot(snapshot)
        )))
        try await waitUntil { viewModel.sessionStore(sessionID: "pickle-v2")?.dockStore.projection?.status == .running }
        selection.setScreenContextTarget(sessionID: "pickle-v2", sticky: false)

        // Exercise real router success, including the unchanged error-only timeout contract.
        #expect(await manager.sendDirectMessage("continue this work", source: .quickInput))
        #expect(await manager.cancelMainTurn(source: .escapeDoubleTap))
        #expect(!client.commands.contains { $0.type == .abort })
        #expect(storage.session(id: "pickle-v2")?.status == .running)
        #expect(viewModel.sessionStore(sessionID: "pickle-v2")?.dockStore.projection?.status == .running)

        client.emit(.protocolEvent(PickyEventEnvelope(
            id: "completed", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
            event: .sessionProjectionTransaction(projectionTransaction(sessionID: "pickle-v2", status: .completed))
        )))
        try await waitUntil { viewModel.sessionStore(sessionID: "pickle-v2")?.dockStore.projection?.status == .completed }
        #expect(storage.session(id: "pickle-v2")?.status == .completed)
        #expect(viewModel.sessions.first { $0.id == "pickle-v2" }?.status == .completed)
    }

    @Test func latePickleDeliveryDoesNotReleaseNewerPendingDispatch() async throws {
        let client = FakeVoiceClient()
        let firstGate = FakeCaptureGate()
        client.pickleDeliveryGate = firstGate
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-first", sticky: false)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(),
            armedPickleDispatchMode: .followUp
        )
        let firstDispatch = Task { await manager.sendDirectMessage("first", source: .quickInput) }
        try await firstGate.waitUntilEntered()

        let secondGate = FakeCaptureGate()
        client.pickleDeliveryGate = secondGate
        selection.setScreenContextTarget(sessionID: "pickle-second", sticky: false)
        let secondDispatch = Task { await manager.sendDirectMessage("second", source: .quickInput) }
        try await secondGate.waitUntilEntered()
        await firstGate.release()
        #expect(!(await firstDispatch.value))
        #expect(selection.screenContextTargetSessionID == "pickle-second")

        #expect(await manager.cancelMainTurn())
        #expect(client.commands.filter { $0.type == .abort }.map(\.sessionId) == ["pickle-second"])
        await secondGate.release()
        #expect(!(await secondDispatch.value))
    }

    @Test func cancelDuringArmedPickleCapturePreventsLateFollowUpDispatch() async throws {
        let client = FakeVoiceClient()
        let captureGate = FakeCaptureGate()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: true)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureGate: captureGate),
            armedPickleDispatchMode: .followUp
        )

        let dispatch = Task { await manager.sendDirectMessage("cancel while capturing", source: .quickInput) }
        try await captureGate.waitUntilEntered()

        #expect(await manager.cancelMainTurn())
        await captureGate.release()

        #expect(!(await dispatch.value))
        #expect(!client.commands.contains { $0.type == .steer || $0.type == .followUp })
    }

    @Test func unrelatedMainTurnSettledPreservesArmedPickleAbortTarget() async throws {
        let client = FakeVoiceClient()
        let captureGate = FakeCaptureGate()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-target", sticky: true)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureGate: captureGate),
            armedPickleDispatchMode: .steer
        )

        let dispatch = Task { await manager.sendDirectMessage("new armed turn", source: .quickInput) }
        try await captureGate.waitUntilEntered()
        manager.applyAgentEvent(.mainTurnSettled(contextId: "older-main-context"))

        #expect(await manager.cancelMainTurn())
        #expect(client.commands.contains { $0.type == .abort && $0.sessionId == "pickle-target" })

        await captureGate.release()
        #expect(!(await dispatch.value))
        #expect(!client.commands.contains { $0.type == .steer || $0.type == .followUp })
    }

    /// Daemon main-agent events must land in the activity store the cursor
    /// overlay renders from, and a settled turn must only linger, not vanish.
    @Test func mainAgentDaemonEventsLandInTheActivityStore() {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore()
        )

        manager.applyAgentEvent(.mainActivityUpdated(PickyMainActivity(
            kind: .tool,
            toolCallId: "call-1",
            toolName: "Read",
            status: "running"
        )))
        #expect(manager.mainActivity.liveActivities.map(\.toolCallId) == ["call-1"])
        #expect(manager.mainActivity.hasLiveTurnActivities)

        manager.applyAgentEvent(.mainExtensionUiRequested(PickyExtensionUiRequest(
            id: "req-1",
            sessionId: "main",
            method: "ask",
            prompt: "Pick one",
            createdAt: Date(timeIntervalSince1970: 1_800_000_000)
        )))
        #expect(manager.mainActivity.pendingQuestion?.id == "req-1")

        manager.applyAgentEvent(.mainExtensionUiCancelled(requestId: "req-1"))
        #expect(manager.mainActivity.pendingQuestion == nil)

        manager.applyAgentEvent(.mainTurnSettled(contextId: "main-context"))
        #expect(manager.mainActivity.liveActivities.map(\.toolCallId) == ["call-1"])
        #expect(!manager.mainActivity.hasLiveTurnActivities)
        manager.stop()
    }

    @Test func failedQuickInputRestartsTextInkWithSubmittedCaptureAndRetryUsesCombinedStrokes() async throws {
        let client = FakeVoiceClient()
        client.shouldFailSubmissions = true
        let ink = FakeInkCaptureCoordinator()
        let submittedCapture = inkCapture(id: "submitted", points: [CGPoint(x: 10, y: 20), CGPoint(x: 30, y: 40)])
        let appendedStroke = PickyInkCaptureStroke(
            id: "retry-stroke",
            source: .text,
            points: [PickyCGPoint(x: 50, y: 60), PickyCGPoint(x: 70, y: 80)],
            strokeWidth: 8,
            opacity: 0.34
        )
        let combinedCapture = PickyInkCapture(
            id: "combined",
            source: .text,
            startedAt: submittedCapture.startedAt,
            endedAt: Date(timeIntervalSince1970: 1_800_000_002),
            strokes: submittedCapture.strokes + [appendedStroke]
        )
        ink.capturesToFinish = [submittedCapture, combinedCapture]
        var preparedInkCaptures: [PickyInkCapture?] = []
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: FakeVoiceSelectionStore(),
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(
                onContextPreparation: { preparedInkCaptures.append($0) }
            ),
            inkCaptureCoordinator: ink
        )
        manager.start()

        manager.quickInputPanelManager.viewModelForTesting.draftText = "retry this"
        manager.quickInputPanelManager.viewModelForTesting.submit()
        try await waitUntil { ink.beginCalls.count == 1 }

        let retryBegin = try #require(ink.beginCalls.first)
        #expect(retryBegin.source == .text)
        #expect(retryBegin.priorCapture == submittedCapture)
        #expect(preparedInkCaptures == [submittedCapture])

        client.shouldFailSubmissions = false
        manager.quickInputPanelManager.viewModelForTesting.submit()
        try await waitUntil { client.submissions.count == 2 }

        #expect(ink.finishCallCount == 2)
        // Each send moves the cursor frozen by the capture to where it ended.
        #expect(ink.finishWarpRequests == [true, true])
        #expect(preparedInkCaptures == [submittedCapture, combinedCapture])
        manager.stop()
    }

    @Test func quickInputRecipientSnapshotSendsToOriginalPickleAfterTargetChanges() async throws {
        let client = FakeVoiceClient()
        let captureGate = FakeCaptureGate()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-a", sticky: false)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(captureGate: captureGate),
            armedPickleDispatchMode: .followUp
        )

        let dispatch = Task {
            await manager.sendDirectMessage(
                "continue investigation",
                source: .quickInput,
                quickInputRecipient: .pickle(sessionID: "pickle-a", label: "Investigate logs")
            )
        }
        try await captureGate.waitUntilEntered()
        selection.setScreenContextTarget(sessionID: "pickle-b", sticky: false)
        await captureGate.release()

        #expect(await dispatch.value)
        #expect(client.commands.last?.type == .followUp)
        #expect(client.commands.last?.sessionId == "pickle-a")
    }

    @Test func cancellationErrorBroadcastBeforeWaiterResolutionKeepsTheTurnRetryable() async throws {
        let client = FakeVoiceClient()
        let gate = FakeAbortGate()
        let rejection = PickyErrorEvent(code: "disconnected", message: "picky-agentd disconnected", commandId: nil)
        client.abortMainAgentGate = gate
        client.sendAwaitingErrorResult = rejection
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.noteExternalSubmission(kind: .submitMain, text: "cancel this", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let cancellation = Task { await manager.cancelMainTurn() }
        try await waitUntil { client.commands.map(\.type) == [.abortMainAgent] }
        let commandID = try #require(client.commands.first?.id)
        manager.applyAgentEvent(.error(PickyErrorEvent(
            code: rejection.code,
            message: rejection.message,
            commandId: commandID
        )))
        #expect(manager.isWaitingForCursorResponse)

        await gate.release()
        #expect(!(await cancellation.value))
        #expect(manager.isWaitingForCursorResponse)
    }

    @Test func staleAutocompleteRefusalFromAPickleComposerLeavesTheMainTurnRunning() async throws {
        let client = FakeVoiceClient()
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.noteExternalSubmission(kind: .submitMain, text: "keep working", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let summaryBefore = manager.latestAgentSessionSummary
        manager.applyAgentEvent(.error(PickyErrorEvent(
            code: PickySessionListViewModel.staleAutocompleteGenerationCode,
            message: "Stale autocomplete generation for session pickle-a: expected 4, received 2",
            commandId: "autocomplete-query-1"
        )))
        // Nor is a refused archive handover, which nobody asked for.
        manager.applyAgentEvent(.error(PickyErrorEvent(code: "command_failed", message: "Refused", commandId: PickyArchiveHandoverCommandID.make())))

        // The refusal is not shown in the cursor bubble and the main turn keeps waiting for its reply.
        #expect(manager.latestAgentSessionSummary == summaryBefore)
        #expect(manager.isWaitingForCursorResponse)
    }

    @Test func cancellationErrorBroadcastAfterWaiterResolutionKeepsTheTurnRetryable() async throws {
        let client = FakeVoiceClient()
        let rejection = PickyErrorEvent(code: "disconnected", message: "picky-agentd disconnected", commandId: nil)
        client.sendAwaitingErrorResult = rejection
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.noteExternalSubmission(kind: .submitMain, text: "cancel this", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let didCancel = await manager.cancelMainTurn()
        #expect(!didCancel)
        let commandID = try #require(client.commands.first?.id)
        manager.applyAgentEvent(.error(PickyErrorEvent(
            code: rejection.code,
            message: rejection.message,
            commandId: commandID
        )))

        #expect(manager.isWaitingForCursorResponse)
    }

    @Test func disconnectDuringCancellationKeepsTheTurnRetryableUntilTheAttemptResolves() async throws {
        let client = FakeVoiceClient()
        let gate = FakeAbortGate()
        client.abortMainAgentGate = gate
        client.sendAwaitingErrorResult = PickyErrorEvent(
            code: "disconnected",
            message: "picky-agentd disconnected",
            commandId: nil
        )
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.noteExternalSubmission(kind: .submitMain, text: "cancel this", context: context(source: "cli"))
        try await waitUntil { manager.isWaitingForCursorResponse }

        let cancellation = Task { await manager.cancelMainTurn() }
        try await waitUntil { client.commands.map(\.type) == [.abortMainAgent] }
        manager.handleAgentClientDisconnected()
        #expect(manager.isWaitingForCursorResponse)

        await gate.release()
        #expect(!(await cancellation.value))
        #expect(manager.isWaitingForCursorResponse)
    }

    @Test func voiceInputSuppressesQuickReplySpeechWithoutQueueing() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())

        manager.interruptSpokenResponseForVoiceInput()
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(contextId: "context-voice", text: "입력 중 도착한 응답")))

        #expect(manager.latestAgentSessionSummary == "입력 중 도착한 응답")
        #expect(manager.voiceState != .responding)
    }

    @Test func voiceQuickReplyDuringFinalizingDefersSpeechUntilSuppressionClears() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        manager.updateVoicePresentation(
            isKeyboardRecording: false,
            isMicrophoneRecording: false,
            isFinalizing: true,
            isPreparing: false
        )
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-voice",
            text: "빠른 답변",
            originSource: .voice,
            replyKind: .main
        )))
        try await waitUntil { manager.latestAgentSessionSummary == "빠른 답변" && manager.voiceState == .responding }

        #expect(speechProvider.spokenUtterances.isEmpty)

        manager.updateVoicePresentation(
            isKeyboardRecording: false,
            isMicrophoneRecording: false,
            isFinalizing: false,
            isPreparing: false
        )
        try await waitUntil { speechProvider.spokenUtterances == ["빠른 답변"] }

        #expect(speechProvider.spokenUtterances == ["빠른 답변"])
        manager.stop()
    }

    @Test func incrementalNarrationQueuesSentencesAndDoesNotRepeatFinalReply() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "stream-context",
            text: "첫 문장.",
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "stream-context",
            text: "둘째 문장.",
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "stream-context",
            text: "첫 문장. 둘째 문장.",
            originSource: .voice,
            replyKind: .main,
            didStreamNarration: true
        )))
        try await waitUntil { speechProvider.spokenUtterances == ["첫 문장."] }
        let stopCountBeforeQueuedSentenceStarts = speechProvider.stopCount

        speechProvider.finishSpeaking()
        try await waitUntil { speechProvider.spokenUtterances == ["첫 문장.", "둘째 문장."] }
        // A normal queued transition must not issue an explicit stop: remote
        // providers use that stop boundary to clear their prefetched audio.
        #expect(speechProvider.stopCount == stopCountBeforeQueuedSentenceStarts)
        manager.interruptSpokenResponseForVoiceInput()
        #expect(speechProvider.stopCount > 0)
        speechProvider.finishSpeaking()
        try await settle()
        #expect(speechProvider.spokenUtterances == ["첫 문장.", "둘째 문장."])
    }

    @Test func incrementalNarrationKeepsCumulativeBubbleWhenNextSentenceHasSameLineCount() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        let firstSentence = "첫 번째 문장입니다."
        let secondSentence = "두 번째 문장입니다."
        let fullReply = "\(firstSentence) \(secondSentence)"
        let fullLineCount = PickyCursorResponseBubbleLayout(sourceText: fullReply).lineCount
        let secondLineCount = PickyCursorResponseBubbleLayout(sourceText: secondSentence).lineCount
        #expect(fullLineCount == 1)
        #expect(secondLineCount == fullLineCount)

        var publishedSummaries: [String] = []
        let summaryObservation = manager.$latestAgentSessionSummary
            .compactMap { $0 }
            .sink { publishedSummaries.append($0) }
        defer {
            summaryObservation.cancel()
            manager.stop()
        }

        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "equal-line-count-context",
            text: firstSentence,
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "equal-line-count-context",
            text: secondSentence,
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "equal-line-count-context",
            text: fullReply,
            originSource: .voice,
            replyKind: .main,
            didStreamNarration: true
        )))
        try await waitUntil {
            speechProvider.spokenUtterances == [firstSentence]
                && manager.latestAgentSessionSummary == fullReply
        }
        publishedSummaries.removeAll()

        speechProvider.finishSpeaking()
        try await waitUntil { speechProvider.spokenUtterances == [firstSentence, secondSentence] }
        try await settle()

        #expect(manager.latestAgentSessionSummary == fullReply)
        #expect(!publishedSummaries.contains(secondSentence))
    }

    @Test func taskResultArrivingMidSpeechPlaysAfterTheAnswerAndThenTakesOverTheBubble() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        defer { manager.stop() }
        let heardFirst = "지금 재생 중인 답변의 첫 문장은 여러 줄로 감길 만큼 충분히 길게 이어집니다."
        let heardSecond = "둘째 문장도 길게 이어져서 말풍선이 결과 문장보다 확실히 더 많은 줄을 차지합니다."
        let heardReply = "\(heardFirst) \(heardSecond)"
        let result = "커넥터 조사를 마쳤어요."
        // Within one reply the bubble never shrinks, so a shorter result proves it is a new reply.
        try #require(
            PickyCursorResponseBubbleLayout(sourceText: result).lineCount
                < PickyCursorResponseBubbleLayout(sourceText: heardReply).lineCount
        )
        // The same cache the cursor bubble keeps, fed the values the manager publishes.
        let bubble = PickyCursorResponseBubbleLayoutCache()
        func bubbleText() -> String? {
            guard let text = manager.latestAgentSessionSummary else { return nil }
            bubble.update(for: text, contentIdentity: manager.responseBubbleContentIdentity)
            return bubble.layout(for: text, contentIdentity: manager.responseBubbleContentIdentity)?.sourceText
        }

        for sentence in [heardFirst, heardSecond] {
            manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
                contextId: "heard-request",
                text: sentence,
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )))
        }
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "heard-request",
            text: heardReply,
            originSource: .voice,
            replyKind: .main,
            didStreamNarration: true
        )))
        // The final reply is applied while the first sentence plays; wait for both so the bubble is
        // read at a settled point instead of whichever of the two landed first.
        try await waitUntil {
            speechProvider.spokenUtterances == [heardFirst]
                && manager.latestAgentSessionSummary == heardReply
        }
        #expect(bubbleText() == heardReply)
        let stopCountWhileHeard = speechProvider.stopCount

        // The result of a Task requested from the Hub arrives during the first sentence.
        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "task-origin",
            text: result,
            originSource: .text,
            replyKind: .taskCompletion,
            sessionId: nil
        )))
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "task-origin",
            text: result,
            originSource: .text,
            replyKind: .taskCompletion,
            didStreamNarration: true
        )))
        try await settle()
        #expect(speechProvider.spokenUtterances == [heardFirst])
        #expect(bubbleText() == heardReply)

        speechProvider.finishSpeaking()
        try await waitUntil { speechProvider.spokenUtterances == [heardFirst, heardSecond] }
        #expect(bubbleText() == heardReply)

        speechProvider.finishSpeaking()
        try await waitUntil { speechProvider.spokenUtterances == [heardFirst, heardSecond, result] }
        #expect(bubbleText() == result)
        #expect(speechProvider.stopCount == stopCountWhileHeard)
    }

    @Test func secondCompletionReplyForTheSameSessionShrinksTheBubbleToItsOwnText() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        defer { manager.stop() }
        let firstCompletion = "피클 작업을 마쳤어요. 변경 사이즈가 충분히 커서 말풍선이 여러 줄을 사용하게 됩니다."
        let secondCompletion = "피클 방 보냈어요."
        // Two completions of one Pickle share a context, so only a per-reply identity lets the
        // bubble shrink to the second one instead of keeping the first, longer layout.
        try #require(
            PickyCursorResponseBubbleLayout(sourceText: secondCompletion).lineCount
                < PickyCursorResponseBubbleLayout(sourceText: firstCompletion).lineCount
        )
        let bubble = PickyCursorResponseBubbleLayoutCache()
        func bubbleText() -> String? {
            guard let text = manager.latestAgentSessionSummary else { return nil }
            bubble.update(for: text, contentIdentity: manager.responseBubbleContentIdentity)
            return bubble.layout(for: text, contentIdentity: manager.responseBubbleContentIdentity)?.sourceText
        }

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "session-pickle",
            text: firstCompletion,
            originSource: .system,
            replyKind: .pickleCompletion,
            sessionId: "session-pickle"
        )))
        try await waitUntil { speechProvider.spokenUtterances == [firstCompletion] }
        #expect(bubbleText() == firstCompletion)

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "session-pickle",
            text: secondCompletion,
            originSource: .system,
            replyKind: .pickleCompletion,
            sessionId: "session-pickle"
        )))
        try await sleepPast(PickyInteractionReducer.minimumDisplayDuration)
        speechProvider.finishSpeaking()
        try await waitUntil { speechProvider.spokenUtterances == [firstCompletion, secondCompletion] }
        try await settle()

        #expect(bubbleText() == secondCompletion)
    }

    @Test func incrementalNarrationSkipsStandaloneParentheticalURLChunk() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        let parentheticalURL = "(https://aws.amazon.com/ec2/pricing/on-demand/)"

        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "parenthetical-url-context",
            text: parentheticalURL,
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        try await waitUntil { manager.latestAgentSessionSummary == parentheticalURL }

        #expect(speechProvider.spokenUtterances.isEmpty)
        manager.stop()
    }

    @Test func unsupportedIncrementalProviderFallsBackToFinalQuickReply() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: "fallback-context",
            text: "먼저 도착한 문장.",
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        try await waitUntil {
            manager.latestAgentSessionSummary == "먼저 도착한 문장."
                && manager.isProgressiveResponseVisible
        }

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "fallback-context",
            text: "최종 응답입니다.",
            originSource: .voice,
            replyKind: .main,
            didStreamNarration: true
        )))

        try await waitUntil { speechProvider.spokenUtterances == ["최종 응답입니다."] }
    }

    @Test func nonIncrementalVisualNarrationShowsSentencesProgressivelyAndSpeaksFinalReplyOnce() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        let identity = visualNarrationIdentity(segmentID: "segment-final", ordinal: 0)

        manager.applyAgentEvent(.mainVisualNarrationSegmentPrepared(
            PickyVisualNarrationSegmentPreparedEvent(
                identity: identity,
                visual: .point(visualNarrationPointRequest(id: "point-final"))
            )
        ))
        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: identity,
                index: 0,
                text: "첫 문장.",
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
        try await waitUntil {
            manager.latestAgentSessionSummary == "첫 문장."
                && manager.hasActiveVisualNarration
                && manager.isProgressiveResponseVisible
        }

        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: identity,
                index: 1,
                text: "둘째 문장.",
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
        try await waitUntil { manager.latestAgentSessionSummary == "첫 문장. 둘째 문장." }
        #expect(speechProvider.spokenUtterances.isEmpty)

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: identity.contextId,
            text: "첫 문장. 둘째 문장.",
            originSource: .voice,
            replyKind: .main,
            didStreamNarration: true
        )))
        try await waitUntil {
            speechProvider.spokenUtterances == ["첫 문장. 둘째 문장."]
                && !manager.hasActiveVisualNarration
                && !manager.isProgressiveResponseVisible
        }
    }

    @Test func daemonErrorClearsResidentVisualNarrationAndProgressiveBubble() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        let identity = visualNarrationIdentity(segmentID: "segment-error", ordinal: 0)

        manager.applyAgentEvent(.mainVisualNarrationSegmentPrepared(
            PickyVisualNarrationSegmentPreparedEvent(
                identity: identity,
                visual: .point(visualNarrationPointRequest(id: "point-error"))
            )
        ))
        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: identity,
                index: 0,
                text: "진행 중 문장.",
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
        try await waitUntil {
            manager.hasActiveVisualNarration && manager.isProgressiveResponseVisible
        }

        // A terminal protocol error mid-response must clear the resident visual turn
        // and progressive bubble instead of leaving them stuck until the next reply.
        manager.applyAgentEvent(.error(PickyErrorEvent(code: "stream_failed", message: "agent stream failed", commandId: nil)))

        try await waitUntil {
            !manager.hasActiveVisualNarration
                && !manager.isProgressiveResponseVisible
                && manager.agentAnnotations.isEmpty
        }
    }

    @Test func incrementalVisualNarrationKeepsFutureSegmentBufferedUntilItsSpeechStarts() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        let first = visualNarrationIdentity(segmentID: "segment-a", ordinal: 0)
        let second = visualNarrationIdentity(segmentID: "segment-b", ordinal: 1)

        for (identity, pointID) in [(first, "point-a"), (second, "point-b")] {
            manager.applyAgentEvent(.mainVisualNarrationSegmentPrepared(
                PickyVisualNarrationSegmentPreparedEvent(
                    identity: identity,
                    visual: .point(visualNarrationPointRequest(id: pointID))
                )
            ))
        }
        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: first,
                index: 0,
                text: "A 설명.",
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
        try await waitUntil {
            speechProvider.spokenUtterances == ["A 설명."]
                && manager.latestAgentSessionSummary == "A 설명."
                && manager.responseBubbleContentIdentity == "segment:\(first.segmentId)"
        }

        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: second,
                index: 0,
                text: "B 설명.",
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
        try await settle()
        #expect(manager.latestAgentSessionSummary == "A 설명.")
        #expect(manager.responseBubbleContentIdentity == "segment:\(first.segmentId)")

        speechProvider.finishSpeaking()
        try await waitUntil {
            speechProvider.spokenUtterances == ["A 설명.", "B 설명."]
                && manager.latestAgentSessionSummary == "B 설명."
                && manager.responseBubbleContentIdentity == "segment:\(second.segmentId)"
        }
    }

    @Test func incrementalPickleVisualNarrationSpeaksAndRevealsItsAnnotationTogether() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )
        let identity = visualNarrationIdentity(segmentID: "pickle-segment", ordinal: 0)

        manager.applyAgentEvent(.mainVisualNarrationSegmentPrepared(
            PickyVisualNarrationSegmentPreparedEvent(
                identity: identity,
                visual: .annotations(annotationRequest(
                    id: "pickle-rect",
                    mode: .append,
                    contextID: identity.contextId,
                    x: 20
                ))
            )
        ))
        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: identity,
                index: 0,
                text: "Pickle 설명입니다.",
                originSource: .voiceFollowUp,
                replyKind: .main,
                sessionId: "pickle-session"
            )
        ))

        try await waitUntil {
            speechProvider.spokenUtterances == ["Pickle 설명입니다."]
                && manager.latestAgentSessionSummary == "Pickle 설명입니다."
                && manager.agentAnnotations.map(\.id) == ["pickle-rect"]
        }
    }

    @Test func unsupportedIncrementalProviderKeepsAnnotationOffsetsForFinalReplyTTS() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let timerScheduler = FakeInteractionTimerScheduler()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            interactionTimerScheduler: timerScheduler
        )
        let contextID = "annotation-fallback-context"
        let narration = [
            "지금은 이벤트 상세의 하단입니다. 위쪽 요청 정보를 확인합니다.",
            "태그에서는 운영 환경과 실제 URL을 대조해 재현 범위를 좁힙니다.",
            "아래 Contexts는 실행 환경의 추가 단서를 확인하는 영역입니다.",
        ]

        for (index, text) in narration.enumerated() {
            manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
                contextId: contextID,
                text: text,
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )))
            manager.applyAgentEvent(.annotationOverlayRequested(PickyAnnotationOverlayRequest(
                id: "annotations-\(index)",
                mode: .append,
                annotations: [PickyAnnotationOverlayAnnotation(
                    id: "rect-\(index)",
                    shape: .rect,
                    x: 10,
                    y: Double(10 + index * 30),
                    w: 100,
                    h: 20,
                    x1: nil,
                    y1: nil,
                    x2: nil,
                    y2: nil,
                    spotlight: nil,
                    label: "rect-\(index)",
                    clamped: nil
                )],
                contextId: contextID,
                contextGeneration: 1,
                screenId: "screen",
                screenBounds: PickyCGRect(x: 0, y: 0, width: 800, height: 600),
                screenshotSize: PickyPointerScreenshotSize(width: 800, height: 600)
            )))
        }

        let finalReply = narration.joined(separator: " ")
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: contextID,
            text: finalReply,
            originSource: .voice,
            replyKind: .main,
            didStreamNarration: true
        )))

        try await waitUntil {
            speechProvider.spokenUtterances == [finalReply] && timerScheduler.scheduledDelays.count == 4
        }
        let revealDelays = Array(timerScheduler.scheduledDelays.suffix(3))
        guard revealDelays.count == 3 else {
            Issue.record("Expected three annotation reveal timers, got \(timerScheduler.scheduledDelays)")
            return
        }
        let expectedDelays = narration.indices.map { index in
            PickyNarrationPaceModel.speechPrerollSeconds
                + narration[0...index].reduce(0) {
                    $0 + PickyNarrationPaceModel.weightedUnits(forNarration: $1)
                } * PickyNarrationPaceModel.secondsPerWeightUnit
        }

        #expect(revealDelays.elementsEqual(expectedDelays, by: { abs($0 - $1) < 0.05 }))
        #expect(revealDelays[0] < revealDelays[1] && revealDelays[1] < revealDelays[2])
    }

    @Test func completedVoiceInputAllowsCurrentResponseSpeech() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())

        manager.interruptSpokenResponseForVoiceInput()
        manager.beginAwaitingAgentResponse(recognizedTranscript: "새 질문")
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: "새 답변"),
            source: "voice"
        )

        #expect(manager.latestAgentSessionSummary == "새 답변")
        #expect(manager.voiceState == .responding)
    }

    // MARK: - voiceState lifecycle (safety-net regressions)
    //
    // These pin down the rule that the cursor response bubble ("voiceState ==
    // .responding" + non-empty `latestAgentSessionSummary`) must always clear
    // when the underlying interaction projection is no longer speaking — even
    // if the projection moves through a non-`.idle` intermediate state.

    @Test func pickleCompletionReplyDrivesSpeakingProjectionAndClearsViaSpeechFinish() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "session-pickle",
            text: "피클 작업이 완료됐어요.",
            originSource: .system,
            replyKind: .pickleCompletion,
            sessionId: "session-pickle"
        )))
        try await waitUntil { manager.voiceState == .responding }

        #expect(manager.latestAgentSessionSummary == "피클 작업이 완료됐어요.")
        #expect(speechProvider.spokenUtterances == ["피클 작업이 완료됐어요."])

        // Wait past the minimum-display window so .speechFinished routes
        // straight to .idle, and let the FakeSpeechProvider close cleanly.
        try await sleepPast(PickyInteractionReducer.minimumDisplayDuration)
        speechProvider.finishSpeaking()
        try await waitUntil { manager.voiceState == .idle }
    }

    @Test func silentReplyDuringPickleCompletionSpeechLetsItFinishThenReturnsToIdle() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        // Pickle completion → speaking, voiceState = .responding.
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "session-pickle",
            text: "피클 답변",
            originSource: .system,
            replyKind: .pickleCompletion,
            sessionId: "session-pickle"
        )))
        try await waitUntil { manager.voiceState == .responding }
        let stopCountWhilePickleSpeaks = speechProvider.stopCount

        // Before TTS finishes, a system-originated `.main` reply for another request
        // arrives. It is not spoken, so it must not cut the Pickle completion short,
        // and the cursor must still return to idle once that completion ends.
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-typed",
            text: "추가 안내",
            originSource: .system,
            replyKind: .main
        )))
        try await settle()
        #expect(manager.voiceState == .responding)
        #expect(speechProvider.stopCount == stopCountWhilePickleSpeaks)
        #expect(manager.latestAgentSessionSummary == "피클 답변")

        try await sleepPast(PickyInteractionReducer.minimumDisplayDuration)
        speechProvider.finishSpeaking()
        try await waitUntil { manager.voiceState == .idle }
        #expect(speechProvider.spokenUtterances == ["피클 답변"])
    }

    @Test func quickInputWithScreenContextTargetSendsFollowUpWithContextAndClearsTargetByDefault() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        selection.screenContextTargetSessionID = "pickle-target"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: [screenshot(path: "/tmp/picky/shot-1.jpg")]),
            armedPickleDispatchMode: .followUp
        )

        let didSend = await manager.sendDirectMessage("표시한 부분 봐줘", source: .quickInput)
        try await settle()

        #expect(didSend)
        #expect(client.submissions.isEmpty)
        let command = try #require(client.commands.first)
        #expect(command.type == .followUp)
        #expect(command.sessionId == "pickle-target")
        #expect(command.text == "표시한 부분 봐줘")
        #expect(command.context?.source == "text-follow-up")
        #expect(command.context?.transcript == "표시한 부분 봐줘")
        #expect(command.context?.screenshots.map(\.path) == ["/tmp/picky/shot-1.jpg"])
        #expect(command.visualDslEnabled == true)
        #expect(command.context?.warnings == [])
        #expect(selection.screenContextTargetSessionID == nil)

        let context = try #require(command.context)
        let identity = PickyVisualNarrationSegmentIdentity(
            contextId: context.id,
            contextGeneration: 0,
            turnToken: "pickle-turn",
            segmentId: "pickle-text-segment",
            ordinal: 0
        )
        manager.applyAgentEvent(.mainVisualNarrationSegmentPrepared(
            PickyVisualNarrationSegmentPreparedEvent(
                identity: identity,
                visual: .annotations(annotationRequest(
                    id: "pickle-text-rect",
                    mode: .append,
                    contextID: context.id,
                    x: 20
                ))
            )
        ))
        manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: identity,
                index: 0,
                text: "Quick Input 설명입니다.",
                originSource: .textFollowUp,
                replyKind: .main,
                sessionId: "pickle-target"
            )
        ))

        try await waitUntil {
            speechProvider.spokenUtterances == ["Quick Input 설명입니다."]
                && manager.latestAgentSessionSummary == "Quick Input 설명입니다."
        }
    }

    @Test func quickInputWithScreenContextTargetSendsSteerWhenConfigured() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "pickle-target"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: [screenshot(path: "/tmp/picky/shot-1.jpg")]),
            armedPickleDispatchMode: .steer
        )

        let didSend = await manager.sendDirectMessage("표시한 부분 봐줘", source: .quickInput)
        try await settle()

        #expect(didSend)
        let command = try #require(client.commands.first)
        #expect(command.type == .steer)
        #expect(command.sessionId == "pickle-target")
        #expect(command.context?.screenshots.map(\.path) == ["/tmp/picky/shot-1.jpg"])
        #expect(command.visualDslEnabled == true)
        #expect(selection.screenContextTargetSessionID == nil)
    }

    @Test func quickInputWithScreenContextTargetDoesNotEnableVisualDslWithoutScreenshots() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.screenContextTargetSessionID = "pickle-target"
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: []),
            armedPickleDispatchMode: .followUp
        )

        let didSend = await manager.sendDirectMessage("텍스트만 전달", source: .quickInput)
        try await settle()

        #expect(didSend)
        let command = try #require(client.commands.first)
        #expect(command.context?.screenshots.isEmpty == true)
        #expect(command.visualDslEnabled == false)
    }

    @Test func quickInputWithStickyScreenContextTargetKeepsTargetArmedAfterFollowUp() async throws {
        let client = FakeVoiceClient()
        let selection = FakeVoiceSelectionStore()
        selection.setScreenContextTarget(sessionID: "pickle-locked", sticky: true)
        let manager = CompanionManager(
            agentClient: client,
            selectionStore: selection,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator(screenshots: [screenshot(path: "/tmp/picky/shot-locked.jpg")]),
            armedPickleDispatchMode: .followUp
        )

        let didSend = await manager.sendDirectMessage("잠긴 피클에 고정 입력", source: .quickInput)
        try await settle()

        #expect(didSend)
        let command = try #require(client.commands.first)
        #expect(command.type == .followUp)
        #expect(command.sessionId == "pickle-locked")
        // Sticky armed Pickles persist across dispatches so the user can
        // keep speaking/typing without re-arming after every input.
        #expect(selection.screenContextTargetSessionID == "pickle-locked")
        #expect(selection.screenContextTargetSticky == true)
    }

    @Test func voiceReplyPreemptedByQuickInputSubmissionClearsVoiceStateViaSafetyNet() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            voiceContextCaptureCoordinator: fakeContextCaptureCoordinator()
        )

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "session-pickle",
            text: "답변 중",
            originSource: .system,
            replyKind: .pickleCompletion,
            sessionId: "session-pickle"
        )))
        try await waitUntil { manager.voiceState == .responding }

        // Quick-input message preempts the speaking output → waitingForAgent.
        async let success = manager.sendDirectMessage("추가 요청", source: .quickInput)
        try await waitUntil { manager.voiceState != .responding }

        // .waitingForAgent + isWaitingForCursorResponse routes voiceState to
        // .processing, but more importantly it must NOT remain .responding.
        let didSend = await success
        #expect(didSend)
        #expect(manager.voiceState != .responding)
    }

    @Test func savingAnAgentNamePreservesActiveSpeechAndKeepsVoiceProviders() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-name-voice-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = deterministicVoiceSettings()
        settings.defaultCwd = root.path
        settings.mainAgentCwd = root.path
        settings.mainAgentNameSetupCompleted = true
        try store.save(settings)
        let identity = PickyMainAgentIdentityStore(settingsStore: store)
        let factory = FakeVoiceProviderFactory()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings,
            transcriptionProviderFactory: { factory.makeTranscriptionProvider(settings: $0) },
            speechPlaybackProviderFactory: { factory.makeSpeechPlaybackProvider(settings: $0) },
            interactionTimerScheduler: FakeInteractionTimerScheduler(),
            mainAgentIdentity: identity
        )
        let speech = try #require(factory.speechProviders.first)
        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-name-change", text: "계속 읽고 있는 답변",
            originSource: .cli, replyKind: .main
        )))
        try await waitUntil { manager.voiceState == .responding && speech.isSpeaking }
        let stoppedBeforeRename = speech.stopCount

        try await identity.save(name: "루미")
        manager.reloadVoiceProvidersFromSettings(try store.loadStrict())

        #expect(manager.mainAgentIdentity.displayName == "루미")
        #expect(factory.transcriptionSettings.count == 1)
        #expect(factory.speechProviders.count == 1)
        #expect(speech.stopCount == stoppedBeforeRename)
        #expect(speech.isSpeaking)
        #expect(manager.voiceState == .responding)
    }

    @Test func mainModelSettingsChangeDoesNotInterruptActiveReply() async throws {
        let settings = deterministicVoiceSettings()
        let providerFactory = FakeVoiceProviderFactory()
        let timerScheduler = FakeInteractionTimerScheduler()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings,
            transcriptionProviderFactory: { providerFactory.makeTranscriptionProvider(settings: $0) },
            speechPlaybackProviderFactory: { providerFactory.makeSpeechPlaybackProvider(settings: $0) },
            interactionTimerScheduler: timerScheduler
        )
        let speechProvider = try #require(providerFactory.speechProviders.first)

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-model-change",
            text: "모델 설정과 무관하게 계속 표시할 답변",
            originSource: .cli,
            replyKind: .main
        )))
        try await waitUntil { manager.voiceState == .responding && speechProvider.isSpeaking }
        let stopCountBeforeSettingsChange = speechProvider.stopCount

        var updatedSettings = settings
        updatedSettings.mainAgentModelPattern = "openai/gpt-model-change"
        manager.reloadVoiceProvidersFromSettings(updatedSettings)

        #expect(providerFactory.transcriptionSettings.count == 1)
        #expect(providerFactory.speechSettings.count == 1)
        #expect(providerFactory.speechProviders.count == 1)
        #expect(providerFactory.speechProviders.first === speechProvider)
        #expect(speechProvider.stopCount == stopCountBeforeSettingsChange)
        #expect(speechProvider.isSpeaking)
        #expect(manager.voiceState == .responding)
    }

    @Test func voiceSettingsChangeSettlesInterruptedReplyBeforeLaterProjection() async throws {
        let settings = deterministicVoiceSettings()
        let providerFactory = FakeVoiceProviderFactory()
        let timerScheduler = FakeInteractionTimerScheduler()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: settings,
            transcriptionProviderFactory: { providerFactory.makeTranscriptionProvider(settings: $0) },
            speechPlaybackProviderFactory: { providerFactory.makeSpeechPlaybackProvider(settings: $0) },
            interactionTimerScheduler: timerScheduler
        )
        let speechProvider = try #require(providerFactory.speechProviders.first)

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-voice-change",
            text: "음성 설정 변경으로 중단될 답변",
            originSource: .cli,
            replyKind: .main
        )))
        try await waitUntil { manager.voiceState == .responding && speechProvider.isSpeaking }
        #expect(timerScheduler.scheduledDelays == [PickyInteractionReducer.minimumDisplayDuration])

        let sequenceBeforeTimer = manager.interactionProjectionSequence
        timerScheduler.fireNext()
        try await waitUntil { manager.interactionProjectionSequence > sequenceBeforeTimer }
        #expect(timerScheduler.scheduledDelays.isEmpty)

        var updatedSettings = settings
        updatedSettings.ttsEnabled = false
        let sequenceBeforeReload = manager.interactionProjectionSequence
        manager.reloadVoiceProvidersFromSettings(updatedSettings)
        try await waitUntil {
            manager.interactionProjectionSequence > sequenceBeforeReload && manager.voiceState == .idle
        }

        #expect(providerFactory.transcriptionSettings == [settings, updatedSettings])
        #expect(providerFactory.speechSettings == [settings, updatedSettings])
        #expect(providerFactory.speechProviders.count == 2)
        #expect(!speechProvider.isSpeaking)

        let sequenceBeforePointer = manager.interactionProjectionSequence
        manager.applyAgentEvent(.pointerOverlayRequested(PickyPointerOverlayRequest(
            id: "pointer-after-voice-settings",
            contextId: "context-pointer",
            contextGeneration: nil,
            screenId: "screen-1",
            x: 20,
            y: 20,
            label: "Settings",
            clamped: nil,
            screenBounds: PickyCGRect(x: 0, y: 0, width: 100, height: 100),
            screenshotSize: PickyPointerScreenshotSize(width: 100, height: 100)
        )))
        try await waitUntil { manager.interactionProjectionSequence > sequenceBeforePointer }

        #expect(manager.voiceState == .idle)
    }

    @Test func pickleCompletionStaysRespondingWhileTtsIsActive() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let timerScheduler = FakeInteractionTimerScheduler()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            interactionTimerScheduler: timerScheduler
        )

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "session-pickle",
            text: "긴 답변 진행 중",
            originSource: .system,
            replyKind: .pickleCompletion,
            sessionId: "session-pickle"
        )))
        try await waitUntil { manager.voiceState == .responding && speechProvider.isSpeaking }
        #expect(timerScheduler.scheduledDelays == [PickyInteractionReducer.minimumDisplayDuration])

        // The minimum-display timer fires, producing another projection update
        // with state.output still .speaking (timerID cleared, no finishPending).
        // The safety net must NOT mistake this for a stuck-state and clear
        // voiceState — projection.isSpeaking is still true.
        timerScheduler.fireNext()
        try await waitUntil {
            if case .speaking(_, _, _, nil, _, false) = manager.interactionCoordinator.projection.state.output {
                return true
            }
            return false
        }

        #expect(manager.voiceState == .responding)
        #expect(speechProvider.isSpeaking)
    }

    @Test func interactionSpeechWatchdogClearsRespondingWhenProviderNeverFinishes() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            speechWatchdogTimeout: 0.05
        )

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-cli",
            text: "답변은 도착했지만 TTS 완료 콜백이 유실된 상황",
            originSource: .cli,
            replyKind: .main
        )))
        try await waitUntil { manager.voiceState == .responding }
        #expect(speechProvider.isSpeaking)

        try await waitUntil { manager.voiceState == .idle }
        #expect(!speechProvider.isSpeaking)
    }

    @Test func interactionSpeechStartFailureClearsRespondingState() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.shouldStartSpeaking = false
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        manager.applyAgentEvent(.quickReply(PickyQuickReplyEvent(
            contextId: "context-cli",
            text: "TTS 시작 실패 상황",
            originSource: .cli,
            replyKind: .main
        )))

        try await waitUntil { manager.voiceState == .idle }
        #expect(!speechProvider.isSpeaking)
    }

    @Test func systemSpeechProviderRefusesBlankTextWithoutStickingSpeakingState() async throws {
        let synthesizer = FakeNSSpeechSynthesizer()
        let provider = PickySystemSpeechPlaybackProvider(speechSynthesizer: synthesizer)
        var finishCalls = 0

        let started = provider.speak(" \n\t ") { _ in finishCalls += 1 }

        #expect(!started)
        #expect(!provider.isSpeaking)
        #expect(synthesizer.spokenStrings.isEmpty)
        #expect(finishCalls == 0)
    }

    @Test func systemSpeechProviderReturnsFalseWhenImmediateStartSpeakingFails() async throws {
        let synthesizer = FakeNSSpeechSynthesizer()
        synthesizer.startSpeakingResult = false
        let provider = PickySystemSpeechPlaybackProvider(speechSynthesizer: synthesizer, prerollDelay: 0)
        var finishCalls = 0

        let started = provider.speak("엔진이 시작을 거부한 상황") { _ in finishCalls += 1 }

        #expect(!started)
        #expect(!provider.isSpeaking)
        #expect(synthesizer.spokenStrings.count == 1)
        #expect(finishCalls == 1)
    }

    @Test func systemSpeechProviderIgnoresStaleDelegateCallbacksAfterStop() async throws {
        let synthesizer = FakeNSSpeechSynthesizer()
        let provider = PickySystemSpeechPlaybackProvider(speechSynthesizer: synthesizer, prerollDelay: 0)
        var finishes: [Bool] = []

        #expect(provider.speak("첫 번째 발화") { finishes.append($0) })
        provider.stopSpeaking()

        provider.handleDelegateFinish(speechID: UUID(), didFinish: true)
        #expect(!provider.isSpeaking)
        #expect(finishes.isEmpty)
    }

    @Test func systemSpeechPathIsNotClippedBySafetyNetWhenInteractionSpeechIDIsNil() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider
        )

        // `handleAgentSubmissionAccepted` for the legacy receipt path drives the
        // non-interaction `speakSystemMessage` flow. interactionSpeechID stays
        // nil so the safety net must skip the cleanup, otherwise the spoken
        // status message gets clipped the moment any unrelated projection fires.
        manager.beginAwaitingAgentResponse()
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "created-session", message: "안내 메시지"),
            source: "voice"
        )
        #expect(manager.voiceState == .responding)

        // Drive an unrelated reducer event so the interaction projection ticks.
        manager.handleSessionSummaryPresentationChanged(summaryPresentation(
            id: "unrelated",
            title: "Unrelated",
            status: .running,
            lastSummary: "chugging along"
        ))
        try await settle()

        // Still responding because the speak came from the system path, not
        // through the interaction coordinator's .speaking output.
        #expect(manager.voiceState == .responding)
        #expect(speechProvider.spokenUtterances == ["안내 메시지"])

        // When the system speech finishes, voiceState must clear normally.
        speechProvider.finishSpeaking()
        try await waitUntil { manager.voiceState == .idle }
    }

    // MARK: - Projection terminal status -> cursor cleanup (HUD abort regression)

    @Test func projectionSnapshotToFailedReleasesCursorProcessingForAwaitedSession() async throws {
        // Same flow as cancelled, but exercises the .failed terminal status that
        // arrives when a runtime crash / unrecoverable error ends the session without
        // a quickReply.
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-failed")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi")
        #expect(manager.voiceState == .processing)

        manager.handleSessionBecameTerminal(.init(sessionID: "pickle-failed", status: .failed))

        #expect(manager.voiceState == .idle)
        manager.stop()
    }

    @Test func projectionTerminalTransactionReleasesCursorOnlyForItsFirstTerminalTransition() async throws {
        // Driven through the real view-model application path: the publisher now
        // owns the "first terminal arrival" rule, so a repeat of the same terminal
        // status must not reach the manager at all.
        let (manager, viewModel) = makeProjectionWiredCompanion()
        apply(events.snapshotEnvelope(session: session(id: "pickle-projection", status: .running)), to: viewModel)
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-projection")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hello")
        #expect(manager.voiceState == .processing)

        apply(statusTransactionEnvelope(sessionID: "pickle-projection", status: .cancelled), to: viewModel)

        #expect(manager.voiceState == .idle)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)

        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-new")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hello again")
        #expect(manager.voiceState == .processing)
        apply(statusTransactionEnvelope(sessionID: "pickle-projection", status: .cancelled), to: viewModel)

        #expect(manager.voiceState == .processing)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "pickle-new")
        manager.stop()
    }

    @Test func projectionMetadataSummaryRefreshesPassiveCursorText() throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())

        manager.handleSessionSummaryPresentationChanged(summaryPresentation(
            id: "pickle-summary",
            status: .running,
            lastSummary: "Projection summary"
        ))

        #expect(manager.latestAgentSessionSummary == "Projection summary")
        manager.stop()
    }

    @Test func projectionMetadataSummaryIsIgnoredWhileSpokenResponseIsPlaying() throws {
        // The passive cursor text is the same label the spoken reply renders into.
        // While a reply is being spoken, a session summary arriving on the
        // projection channel must not replace the visible answer.
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "pickle-summary", message: "말하고 있는 응답"),
            source: "voice"
        )
        #expect(manager.voiceState == .responding)

        manager.handleSessionSummaryPresentationChanged(summaryPresentation(
            id: "pickle-summary",
            status: .running,
            lastSummary: "Projection summary"
        ))

        #expect(manager.latestAgentSessionSummary == "말하고 있는 응답")
        manager.stop()
    }

    @Test func projectionSnapshotToCancelledForUnrelatedSessionDoesNotReleaseCursor() async throws {
        // The cursor is waiting on pickle-A; an unrelated pickle-B getting cancelled
        // must not yank the cursor out of .processing. Without sessionID matching this
        // would otherwise produce spurious clears whenever ANY background session
        // terminates.
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-A")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi")
        #expect(manager.voiceState == .processing)

        manager.handleSessionBecameTerminal(.init(sessionID: "pickle-B", status: .cancelled))

        #expect(manager.voiceState == .processing, "the cursor was waiting on pickle-A; pickle-B's terminal status must not touch it")
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "pickle-A")
        manager.stop()
    }

    @Test func projectionSnapshotToRunningDoesNotReleaseCursor() async throws {
        // Defensive regression: non-terminal status transitions must keep the cursor's
        // .processing state intact. Driven through the real view-model application
        // path, because the point is that these frames publish no terminal transition.
        let (manager, viewModel) = makeProjectionWiredCompanion()
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-running")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi")
        #expect(manager.voiceState == .processing)

        apply(events.snapshotEnvelope(session: session(id: "pickle-running", status: .running)), to: viewModel)
        apply(events.snapshotEnvelope(session: session(id: "pickle-running", status: .waiting_for_input)), to: viewModel)
        apply(events.snapshotEnvelope(session: session(id: "pickle-running", status: .blocked)), to: viewModel)

        #expect(manager.voiceState == .processing)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "pickle-running")
        manager.stop()
    }

    @Test func projectionSnapshotToCancelledAfterPTTInterruptIsIdempotent() async throws {
        // PTT interrupt already cleared the cursor + voiceFollowUp before the
        // session-level abort reached agentd and bounced back as a projection snapshot.
        // The terminal transition must be a safe no-op (no exceptions, no second
        // mutation of voiceState that would clobber a fresh user input in progress).
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-race")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi")
        manager.interruptSpokenResponseForVoiceInput()
        try await waitUntil { manager.voiceState == .idle }

        manager.handleSessionBecameTerminal(.init(sessionID: "pickle-race", status: .cancelled))

        #expect(manager.voiceState == .idle)
        manager.stop()
    }

    @Test func projectionSnapshotToCompletedDoesNotInterruptOngoingSpokenResponse() async throws {
        // Normal completion delivers a quickReply that already moves voiceState into
        // .responding (and clears the pending timing). A subsequent projection snapshot
        // with .completed must NOT collapse that response back to .idle — the spoken
        // reply is mid-playback.
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "pickle-1", message: "응답이 온 세션"),
            source: "voice"
        )
        #expect(manager.voiceState == .responding)

        manager.handleSessionBecameTerminal(.init(sessionID: "pickle-1", status: .completed))

        #expect(manager.voiceState == .responding, "a late .completed projection snapshot must not abort the in-flight spoken reply")
        manager.stop()
    }

    @Test func repeatedTerminalProjectionSnapshotOnlyTriggersCleanupOnce() async throws {
        // agentd can re-emit a projection snapshot for the same session multiple times
        // (e.g. reconnect snapshot + live update). The cleanup must only happen on
        // the first transition into a terminal status; subsequent terminal updates
        // for the same session must be silent.
        let (manager, viewModel) = makeProjectionWiredCompanion()
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-replay")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi")

        apply(events.snapshotEnvelope(session: session(id: "pickle-replay", status: .cancelled)), to: viewModel)
        try await waitUntil { manager.voiceState == .idle }

        // Start a NEW awaited turn on a different session; the duplicate terminal
        // snapshot for the OLD session must not collapse the new cursor state.
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-new")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi again")
        #expect(manager.voiceState == .processing)
        apply(events.snapshotEnvelope(session: session(id: "pickle-replay", status: .cancelled)), to: viewModel)

        #expect(manager.voiceState == .processing, "a duplicate terminal projection snapshot for the old session must be a no-op")
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == "pickle-new")
        manager.stop()
    }

    @Test func terminalProjectionFrameReleasesCursorInTheSameTurnThatAppliesIt() throws {
        // Cursor release used to run on a second, independently scheduled consumer
        // of the same event stream, so nothing said it had happened by the time the
        // session showed the terminal status. There is no `await` between applying
        // the frame and these assertions.
        let (manager, viewModel) = makeProjectionWiredCompanion()
        apply(events.snapshotEnvelope(session: session(id: "pickle-sync", status: .running)), to: viewModel)
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-sync")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "hi")
        #expect(manager.voiceState == .processing)

        apply(statusTransactionEnvelope(sessionID: "pickle-sync", status: .completed), to: viewModel)

        #expect(viewModel.sessions.first { $0.id == "pickle-sync" }?.status == .completed)
        #expect(manager.voiceState == .idle)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        #expect(manager.latestAgentSessionSummary == "Pickle \u{B7} \(PickyConversationStatusPresentation(status: .completed).label)")
        manager.stop()
    }

    @Test func locallyAbortedSessionStillReleasesCursorWhenTheDaemonReportsItCancelled() async throws {
        // Regression: `abort` optimistically marks the local card `.cancelled`
        // right after sending the command. When the "first terminal arrival"
        // rule read that card, the daemon's own cancelled frame looked like a
        // repeat, so the cursor stayed in `.processing` and the passive summary
        // never refreshed. The rule reads the daemon frame instead.
        let viewModelClient = FakeVoiceClient()
        let (manager, viewModel) = makeProjectionWiredCompanion(viewModelClient: viewModelClient)
        apply(events.snapshotEnvelope(session: session(id: "pickle-abort", status: .running)), to: viewModel)
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-abort")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "그만")
        #expect(manager.voiceState == .processing)

        try await viewModel.abort(sessionID: "pickle-abort")
        #expect(viewModelClient.commands.contains { $0.type == .abort })
        #expect(viewModel.sessions.first { $0.id == "pickle-abort" }?.status == .cancelled,
                "the optimistic local write is the precondition this regression needs")

        apply(statusTransactionEnvelope(sessionID: "pickle-abort", status: .cancelled), to: viewModel)

        #expect(manager.voiceState == .idle)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        #expect(manager.latestAgentSessionSummary == "Pickle \u{B7} \(PickyConversationStatusPresentation(status: .cancelled).label)")
        manager.stop()
    }

    @Test func terminalTransactionBufferedBehindARevisionGapReleasesCursorOnlyAfterRecovery() async throws {
        // A frame the view model never applies must have no side effects. A
        // terminal transaction that arrives behind a revision gap is buffered by
        // the recovery coordinator, so the cursor stays where it is until the
        // correlated recovery snapshot lets the buffered frame replay.
        let viewModelClient = FakeVoiceClient()
        let (manager, viewModel) = makeProjectionWiredCompanion(viewModelClient: viewModelClient)
        apply(events.snapshotEnvelope(session: session(id: "pickle-gap", status: .running), revision: 1), to: viewModel)
        manager.setVoiceFollowUpSessionIDForCurrentUtterance("pickle-gap")
        manager.beginAwaitingAgentResponse(recognizedTranscript: "상태 알려줘")
        #expect(manager.voiceState == .processing)

        apply(statusTransactionEnvelope(sessionID: "pickle-gap", status: .cancelled, baseRevision: 5, revision: 6), to: viewModel)
        #expect(manager.voiceState == .processing, "a buffered frame must not release the cursor")

        try await waitUntil { viewModelClient.commands.contains { $0.type == .getSessionProjectionSnapshot } }
        let request = try #require(viewModelClient.commands.last { $0.type == .getSessionProjectionSnapshot })
        apply(
            recoverySnapshotEnvelope(
                session: session(id: "pickle-gap", status: .running),
                revision: 5,
                requestID: request.requestId
            ),
            to: viewModel
        )

        #expect(viewModel.sessions.first { $0.id == "pickle-gap" }?.status == .cancelled)
        #expect(manager.voiceState == .idle)
        #expect(manager.voiceFollowUpSessionIDForCurrentUtterance == nil)
        manager.stop()
    }

    @Test func speechSanitizerRemovesAsciiAndFullWidthParentheticals() async throws {
        let asciiInput = "배포는 완료됐어요 (https://example.com/run/123)."
        #expect(sanitizedTextForSpeech(asciiInput) == "배포는 완료됐어요.")

        let fullWidthInput = "세션 아이디는 잘 저장됐습니다（session-abc-123）."
        #expect(sanitizedTextForSpeech(fullWidthInput) == "세션 아이디는 잘 저장됐습니다.")

        let multipleInput = "PR (#123) 을 머지했고 (development 브랜치) 로 돌아갔어요."
        #expect(sanitizedTextForSpeech(multipleInput) == "PR 을 머지했고 로 돌아갔어요.")
    }

    @Test func speechSanitizerKeepsPlainText() async throws {
        let plain = "프로덕션으로 올린 명령을 몇 분 안에 모니터링해볼게요."
        #expect(sanitizedTextForSpeech(plain) == plain)
    }

    @Test func speechSanitizerNeutralizesInlinePathsAndUrls() async throws {
        let pathHeavy = "pi-extension 분석은 ~/Documents/pi-extension, agent 분석은 ~/.pi/agent, product 분석은 ~/product 에서 돌렸어요."
        #expect(sanitizedTextForSpeech(pathHeavy) == "pi-extension 분석은 해당 경로, agent 분석은 해당 경로, product 분석은 해당 경로에서 돌렸어요.")

        let withURL = "결과는 https://example.com/report/123 에 있어요."
        #expect(sanitizedTextForSpeech(withURL) == "결과는 링크에 있어요.")
    }

    @Test func speechSanitizerUsesEnglishStandInsForEnglishReplies() {
        let english = "The report is at https://example.com/report/123 and the log is in ~/Library/Logs/picky.log now."
        #expect(sanitizedTextForSpeech(english) == "The report is at a link and the log is in that path now.")
    }

    @Test func speechSanitizerReadsMarkdownTextWithoutInlineSyntax() {
        let markdown = "**회원 상세모달**에서 [설명 문서](https://example.com/guide)와 ![구조도](diagram.png)를 확인합니다."
        #expect(sanitizedTextForSpeech(markdown) == "회원 상세모달에서 설명 문서와 구조도를 확인합니다.")
    }

    @Test func speechSanitizerRemovesMarkdownBlockMarkersButKeepsTextOrder() {
        let markdown = """
        # 핵심 흐름
        - **첫 번째** 단계
        1. [두 번째 단계](https://example.com/two)
        > 마지막 참고
        """
        #expect(sanitizedTextForSpeech(markdown) == "핵심 흐름 첫 번째 단계 두 번째 단계 마지막 참고")
    }

    @Test func speechSanitizerSkipsFencedCodeButReadsInlineCode() {
        let markdown = """
        설정은 `visualDslEnabled`입니다.
        ```swift
        print("**읽지 않음**")
        ```
        이제 완료됐습니다.
        """
        #expect(sanitizedTextForSpeech(markdown) == "설정은 visualDslEnabled입니다. 이제 완료됐습니다.")
    }

    @Test func speechSanitizerDropsStandaloneParentheticalURL() async throws {
        let parentheticalURL = "(https://aws.amazon.com/ec2/pricing/on-demand/)"
        #expect(sanitizedTextForSpeech(parentheticalURL).isEmpty)
    }

    // MARK: - Interaction orchestration

    @Test func mainTurnSettledClearsOnlyMatchingWaitingTurnAndIsIdempotent() async throws {
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            initialSettings: deterministicVoiceSettings()
        )
        let context = context(source: "cli")

        manager.noteExternalSubmission(kind: .submitMain, text: "silent overlay turn", context: context)
        try await waitUntil { manager.isWaitingForCursorResponse }
        manager.beginAwaitingAgentResponse(recognizedTranscript: "show the setting")
        manager.handleAgentSubmissionAccepted(
            receipt: PickyAgentSubmissionReceipt(sessionID: "deferred-settle-session", message: ""),
            source: "voice-follow-up"
        )

        #expect(manager.voiceState == .processing)
        #expect(manager.voicePromptBubbleState == .recognized("show the setting"))
        #expect(manager.isWaitingForCursorResponse)

        let sequenceBeforeUnrelatedSettle = manager.interactionProjectionSequence
        manager.applyAgentEvent(.mainTurnSettled(contextId: "unrelated-context"))
        try await waitUntil { manager.interactionProjectionSequence > sequenceBeforeUnrelatedSettle }

        #expect(manager.voiceState == .processing)
        #expect(manager.voicePromptBubbleState == .recognized("show the setting"))
        #expect(manager.isWaitingForCursorResponse)

        manager.applyAgentEvent(.mainTurnSettled(contextId: context.id))
        try await waitUntil {
            manager.voiceState == .idle
                && manager.voicePromptBubbleState == .hidden
                && !manager.isWaitingForCursorResponse
        }

        let settledVoiceState = manager.voiceState
        let settledPromptBubbleState = manager.voicePromptBubbleState
        let settledWaitingProjection = manager.isWaitingForCursorResponse
        let sequenceBeforeDuplicateSettle = manager.interactionProjectionSequence
        manager.applyAgentEvent(.mainTurnSettled(contextId: context.id))
        try await waitUntil { manager.interactionProjectionSequence > sequenceBeforeDuplicateSettle }

        #expect(manager.voiceState == settledVoiceState)
        #expect(manager.voicePromptBubbleState == settledPromptBubbleState)
        #expect(manager.isWaitingForCursorResponse == settledWaitingProjection)

        try await sleepPast(CompanionManager.minimumVoiceProcessingDisplayDuration)
        #expect(manager.latestAgentSessionSummary == L10n.t("agent.summary.preparingResponse"))
    }

    @Test func annotationPointerParkAppendAndSettleUpdatesOnlyCurrentPointer() async throws {
        let speechProvider = FakeSpeechPlaybackProvider()
        speechProvider.supportsIncrementalPlayback = true
        let timerScheduler = FakeInteractionTimerScheduler()
        let manager = CompanionManager(
            agentClient: FakeVoiceClient(),
            selectionStore: FakeVoiceSelectionStore(),
            speechPlaybackProvider: speechProvider,
            initialSettings: deterministicVoiceSettings(),
            interactionTimerScheduler: timerScheduler
        )
        let contextID = "annotation-pointer-context"

        manager.applyAgentEvent(.mainNarrationChunk(PickyMainNarrationChunkEvent(
            contextId: contextID,
            text: "First annotation is visible.",
            originSource: .voice,
            replyKind: .main,
            sessionId: nil
        )))
        try await waitUntil {
            speechProvider.spokenUtterances == ["First annotation is visible."]
                && timerScheduler.pendingOperationCount == 1
        }

        manager.applyAgentEvent(.annotationOverlayRequested(annotationRequest(
            id: "first",
            mode: .append,
            contextID: contextID,
            x: 20
        )))
        try await waitUntil { timerScheduler.pendingOperationCount == 2 }
        timerScheduler.fireAll()
        try await waitUntil { manager.detectedElementPointerID == "annotation-first" }

        let firstLocation = manager.detectedElementScreenLocation
        #expect(manager.detectedElementParksAtTarget)
        #expect(!manager.detectedElementReturnsToCursor)

        let sequenceBeforePark = manager.interactionProjectionSequence
        manager.parkPointerAnimation(pointerID: "annotation-first")
        try await waitUntil { manager.interactionProjectionSequence > sequenceBeforePark }

        manager.applyAgentEvent(.annotationOverlayRequested(annotationRequest(
            id: "second",
            mode: .append,
            contextID: contextID,
            x: 300
        )))
        try await waitUntil { timerScheduler.pendingOperationCount == 1 }
        timerScheduler.fireAll()
        try await waitUntil { manager.detectedElementPointerID == "annotation-second" }

        #expect(manager.detectedElementScreenLocation != firstLocation)
        #expect(manager.detectedElementParksAtTarget)
        #expect(!manager.detectedElementReturnsToCursor)

        manager.parkPointerAnimation(pointerID: "annotation-first")
        manager.advancePointerAnimation(pointerID: "annotation-first")
        #expect(manager.detectedElementPointerID == "annotation-second")
        #expect(manager.detectedElementParksAtTarget)

        let sequenceBeforeSpeechFinish = manager.interactionProjectionSequence
        speechProvider.finishSpeaking()
        try await waitUntil { manager.interactionProjectionSequence > sequenceBeforeSpeechFinish }

        manager.applyAgentEvent(.mainTurnSettled(contextId: contextID))
        try await waitUntil {
            manager.detectedElementPointerID == "annotation-second"
                && !manager.detectedElementParksAtTarget
                && manager.detectedElementReturnsToCursor
        }
    }

    @Test func replaceTextSampleIsJoinedIntoVisibleAnnotationsAndFailuresFallBack() async throws {
        for sampled in [true, false] {
            let speechProvider = FakeSpeechPlaybackProvider()
            speechProvider.supportsIncrementalPlayback = true
            let manager = CompanionManager(
                agentClient: FakeVoiceClient(),
                selectionStore: FakeVoiceSelectionStore(),
                speechPlaybackProvider: speechProvider
            )
            let sample = PickyReplaceTextStyle(
                background: PickyScreenshotSampleColor(red: 0.15, green: 0.39, blue: 0.92),
                foreground: PickyScreenshotSampleColor(red: 1, green: 1, blue: 1),
                fontSize: 15, isSemibold: true, lineCount: 1, linePitch: nil,
                isCentered: true, leadingRoom: 20, trailingRoom: 20
            )
            var sampledIDs: [[String]] = []
            manager.replaceTextSamples.sampler = { annotations in
                sampledIDs.append(annotations.map(\.id))
                return sampled ? Dictionary(uniqueKeysWithValues: annotations.map { ($0.id, sample) }) : [:]
            }
            let identity = PickyVisualNarrationSegmentIdentity(
                contextId: "replace-context",
                contextGeneration: 1,
                turnToken: "main-turn-1",
                segmentId: "segment",
                ordinal: 0
            )

            manager.applyAgentEvent(.mainVisualNarrationSegmentPrepared(PickyVisualNarrationSegmentPreparedEvent(
                identity: identity,
                visual: .annotations(PickyAnnotationOverlayRequest(
                    id: "replace-request",
                    mode: .append,
                    annotations: [
                        PickyAnnotationOverlayAnnotation(id: "button", shape: .rect, x: 40, y: 300, w: 96, h: 28, replaceText: "시작하기"),
                        PickyAnnotationOverlayAnnotation(id: "outline", shape: .rect, x: 40, y: 40, w: 96, h: 28, label: "영역"),
                    ],
                    contextId: identity.contextId,
                    contextGeneration: identity.contextGeneration,
                    screenId: "screen",
                    screenBounds: PickyCGRect(x: 0, y: 0, width: 1440, height: 900),
                    screenshotSize: PickyPointerScreenshotSize(width: 1440, height: 900)
                ))
            )))
            manager.applyAgentEvent(.mainVisualNarrationSegmentSentence(PickyVisualNarrationSegmentSentenceEvent(
                identity: identity,
                index: 0,
                text: "화면을 번역했어요.",
                originSource: .voiceFollowUp,
                replyKind: .main,
                sessionId: nil
            )))

            let expected: PickyReplaceTextAppearance = sampled ? .sampled(sample) : .unavailable
            try await waitUntil {
                manager.agentAnnotations.first { $0.id == "button" }?.replaceAppearance == expected
            }
            #expect(sampledIDs == [["button"]])
            #expect(manager.agentAnnotations.first { $0.id == "outline" }?.replaceAppearance == nil)
        }
    }

    // MARK: - External CLI submissions

    @Test func externalSubmitMainFlipsCursorIntoWaitingForAgent() async throws {
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())

        manager.noteExternalSubmission(kind: .submitMain, text: "hello from cli", context: context(source: "cli"))

        try await waitUntil { manager.isWaitingForCursorResponse }
    }

    @Test func externalCreatePickleDoesNotFlipCursorIntoWaitingForAgent() async throws {
        // `picky pickle-create` delegates work to a Pickle: no main quickReply for the
        // captured contextID will arrive, so flipping into `.waitingForAgent` would park
        // the cursor on the yellow loading state for the whole Pickle run.
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: FakeVoiceSelectionStore())

        manager.noteExternalSubmission(kind: .createPickle, text: "", context: context(source: "cli"))

        // createPickle is rejected synchronously and schedules no timer, so a
        // settle() beat is enough for any stray coordinator hop to surface.
        try await settle()
        #expect(!manager.isWaitingForCursorResponse)
    }

    private func annotationRequest(
        id: String,
        mode: PickyAnnotationOverlayMode,
        contextID: String,
        x: Double
    ) -> PickyAnnotationOverlayRequest {
        PickyAnnotationOverlayRequest(
            id: "annotations-\(id)",
            mode: mode,
            annotations: [PickyAnnotationOverlayAnnotation(
                id: id,
                shape: .rect,
                x: x,
                y: 40,
                w: 100,
                h: 30,
                x1: nil,
                y1: nil,
                x2: nil,
                y2: nil,
                spotlight: nil,
                label: id,
                clamped: nil
            )],
            contextId: contextID,
            contextGeneration: 1,
            screenId: "screen",
            screenBounds: PickyCGRect(x: 0, y: 0, width: 800, height: 600),
            screenshotSize: PickyPointerScreenshotSize(width: 800, height: 600)
        )
    }

    private func screenCaptureDeclinedError() -> NSError {
        NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.userDeclined.rawValue)
    }

    /// A monitor whose probes report every permission granted, including a
    /// persisted screen-content grant.
    private func grantedPermissionMonitor(
        onForgetScreenContent: @escaping @MainActor () -> Void = {}
    ) -> PickyPermissionMonitor {
        var probes = PickyPermissionMonitor.Probes()
        probes.accessibility = { true }
        probes.screenRecording = { true }
        probes.microphone = { true }
        probes.persistedScreenContent = { true }
        probes.persistScreenContent = {}
        probes.forgetScreenContent = onForgetScreenContent
        let monitor = PickyPermissionMonitor(probes: probes, forceMissing: false)
        monitor.refresh()
        return monitor
    }

    private func fakeContextCaptureCoordinator(
        screenshots: [PickyScreenshotContext] = [],
        captureGate: FakeCaptureGate? = nil,
        captureError: Error? = nil,
        onScreenCapture: @escaping @MainActor (PickyScreenContextDisplayOverrides) -> Void = { _ in },
        onContextPreparation: @escaping @MainActor (PickyInkCapture?) -> Void = { _ in }
    ) -> PickyVoiceContextCaptureCoordinator {
        PickyVoiceContextCaptureCoordinator(
            screenCapture: { _, _, _, _, displayOverrides, _ in
                onScreenCapture(displayOverrides)
                if let captureGate {
                    await captureGate.wait()
                }
                if let captureError { throw captureError }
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
            contextPreparer: { _, source, inkCapture, _ in
                onContextPreparation(inkCapture)
                return PickyPreparedContextPacket(
                    id: "typed-context",
                    source: source,
                    capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
                    selectedText: nil,
                    cwd: "/tmp/project",
                    activeApp: nil,
                    activeWindow: nil,
                    browser: nil,
                    screenshots: screenshots,
                    inkMarks: [],
                    warnings: []
                )
            }
        )
    }

    private func inkCapture(id: String, points: [CGPoint]) -> PickyInkCapture {
        PickyInkCapture(
            id: id,
            source: .text,
            startedAt: Date(timeIntervalSince1970: 1_800_000_000),
            endedAt: Date(timeIntervalSince1970: 1_800_000_001),
            strokes: [PickyInkCaptureStroke(
                id: "\(id)-stroke",
                source: .text,
                points: points.map(PickyCGPoint.init),
                strokeWidth: 8,
                opacity: 0.34
            )]
        )
    }

    private func screenshot(path: String) -> PickyScreenshotContext {
        PickyScreenshotContext(
            id: "shot-1",
            label: "Display 1",
            path: path,
            screenId: "screen1",
            bounds: nil
        )
    }

    private func visualNarrationIdentity(
        segmentID: String,
        ordinal: Int
    ) -> PickyVisualNarrationSegmentIdentity {
        PickyVisualNarrationSegmentIdentity(
            contextId: "visual-context",
            contextGeneration: 1,
            turnToken: "main-turn-1",
            segmentId: segmentID,
            ordinal: ordinal
        )
    }

    private func visualNarrationPointRequest(id: String) -> PickyPointerOverlayRequest {
        PickyPointerOverlayRequest(
            id: id,
            contextId: "visual-context",
            contextGeneration: 1,
            screenId: "screen-main",
            x: 30,
            y: 40,
            label: "target",
            clamped: nil,
            screenBounds: PickyCGRect(x: 0, y: 0, width: 100, height: 100),
            screenshotSize: PickyPointerScreenshotSize(width: 100, height: 100)
        )
    }

    private func context(source: String) -> PickyContextPacket {
        PickyContextPacket(
            id: "context-voice",
            source: source,
            capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
            transcript: "continue",
            selectedText: nil,
            cwd: "/tmp/project",
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: []
        )
    }

    private func deterministicVoiceSettings() -> PickySettings {
        let appSupportRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-companion-manager-tests", isDirectory: true)
        return PickySettings.defaults(appSupportRoot: appSupportRoot, seedDefaultWorkspace: false)
    }

    private func settle() async throws {
        try await Task.sleep(nanoseconds: 50_000_000)
    }

    /// Sleeps just past `interval` so production timers tuned to that constant
    /// have definitely fired (or, for negative checks, definitely had their
    /// chance to fire). Deriving the wait from the production constant keeps
    /// these tests valid if the constant is retuned.
    private func sleepPast(_ interval: TimeInterval, margin: TimeInterval = 0.1) async throws {
        try await Task.sleep(nanoseconds: UInt64((interval + margin) * 1_000_000_000))
    }

    private func session(id: String, status: PickySessionStatus) -> PickyAgentSession {
        PickyAgentSession(
            id: id,
            title: "Pickle",
            status: status,
            cwd: nil,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            updatedAt: Date(timeIntervalSince1970: 1_800_000_001),
            lastSummary: nil,
            logs: [],
            tools: [],
            artifacts: [],
            changedFiles: []
        )
    }

    private func summaryPresentation(
        id: String,
        title: String = "Pickle",
        status: PickySessionStatus,
        lastSummary: String = ""
    ) -> PickySessionSummaryPresentation {
        PickySessionSummaryPresentation(sessionID: id, title: title, status: status, lastSummary: lastSummary)
    }

    /// Companion subscribed to a real view model, for the invariants that only
    /// exist once a projection frame is actually folded into session state
    /// (first-terminal-arrival dedupe, non-terminal frames publishing nothing).
    private func makeProjectionWiredCompanion(
        selectionStore: FakeVoiceSelectionStore = FakeVoiceSelectionStore(),
        viewModelClient: FakeVoiceClient? = nil
    ) -> (CompanionManager, PickySessionListViewModel) {
        let viewModel = PickySessionListViewModel(
            client: viewModelClient ?? FakeVoiceClient(),
            notificationCenter: PickyNoopNotificationCenter(),
            notificationPreferencesProvider: PickyStubNotificationPreferences(),
            selectionStore: selectionStore,
            sessionProjectionStorage: PickyRegistrySessionProjectionStorage()
        )
        let manager = CompanionManager(agentClient: FakeVoiceClient(), selectionStore: selectionStore)
        manager.bindSessionProjectionTransitions(to: viewModel.sessionProjectionTransitions)
        return (manager, viewModel)
    }

    private func apply(_ envelope: PickyEventEnvelope, to viewModel: PickySessionListViewModel) {
        viewModel.apply(.protocolEvent(envelope))
    }

    private func statusTransactionEnvelope(sessionID: String, status: PickySessionStatus) -> PickyEventEnvelope {
        events.transactionEnvelope(
            sessionID: sessionID,
            mutations: [PickyProjectionEventFixtures.metaPatchMutation("\"status\":\"\(status.rawValue)\"")]
        )
    }

    /// A status transaction with hand-picked revisions, so a test can create the
    /// revision gap that makes the recovery coordinator buffer the frame.
    private func statusTransactionEnvelope(
        sessionID: String,
        status: PickySessionStatus,
        baseRevision: Int,
        revision: Int
    ) -> PickyEventEnvelope {
        let json = """
        {"sessionId":"\(sessionID)","epoch":"\(events.epoch)","baseRevision":\(baseRevision),"revision":\(revision),"mutations":[{"type":"metaPatch","patch":{"status":"\(status.rawValue)"}}]}
        """
        let transaction = try! JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickySessionProjectionTransaction.self, from: Data(json.utf8))
        return PickyEventEnvelope(
            id: "transaction-\(sessionID)-\(revision)",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionEventFixtures.defaultTimestamp,
            event: .sessionProjectionTransaction(transaction)
        )
    }

    private func recoverySnapshotEnvelope(
        session: PickyAgentSession,
        revision: Int,
        requestID: String?
    ) -> PickyEventEnvelope {
        PickyEventEnvelope(
            id: "recovery-snapshot-\(session.id)-\(revision)",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionEventFixtures.defaultTimestamp,
            event: .sessionProjectionSnapshot(events.snapshot(session: session, revision: revision, requestID: requestID))
        )
    }

    private func projectionTransaction(
        sessionID: String,
        status: PickySessionStatus,
        lastSummary: String? = nil
    ) -> PickySessionProjectionTransaction {
        let summary = lastSummary.map { ",\"lastSummary\":\"\($0)\"" } ?? ""
        let json = """
        {"sessionId":"\(sessionID)","epoch":"companion-test","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"status":"\(status.rawValue)"\(summary)}}]}
        """
        return try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: Data(json.utf8))
    }

    /// Polls `predicate` up to two seconds so timing-sensitive expectations stay
    /// stable when the test runner is under heavy parallel load. Records a
    /// regular `#expect` failure if the predicate never holds within the
    /// budget so debugging output points at the actual mismatch.
    private func waitUntil(_ predicate: @escaping @MainActor () -> Bool) async throws {
        for _ in 0..<100 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        #expect(predicate())
    }

    // MARK: - Lifecycle ownership

    @Test func stopDisconnectsAgentClientByDefault() async {
        // Default `ownsAgentClientLifecycle == true`: the manager treats the
        // agentClient as its own and is responsible for shutting it down.
        // This is the existing behavior for tests and headless harnesses
        // that pass in their own fake client.
        let client = FakeVoiceClient()
        let manager = CompanionManager(agentClient: client, selectionStore: FakeVoiceSelectionStore())
        manager.stop()
        #expect(client.disconnectCalls == 1)
    }

    @Test func stopDoesNotDisconnectSharedAgentClient() async {
        // When `ownsAgentClientLifecycle == false` the agentClient is
        // shared with another owner (in production the HUD owns the
        // router). Calling `disconnect` from here would tear down the
        // primary daemon socket AND every cached child connection out
        // from under the HUD viewModel, so the manager must leave
        // lifecycle to the actual owner.
        let client = FakeVoiceClient()
        let manager = CompanionManager(
            agentClient: client,
            ownsAgentClientLifecycle: false,
            selectionStore: FakeVoiceSelectionStore()
        )
        manager.stop()
        #expect(client.disconnectCalls == 0)
    }
}
