//
//  PickyRemoteHubTests.swift
//  PickyTests
//
//  The app side of remote access: which app action each phone request runs,
//  what the Mac must not do while it runs, and what the hub tells the gateway.
//

import AVFoundation
import Combine
import Foundation
import Speech
import SwiftUI
import Testing
@testable import Picky

// MARK: - Fakes

@MainActor
private final class FakeRemoteMainAgent: PickyRemoteMainAgentActions {
    var sentText: [String] = []
    var abortCount = 0
    var answers: [(String, JSONValue)] = []
    var sendError: Error?

    var sentContextIDs: [String?] = []
    var sentChannels: [String?] = []
    var sentReplies: [PickyReplyReference?] = []

    func submitMainFromRemote(text: String, contextId: String?, channel: String?, replyTo: PickyReplyReference?) async throws {
        if let sendError { throw sendError }
        sentText.append(text)
        sentReplies.append(replyTo)
        sentContextIDs.append(contextId)
        sentChannels.append(channel)
    }
    func abortMainFromRemote() async throws { abortCount += 1 }
    func answerMainQuestionFromRemote(requestID: String, value: JSONValue) async throws {
        answers.append((requestID, value))
    }
    var newConversationCount = 0
    func startNewMainConversationFromRemote() async throws { newConversationCount += 1 }
}

@MainActor
private final class FakeRemoteDictation: PickyRemoteDictationTranscribing {
    var result: Result<String, Error> = .success("hello from the phone")
    var requestedPaths: [String] = []

    func transcribe(filePath: String, mime: String) async throws -> String {
        requestedPaths.append(filePath)
        return try result.get()
    }
}

@MainActor
private final class FakeHubTransport: PickyRemoteHubTransport {
    var onMessage: ((PickyGatewayToHubMessage) -> Void)?
    var onConnectedChange: ((Bool) -> Void)?
    private(set) var sent: [PickyHubToGatewayMessage] = []
    private(set) var connectedURLs: [URL] = []
    private(set) var connectedTokens: [String] = []
    private(set) var disconnectCount = 0

    func connect(url: URL, token: String) {
        connectedURLs.append(url)
        connectedTokens.append(token)
    }

    func disconnect() {
        disconnectCount += 1
        onConnectedChange?(false)
    }

    func send(_ message: PickyHubToGatewayMessage) {
        sent.append(message)
    }

    func simulateConnected() {
        onConnectedChange?(true)
    }

    func simulateDisconnected() {
        onConnectedChange?(false)
    }

    var sentTypes: [String] { sent.map(\.type) }

    func lastMainAgentName() -> String? {
        for message in sent.reversed() {
            if case .config(_, _, let name) = message { return name }
        }
        return nil
    }

    func lastConfig() -> (publicUrl: String?, dictation: PickyRemoteDictationAvailability)? {
        for message in sent.reversed() {
            if case .config(let publicUrl, let dictation, _) = message { return (publicUrl, dictation) }
        }
        return nil
    }
}

@MainActor
private final class FakePairingAttention: PickyRemotePairingAttending {
    private(set) var arrived: [String] = []
    private(set) var settledCount = 0
    private(set) var locks: [PickyRemoteLockStatus] = []
    private(set) var liftedCount = 0
    func requestArrived(_ request: PickyRemotePairingApprovalRequest) { arrived.append(request.requestId) }
    func requestSettled() { settledCount += 1 }
    func remoteLocked(_ status: PickyRemoteLockStatus) { locks.append(status) }
    func remoteLockLifted() { liftedCount += 1 }
}

private final class FakeGateway: PickyRemoteGatewayControlling {
    private(set) var state: PickyRemoteGatewayState = .stopped
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?
    private(set) var startCalls: [(port: Int, token: String)] = []
    private(set) var webEnabledCalls: [Bool] = []
    private(set) var stopCount = 0

    func start(port: Int, hubToken: String, appSupportRoot: URL, webEnabled: Bool) {
        startCalls.append((port, hubToken))
        webEnabledCalls.append(webEnabled)
        transition(to: .starting)
    }

    func stop() {
        stopCount += 1
        transition(to: .stopped)
    }

    func stopAndWaitForExit() { stop() }

    func transition(to next: PickyRemoteGatewayState) {
        state = next
        onStateChange?(next)
    }
}

@MainActor
private final class FakeQuickTunnel: PickyQuickTunnelControlling {
    private(set) var state: PickyQuickTunnelState = .stopped
    var onStateChange: ((PickyQuickTunnelState) -> Void)?
    private(set) var startPorts: [Int] = []
    private(set) var restartPorts: [Int] = []
    private(set) var stopCount = 0
    private(set) var waitedStopCount = 0

    func start(port: Int) {
        startPorts.append(port)
        if state == .stopped { transition(to: .starting) }
    }

    func restart(port: Int) {
        restartPorts.append(port)
        transition(to: .starting)
    }

    func stop() {
        stopCount += 1
        transition(to: .stopped)
    }

    func stopAndWaitForExit() {
        waitedStopCount += 1
        transition(to: .stopped)
    }

    func transition(to next: PickyQuickTunnelState) {
        state = next
        onStateChange?(next)
    }
}

/// One websocket the hub can be driven over, with the frames the gateway would
/// have sent enqueued by the test.
private final class FakeHubSocket: PickyWebSocketTask, @unchecked Sendable {
    private let lock = NSLock()
    private let inbox = FakeWebSocketInbox()
    private var continuation: AsyncStream<FakeWebSocketInbox.Frame>.Continuation { inbox.continuation }
    private var _sent: [String] = []
    private var _didCancel = false

    var sentTexts: [String] { lock.withLock { _sent } }
    var didCancel: Bool { lock.withLock { _didCancel } }

    struct Dropped: Error {}

    func deliverGatewayHello() {
        continuation.yield(.success(.string(
            "{\"type\":\"gateway.hello\",\"protocolVersion\":\(PickyRemoteHubProtocol.version),\"version\":\"1\",\"port\":17640}"
        )))
    }

    func drop() { continuation.yield(.failure(Dropped())) }

    func resume() {}

    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        guard case .string(let text) = message else { return }
        lock.withLock { _sent.append(text) }
    }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        try await inbox.receive()
    }

    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        lock.withLock { _didCancel = true }
        continuation.finish()
    }
}

private final class FakeHubSocketFactory: PickyWebSocketTaskMaking, @unchecked Sendable {
    private let lock = NSLock()
    private var _sockets: [FakeHubSocket] = []

    var sockets: [FakeHubSocket] { lock.withLock { _sockets } }

    func makeWebSocketTask(url: URL, token: String) -> PickyWebSocketTask {
        let socket = FakeHubSocket()
        lock.withLock { _sockets.append(socket) }
        return socket
    }
}

@MainActor
private final class FakeOverlaySource: PickyRemoteOverlaySource {
    var snapshot = PickyRemoteOverlaySnapshot.empty
    let subject = PassthroughSubject<PickyRemoteOverlaySnapshot, Never>()

    func currentRemoteOverlay() -> PickyRemoteOverlaySnapshot { snapshot }
    var remoteOverlayPublisher: AnyPublisher<PickyRemoteOverlaySnapshot, Never> { subject.eraseToAnyPublisher() }
}

@MainActor
private final class FakeHostEndpointSource: PickyRemoteHostEndpointSource {
    var endpoint = PickyRemoteHostEndpoint(token: "tok", url: "ws://127.0.0.1:17630/")
    let subject = PassthroughSubject<PickyRemoteHostEndpoint, Never>()

    func currentRemoteHostEndpoint() -> PickyRemoteHostEndpoint { endpoint }
    var remoteHostEndpointPublisher: AnyPublisher<PickyRemoteHostEndpoint, Never> { subject.eraseToAnyPublisher() }
}

// MARK: - Request handler

@MainActor
struct PickyRemoteHubRequestHandlerTests {
    private func make() -> (PickyRemoteHubRequestHandler, FakeRemoteMainAgent, FakeRemoteDictation) {
        let mainAgent = FakeRemoteMainAgent()
        let dictation = FakeRemoteDictation()
        return (
            PickyRemoteHubRequestHandler(mainAgent: mainAgent, dictation: dictation),
            mainAgent,
            dictation
        )
    }

    @Test func everyRequestReachesTheAppActionThatOwnsIt() async throws {
        let (handler, mainAgent, dictation) = make()

        _ = await handler.handle(requestId: "r2", request: .mainSend(text: "hello", contextId: nil, channel: "telegram"))
        _ = await handler.handle(requestId: "r3", request: .mainAbort)
        _ = await handler.handle(requestId: "r4", request: .mainAnswer(requestId: "q1", value: .string("yes")))
        // A messenger's `/new`.
        #expect(await handler.handle(requestId: "r5", request: .mainNew) == .ok(requestId: "r5", data: nil))
        #expect(mainAgent.newConversationCount == 1)
        #expect(mainAgent.sentText == ["hello"])
        #expect(mainAgent.sentChannels == ["telegram"])
        #expect(mainAgent.abortCount == 1)
        #expect(mainAgent.answers.map(\.0) == ["q1"])

        let transcribed = await handler.handle(
            requestId: "r7",
            request: .dictationTranscribe(filePath: "/tmp/clip.m4a", mime: "audio/mp4")
        )
        #expect(transcribed == .ok(requestId: "r7", data: .object(["text": .string("hello from the phone")])))
        #expect(dictation.requestedPaths == ["/tmp/clip.m4a"])
    }

    /// The phone turns these codes into copy, so a dictation failure must not
    /// arrive as a generic error.
    @Test func failuresKeepTheirWireCode() async throws {
        let (handler, mainAgent, dictation) = make()
        dictation.result = .failure(PickyRemoteHubError(code: PickyRemoteHubErrorCode.macPermission, message: "needs permission"))
        let denied = await handler.handle(requestId: "r1", request: .dictationTranscribe(filePath: "/tmp/a.m4a", mime: "audio/mp4"))
        #expect(denied == .failure(requestId: "r1", code: PickyRemoteHubErrorCode.macPermission, message: "needs permission"))

        struct Boom: Error, LocalizedError { var errorDescription: String? { "boom" } }
        mainAgent.sendError = Boom()
        let failed = await handler.handle(requestId: "r2", request: .mainSend(text: "hi", contextId: nil))
        #expect(failed == .failure(requestId: "r2", code: PickyRemoteHubErrorCode.failed, message: "boom"))
    }

    @Test func requestsAreRefusedWhenTheAppSideIsGone() async throws {
        let handler = PickyRemoteHubRequestHandler(mainAgent: nil, dictation: nil)
        let response = await handler.handle(requestId: "r1", request: .mainSend(text: "hi", contextId: nil))
        guard case .failure(_, let code, _) = response else {
            Issue.record("Expected a failure, got \(response)")
            return
        }
        #expect(code == PickyRemoteHubErrorCode.macUnavailable)
    }
}

// MARK: - Main-agent adapter

@MainActor
struct PickyRemoteMainAgentAdapterTests {
    private final class Recorder {
        var steps: [String] = []
        var submissions: [PickyAgentSubmission] = []
        var notedContexts: [PickyContextPacket] = []
        var cancelSources: [PickyMainTurnCancellationSource] = []
        var cancelResult = true
        var answerError: Error?
        var newConversation: (started: Bool, error: String?) = (true, nil)
    }

    private func make(_ recorder: Recorder) -> PickyRemoteMainAgentAdapter {
        PickyRemoteMainAgentAdapter(host: {
            PickyRemoteMainAgentAdapter.Host(
                noteSubmission: { context in
                    recorder.steps.append("note")
                    recorder.notedContexts.append(context)
                },
                submit: { submission in
                    recorder.steps.append("submit")
                    recorder.submissions.append(submission)
                },
                cancelMainTurn: { source in
                    recorder.cancelSources.append(source)
                    return recorder.cancelResult
                },
                answerQuestion: { _, _ in recorder.answerError },
                startNewConversation: {
                    recorder.steps.append("new")
                    return recorder.newConversation
                }
            )
        })
    }

    /// Registration has to happen before the submission leaves: once the
    /// daemon replies for an unregistered context the Mac has already decided
    /// to show it.
    @Test func submissionRegistersTheRemoteOwnerBeforeItSends() async throws {
        let recorder = Recorder()
        try await make(recorder).submitMainFromRemote(text: "  ship it  ")

        #expect(recorder.steps == ["note", "submit"])
        let submission = try #require(recorder.submissions.first)
        #expect(submission.transcript == "ship it")
        #expect(submission.context.id == recorder.notedContexts.first?.id)
        // Nothing about this Mac's screen belongs in a phone turn.
        #expect(submission.context.screenshots.isEmpty)
        #expect(submission.context.activeApp == nil)
        #expect(submission.context.selectedText == nil)
        #expect(submission.context.warnings.contains("remote=true"))
        // A phone names no channel; agentd shows it as `- Channel: phone`.
        #expect(!submission.context.warnings.contains { $0.hasPrefix("channel=") })
    }

    /// agentd's prompt tells the main agent which messenger a request came
    /// through from this marker (`- Channel: telegram`).
    @Test func aMessengerSubmissionNamesItsChannel() async throws {
        let recorder = Recorder()
        try await make(recorder).submitMainFromRemote(text: "status?", contextId: nil, channel: "telegram")

        let submission = try #require(recorder.submissions.first)
        #expect(submission.context.warnings == ["remote=true", "channel=telegram"])
    }

    /// A phone's Reply or a Telegram reply reaches the agent on the context packet, still with nothing from this Mac's screen.
    @Test func aReplyRidesOnTheRemoteContext() async throws {
        let recorder = Recorder()
        let reply = try #require(PickyReplyReference(role: .assistant, text: "내일 3시에 회의를 잡았어요."))
        try await make(recorder).submitMainFromRemote(text: "4시로 바꿔", contextId: nil, channel: "telegram", replyTo: reply)

        let submission = try #require(recorder.submissions.first)
        #expect(submission.context.replyTo == reply)
        #expect(submission.context.screenshots.isEmpty)
        #expect(submission.context.warnings == ["remote=true", "channel=telegram"])
    }

    @Test func emptyMessagesAreRejectedWithoutTouchingTheAgent() async {
        let recorder = Recorder()
        await #expect(throws: PickyRemoteHubError.self) {
            try await make(recorder).submitMainFromRemote(text: "   ")
        }
        #expect(recorder.steps.isEmpty)
    }

    @Test func stopFromThePhoneUsesTheMainCancelPathAndReportsRefusal() async throws {
        let recorder = Recorder()
        try await make(recorder).abortMainFromRemote()
        #expect(recorder.cancelSources == [.remote])

        recorder.cancelResult = false
        await #expect(throws: PickyRemoteHubError.self) {
            try await make(recorder).abortMainFromRemote()
        }
    }

    @Test func answerFailuresReachThePhone() async throws {
        let recorder = Recorder()
        try await make(recorder).answerMainQuestionFromRemote(requestID: "q1", value: .string("yes"))

        struct Boom: Error, LocalizedError { var errorDescription: String? { "no route" } }
        recorder.answerError = Boom()
        await #expect(throws: PickyRemoteHubError.self) {
            try await make(recorder).answerMainQuestionFromRemote(requestID: "q1", value: .string("yes"))
        }
    }

    /// `/new` from Telegram is the app's New conversation; a refusal reaches the messenger with the app's reason.
    @Test func aNewConversationFromAMessengerRunsTheAppControlAndReportsARefusal() async throws {
        let recorder = Recorder()
        try await make(recorder).startNewMainConversationFromRemote()
        #expect(recorder.steps == ["new"])

        recorder.newConversation = (false, "The daemon is not connected.")
        do {
            try await make(recorder).startNewMainConversationFromRemote()
            Issue.record("expected a failure")
        } catch let error as PickyRemoteHubError {
            #expect(error.code == PickyRemoteHubErrorCode.failed)
            #expect(error.message == "The daemon is not connected.")
        }
    }

    @Test func actionsFailCleanlyWhenTheCompanionIsGone() async {
        let adapter = PickyRemoteMainAgentAdapter(host: { nil })
        await #expect(throws: PickyRemoteHubError.self) { try await adapter.submitMainFromRemote(text: "hi") }
        await #expect(throws: PickyRemoteHubError.self) { try await adapter.abortMainFromRemote() }
    }
}

// MARK: - Controller

@MainActor
struct PickyRemoteAccessControllerTests {
    @MainActor
    private final class Harness {
        var supportRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let gateway = FakeGateway()
        let transport = FakeHubTransport()
        let overlay = FakeOverlaySource()
        let hostEndpoint = FakeHostEndpointSource()
        let mainAgent = FakeRemoteMainAgent()
        let quickTunnel = FakeQuickTunnel()
        var readiness: PickyRemoteDictationReadiness = .ready
        var rememberedQuickTunnelURL: String?
        var openedURLs: [URL] = []
        /// The app that handles `tg://` links; nil: no Telegram app on this Mac.
        var telegramApp: URL? = URL(fileURLWithPath: "/Applications/Telegram.app")
        let secrets = PickyInMemorySecretStore()
        var clipboard: String?
        var remotePageShown = 0
        let attention = FakePairingAttention()
        weak var controller: PickyRemoteAccessController?
    }

    private func make(
        _ harness: Harness,
        settings: PickyRemoteAccessSettings = PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareURL: "https://picky.example.com"),
        mainAgentDisplayName: String = PickyMainAgentNamePolicy.defaultName,
        tailscale: PickyTailscaleService = PickyTailscaleService(executableURL: nil),
        reachabilityCheck: PickyEntranceReachabilityCheck? = nil,
        timeouts: PickyRemoteMessengerControlTimeouts = PickyRemoteMessengerControlTimeouts(
            confirmation: .seconds(5), channel: .seconds(5), ownerLink: .seconds(5), settings: .seconds(5), poll: .milliseconds(10)
        )
    ) -> PickyRemoteAccessController {
        let controller = makeController(
            harness, settings: settings, mainAgentDisplayName: mainAgentDisplayName, tailscale: tailscale,
            reachabilityCheck: reachabilityCheck, timeouts: timeouts
        )
        harness.controller = controller
        return controller
    }

    private func makeController(
        _ harness: Harness,
        settings: PickyRemoteAccessSettings,
        mainAgentDisplayName: String,
        tailscale: PickyTailscaleService,
        reachabilityCheck: PickyEntranceReachabilityCheck?,
        timeouts: PickyRemoteMessengerControlTimeouts
    ) -> PickyRemoteAccessController {
        PickyRemoteAccessController(
            settings: settings,
            gateway: harness.gateway,
            transport: harness.transport,
            overlaySource: harness.overlay,
            hostEndpointSource: harness.hostEndpoint,
            requestHandler: PickyRemoteHubRequestHandler(
                mainAgent: harness.mainAgent,
                dictation: nil
            ),
            dictationReadiness: { harness.readiness },
            mainAgentDisplayName: mainAgentDisplayName,
            tailscale: tailscale,
            quickTunnel: harness.quickTunnel,
            quickTunnelAddressMemory: PickyQuickTunnelAddressMemory(
                load: { harness.rememberedQuickTunnelURL },
                save: { harness.rememberedQuickTunnelURL = $0 }
            ),
            reachabilityCheck: reachabilityCheck,
            appSupportRoot: harness.supportRoot,
            appVersion: "1.2.3",
            macName: "Test Mac",
            tokenFactory: { "test-token" },
            openURL: { harness.openedURLs.append($0) },
            applicationForURL: { $0.scheme == "tg" ? harness.telegramApp : nil },
            secretStore: harness.secrets,
            // What the app wires: the Hub's settings model saves, and the save comes back through `apply`.
            setTelegramEnabled: { [weak harness] enabled in
                guard let controller = harness?.controller else { return }
                var updated = controller.settings
                updated.telegram.enabled = enabled
                controller.apply(settings: updated)
            },
            showRemoteAccessPage: { harness.remotePageShown += 1 },
            readClipboard: { harness.clipboard },
            messengerControlTimeouts: timeouts,
            pairingAttention: harness.attention
        )
    }

    /// The reported bug: Tailscale installed while Picky was running stayed
    /// "not found" until a restart. Each step must lead to the next action:
    /// download, then open the app to sign in, then an address phones can use.
    @Test func tailscaleInstalledAfterLaunchIsFoundAndNeedsSignInBeforeItGivesAnAddress() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyTailscale-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let stateFile = root.appendingPathComponent("state")
        let script = root.appendingPathComponent("tailscale")
        try """
        #!/bin/sh
        if [ "$1" = "status" ]; then
          printf '{"BackendState":"%s","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}' "$(cat '\(stateFile.path)')"
        else
          echo '{}'
        fi
        """.write(to: script, atomically: true, encoding: .utf8)
        chmod(script.path, 0o755)
        let app = URL(fileURLWithPath: "/Applications/Tailscale.app")

        var installed: URL?
        let harness = Harness()
        let controller = make(
            harness,
            settings: PickyRemoteAccessSettings(enabled: true, entrance: .tailscale),
            tailscale: PickyTailscaleService(locateExecutable: { installed }, locateApp: { installed == nil ? nil : app })
        )
        #expect(controller.tailscaleSetup == .notInstalled)
        controller.openTailscaleDownload()
        #expect(harness.openedURLs == [PickyTailscaleCLI.downloadURL])

        installed = script
        try "NeedsLogin".write(to: stateFile, atomically: true, encoding: .utf8)
        await controller.refreshTailscaleStatus()
        #expect(controller.tailscaleSetup == .notConnected)
        #expect(controller.publicURL == nil)
        #expect(controller.canOpenTailscaleApp)
        controller.openTailscaleApp()
        #expect(harness.openedURLs.last == app)

        try "Running".write(to: stateFile, atomically: true, encoding: .utf8)
        await controller.refreshTailscaleStatus()
        #expect(controller.tailscaleSetup == .connected)
        #expect(controller.publicURL == "https://mac.tailnet-1234.ts.net")
    }

    /// Reported on 0.19.15: Serve worked, yet the page said Tailscale was off.
    /// The app executable answers as the CLI only in a shell-like environment;
    /// from a Finder-launched Picky it printed "The Tailscale GUI failed to
    /// start" and exited 0, which read as signed out. The fake mimics that
    /// (it ignores `TERM` etc. so the test host's environment cannot hide it).
    @Test func tailscaleAppExecutableIsReadAsTheCLIAndUnreadableStatusIsShownAsAnError() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyTailscale-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let script = root.appendingPathComponent("Tailscale")
        try """
        #!/bin/sh
        if [ "$TAILSCALE_BE_CLI" != "1" ] || [ -e '\(root.path)/gui-mode' ]; then
          echo 'The Tailscale GUI failed to start: The operation couldn’t be completed. (Tailscale.CLIError error 3.)'
          exit 0
        fi
        if [ "$1" = "status" ]; then
          echo '{"BackendState":"Running","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}'
        else
          echo '{"Web":{"mac.tailnet-1234.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:17640"}}}}}'
        fi
        """.write(to: script, atomically: true, encoding: .utf8)
        chmod(script.path, 0o755)

        let controller = make(
            Harness(),
            settings: PickyRemoteAccessSettings(enabled: true, entrance: .tailscale),
            tailscale: PickyTailscaleService(executableURL: script)
        )
        await controller.refreshTailscaleStatus()
        #expect(controller.tailscaleSetup == .connected)
        #expect(controller.tailscaleStatus?.isServing == true)
        #expect(controller.tailscaleError == nil)

        try Data().write(to: root.appendingPathComponent("gui-mode"))
        await controller.refreshTailscaleStatus()
        #expect(controller.tailscaleSetup == .notConnected)
        #expect(controller.tailscaleError?.contains("The Tailscale GUI failed to start") == true)
    }

    /// "Open in browser" opens exactly the link the gateway issued for it, and
    /// nothing else: not a link nobody asked for, not a non-loopback address.
    @Test func openInBrowserOpensOnlyTheRequestedLoopbackLink() {
        let harness = Harness()
        let controller = make(harness)
        let link = "http://127.0.0.1:17640/api/local-open?token=abc"

        // Not running yet: there is no gateway to ask.
        controller.openInBrowser()
        #expect(!harness.transport.sentTypes.contains("hub.localOpen.start"))

        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        // A link the Mac did not ask for is ignored.
        harness.transport.onMessage?(.localOpen(url: link))
        #expect(harness.openedURLs.isEmpty)

        controller.openInBrowser()
        controller.openInBrowser()
        #expect(harness.transport.sentTypes.filter { $0 == "hub.localOpen.start" }.count == 1)
        #expect(controller.isOpeningBrowser)
        harness.transport.onMessage?(.localOpen(url: link))
        #expect(harness.openedURLs.map(\.absoluteString) == [link])
        #expect(!controller.isOpeningBrowser)

        controller.openInBrowser()
        harness.transport.onMessage?(.localOpen(url: "https://evil.example/api/local-open?token=abc"))
        #expect(harness.openedURLs.count == 1)
    }

    @Test func enabledSettingsStartTheGatewayAndTheSocketFollowsItsReadyLine() {
        let harness = Harness()
        let controller = make(harness)

        #expect(harness.gateway.startCalls.map(\.port) == [17640])
        #expect(harness.transport.connectedURLs.isEmpty)

        harness.gateway.transition(to: .running(port: 17640))
        #expect(harness.transport.connectedURLs.map(\.absoluteString) == ["ws://127.0.0.1:17640/hub"])
        #expect(controller.isRunning)
    }

    @Test func remoteAccessStaysOffUntilTheUserTurnsItOn() {
        let harness = Harness()
        let controller = make(harness, settings: .defaults)
        #expect(harness.gateway.startCalls.isEmpty)

        controller.apply(settings: PickyRemoteAccessSettings(enabled: true))
        #expect(harness.gateway.startCalls.count == 1)

        controller.apply(settings: PickyRemoteAccessSettings(enabled: false))
        #expect(harness.gateway.stopCount == 1)
        #expect(harness.transport.disconnectCount == 1)
    }

    /// docs/remote-messenger-plan.md decision 4: a messenger alone runs the gateway
    /// with the web closed, and the web switch is part of the process, so flipping it restarts.
    @Test func theGatewayRunsForEitherChannelAndRestartsWhenTheWebSwitchChanges() {
        let harness = Harness()
        let controller = make(harness, settings: .defaults)
        #expect(harness.gateway.startCalls.isEmpty)

        var messengerOnly = PickyRemoteAccessSettings.defaults
        messengerOnly.telegram.enabled = true
        controller.apply(settings: messengerOnly)
        #expect(harness.gateway.webEnabledCalls == [false])

        var both = messengerOnly
        both.enabled = true
        controller.apply(settings: both)
        #expect(harness.gateway.webEnabledCalls == [false, true])
        #expect(harness.gateway.stopCount == 1)

        // A notification switch is pushed over the socket, not by a restart.
        var quieter = both
        quieter.telegram.notifyPickles = false
        controller.apply(settings: quieter)
        #expect(harness.gateway.webEnabledCalls.count == 2)

        var webOnly = quieter
        webOnly.telegram.enabled = false
        controller.apply(settings: webOnly)
        #expect(harness.gateway.webEnabledCalls.count == 2)

        controller.apply(settings: .defaults)
        #expect(harness.gateway.stopCount == 2)
    }

    /// The token goes from the Keychain to the gateway over the hub socket only,
    /// and only while the channel is on.
    @Test func theTelegramTokenReachesTheGatewayOnlyWhileTheChannelIsOn() throws {
        let harness = Harness()
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        #expect(lastMessengerConfig(harness)?.credential == nil)
        #expect(!controller.hasTelegramToken)

        #expect(!controller.saveTelegramToken("not a token"))
        #expect(harness.secrets.secret(for: .telegramBotToken) == nil)
        #expect(controller.saveTelegramToken("  123456789:AAH-example_token_not_real_000000 "))
        #expect(harness.secrets.secret(for: .telegramBotToken) == "123456789:AAH-example_token_not_real_000000")
        #expect(lastMessengerConfig(harness)?.credential == "123456789:AAH-example_token_not_real_000000")

        settings.telegram.enabled = false
        settings.enabled = true
        controller.apply(settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        #expect(lastMessengerConfig(harness)?.enabled == false)
        #expect(lastMessengerConfig(harness)?.credential == nil)

        controller.removeTelegramToken()
        #expect(!controller.hasTelegramToken)
    }

    @Test func messengerStatusAndApprovalAnswersReachTheHub() {
        let harness = Harness()
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        let status = PickyRemoteMessengerStatus(channel: .telegram, state: .awaitingOwner, account: nil, owner: nil, candidates: [], failure: nil)
        harness.transport.onMessage?(.messengerStatus(status))
        #expect(controller.telegramStatus == status)

        controller.approveTelegram(code: " K7QM-2XRT ")
        #expect(controller.isApprovingTelegram)
        guard case .messengerApprove(.telegram, "K7QM-2XRT") = harness.transport.sent.last else {
            Issue.record("expected an approve message")
            return
        }
        harness.transport.onMessage?(.messengerApproval(channel: .telegram, result: .wrongCode))
        #expect(controller.telegramApproval == .wrongCode)
        #expect(!controller.isApprovingTelegram)

        controller.resetTelegramOwner()
        #expect(harness.transport.sent.last == .messengerResetOwner(channel: .telegram))
        controller.apply(settings: .defaults)
        #expect(controller.telegramStatus == nil)
    }

    // MARK: picky telegram-*

    private static let token = "123456789:AAH-example_token_not_real_000000"
    private static let bot = PickyRemoteMessengerPerson(name: "Picky Bot", username: "my_picky_bot")
    /// For a connect that is confirmed while no gateway answers: it gives up waiting for the bot at once.
    private static let quickChannel = PickyRemoteMessengerControlTimeouts(
        confirmation: .seconds(5), channel: .milliseconds(50), ownerLink: .milliseconds(50), settings: .milliseconds(50), poll: .milliseconds(10)
    )

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(5)
        while !condition() {
            guard Date() < deadline else {
                Issue.record("timed out waiting")
                return
            }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    /// decision 14: the token comes off the clipboard, reaches the Keychain and Telegram turns on only after the
    /// user confirms in the Hub, and the Hub shows the owner link the gateway made. The CLI's answer says only
    /// until when the link is good: the link itself never reaches the model.
    @Test func connectFromTheClipboardWaitsForTheHubThenShowsTheOwnerLinkOnlyInTheApp() async throws {
        let harness = Harness()
        harness.clipboard = "  \(Self.token)\n"
        let controller = make(harness, settings: .defaults)
        let run = Task { await controller.runMessengerControl(.connect(token: nil, fromClipboard: true)) }

        try await waitUntil { controller.telegramEnableRequest != nil }
        #expect(controller.telegramEnableRequest?.kind == .turnOn)
        #expect(harness.secrets.secret(for: .telegramBotToken) == nil)
        #expect(harness.remotePageShown == 1)
        #expect(!controller.settings.telegram.enabled)
        #expect(harness.gateway.startCalls.isEmpty)

        controller.answerTelegramEnableRequest(confirmed: true)
        #expect(harness.secrets.secret(for: .telegramBotToken) == Self.token)
        #expect(controller.settings.telegram.enabled)
        #expect(harness.gateway.webEnabledCalls == [false])
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        #expect(lastMessengerConfig(harness)?.credential == Self.token)
        harness.transport.onMessage?(.messengerStatus(PickyRemoteMessengerStatus(
            channel: .telegram, state: .awaitingOwner, account: Self.bot, owner: nil, candidates: [], failure: nil
        )))

        try await waitUntil { harness.transport.sent.contains(.messengerOwnerLink(channel: .telegram)) }
        let link = PickyRemoteMessengerOwnerLink(url: "https://t.me/my_picky_bot?start=pk_abc", expiresAt: Date().addingTimeInterval(600))
        harness.transport.onMessage?(.messengerOwnerLink(channel: .telegram, answer: .link(link)))

        let snapshot = try (await run.value).get()
        #expect(snapshot.enabled && snapshot.tokenSaved)
        #expect(snapshot.state == .awaitingOwner)
        #expect(snapshot.account == PickyAppControlMessengerSnapshot.Person(name: "Picky Bot", username: "my_picky_bot"))
        #expect(snapshot.ownerLink == PickyAppControlMessengerSnapshot.OwnerLink(expiresAt: link.expiresAt, openedOnMac: false))
        let encoded = try String(decoding: JSONEncoder.pickyAgentProtocolEncoder().encode(snapshot), as: UTF8.self)
        #expect(!encoded.contains("pk_abc") && !encoded.contains("t.me"))
        // The Hub shows the link as a QR code, on the page the CLI brought forward; nothing opened it here.
        #expect(controller.telegramOwnerLink == link)
        #expect(harness.remotePageShown == 2)
        #expect(harness.openedURLs.isEmpty)

        // The owner pressing Start ends the link.
        harness.transport.onMessage?(.messengerStatus(PickyRemoteMessengerStatus(
            channel: .telegram, state: .connected, account: Self.bot,
            owner: PickyRemoteMessengerOwner(name: "종학", username: "jong", approvedAt: Date()), candidates: [], failure: nil
        )))
        #expect(controller.telegramOwnerLink == nil)
        #expect(controller.telegramControlSnapshot().state == .connected)
    }

    @Test func connectEndsWithoutTurningTelegramOnWhenTheUserDeclinesOrNobodyAnswers() async throws {
        let harness = Harness()
        let controller = make(harness, settings: .defaults)
        let declined = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        controller.answerTelegramEnableRequest(confirmed: false)
        #expect(await declined.value.failureCode == "MESSENGER_NOT_CONFIRMED")
        // The token waited for the answer, so a decline leaves the Keychain as it was.
        #expect(harness.secrets.secret(for: .telegramBotToken) == nil)
        #expect(!controller.settings.telegram.enabled)
        #expect(controller.telegramEnableRequest == nil)
        #expect(harness.gateway.startCalls.isEmpty)

        let quick = Harness()
        let unanswered = make(quick, settings: .defaults, timeouts: PickyRemoteMessengerControlTimeouts(
            confirmation: .milliseconds(50), channel: .seconds(1), ownerLink: .seconds(1), settings: .seconds(1), poll: .milliseconds(10)
        ))
        let result = await unanswered.runMessengerControl(.connect(token: Self.token, fromClipboard: false))
        #expect(result.failureCode == "MESSENGER_CONFIRM_TIMEOUT")
        #expect(quick.secrets.secret(for: .telegramBotToken) == nil)
        #expect(unanswered.telegramEnableRequest == nil)
        #expect(!unanswered.settings.telegram.enabled)
    }

    /// A connect run again after the first was interrupted (the CLI killed, the turn stopped) takes the waiting
    /// confirmation over: the older one ends at once, and the user's answer goes to the newer one with its own token.
    @Test func aNewerConnectTakesTheWaitingConfirmationOverWithItsOwnToken() async throws {
        let harness = Harness()
        let otherToken = "555555555:AAH-other_token_not_real_0000000000"
        let controller = make(harness, settings: .defaults, timeouts: Self.quickChannel)
        let older = Task { await controller.runMessengerControl(.connect(token: otherToken, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        let first = controller.telegramEnableRequest

        let newer = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        let superseded = await older.value
        #expect(superseded.failureCode == "MESSENGER_SUPERSEDED")
        #expect(controller.telegramEnableRequest != nil && controller.telegramEnableRequest != first)

        controller.answerTelegramEnableRequest(confirmed: true)
        #expect(harness.secrets.secret(for: .telegramBotToken) == Self.token)
        #expect(controller.settings.telegram.enabled)
        _ = await newer.value
    }

    /// The channel off with a token saved: a different token replaces the bot just as it would while the channel is on,
    /// so the user reads the replace warning, and confirming also turns Telegram on.
    @Test func aDifferentTokenWhileTheChannelIsOffAsksToReplaceTheBotAndTurnsItOn() async throws {
        let harness = Harness()
        let oldToken = "987654321:AAH-old_token_not_real_00000000000"
        harness.secrets.setSecret(oldToken, for: .telegramBotToken)
        let controller = make(harness, settings: .defaults, timeouts: Self.quickChannel)

        let declined = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        #expect(controller.telegramEnableRequest?.kind == .replaceBotAndTurnOn)
        controller.answerTelegramEnableRequest(confirmed: false)
        #expect(await declined.value.failureCode == "MESSENGER_NOT_CONFIRMED")
        #expect(harness.secrets.secret(for: .telegramBotToken) == oldToken)
        #expect(!controller.settings.telegram.enabled)

        let confirmed = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        controller.answerTelegramEnableRequest(confirmed: true)
        #expect(harness.secrets.secret(for: .telegramBotToken) == Self.token)
        #expect(controller.settings.telegram.enabled)
        #expect(controller.telegramEnableRequest == nil)
        _ = await confirmed.value

        // The saved token itself, or none at all, only turns it on.
        let sameHarness = Harness()
        sameHarness.secrets.setSecret(oldToken, for: .telegramBotToken)
        let same = make(sameHarness, settings: .defaults)
        let turnOn = Task { await same.runMessengerControl(.connect(token: oldToken, fromClipboard: false)) }
        try await waitUntil { same.telegramEnableRequest != nil }
        #expect(same.telegramEnableRequest?.kind == .turnOn)
        same.answerTelegramEnableRequest(confirmed: false)
        _ = await turnOn.value
    }

    /// Any settings save while Telegram is on used to end a waiting replace as confirmed, dropping the new token and
    /// telling the CLI it worked with the old bot. Only a request that asked to turn Telegram on ends when it turns on.
    @Test func anUnrelatedSettingsSaveLeavesAWaitingReplaceWaiting() async throws {
        let harness = Harness()
        let oldToken = "987654321:AAH-old_token_not_real_00000000000"
        harness.secrets.setSecret(oldToken, for: .telegramBotToken)
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings, timeouts: Self.quickChannel)
        let replace = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }

        var unrelated = controller.settings
        unrelated.telegram.notifyPickles.toggle()
        controller.apply(settings: unrelated)
        #expect(controller.telegramEnableRequest?.kind == .replaceBot)
        #expect(harness.secrets.secret(for: .telegramBotToken) == oldToken)

        controller.answerTelegramEnableRequest(confirmed: true)
        #expect(harness.secrets.secret(for: .telegramBotToken) == Self.token)
        _ = await replace.value
    }

    /// The user turning the row's switch on answers a waiting `telegram-connect` that only asked to turn it on,
    /// and the token that request brought (there was none saved) is saved with it.
    @Test func turningTheSwitchOnWhileConnectWaitsSavesTheTokenItBrought() async throws {
        let harness = Harness()
        let controller = make(harness, settings: .defaults, timeouts: Self.quickChannel)
        let connect = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        #expect(controller.telegramEnableRequest?.kind == .turnOn)

        var on = controller.settings
        on.telegram.enabled = true
        controller.apply(settings: on)
        #expect(controller.telegramEnableRequest == nil)
        #expect(harness.secrets.secret(for: .telegramBotToken) == Self.token)
        #expect(controller.hasTelegramToken)
        _ = await connect.value
    }

    /// The gateway voids a link when it makes the next one, and an answer after the timeout is dropped,
    /// so asking again must not leave the old QR code on screen.
    @Test func askingForANewOwnerLinkTakesTheOldOneOffTheScreen() {
        let harness = Harness()
        harness.secrets.setSecret(Self.token, for: .telegramBotToken)
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.onMessage?(.messengerStatus(PickyRemoteMessengerStatus(
            channel: .telegram, state: .awaitingOwner, account: Self.bot, owner: nil, candidates: [], failure: nil
        )))
        controller.requestTelegramOwnerLink()
        let link = PickyRemoteMessengerOwnerLink(url: "https://t.me/my_picky_bot?start=pk_old", expiresAt: Date().addingTimeInterval(600))
        harness.transport.onMessage?(.messengerOwnerLink(channel: .telegram, answer: .link(link)))
        #expect(controller.telegramOwnerLink == link)

        controller.requestTelegramOwnerLink()
        #expect(controller.telegramOwnerLink == nil)
        #expect(controller.isRequestingTelegramOwnerLink)
    }

    /// The CLI's confirmation never closes a dialog the user has open in the Hub: it waits, the Telegram row says so,
    /// and it opens once that dialog closes. The modal host is real (nothing is drawn).
    @Test func theConnectConfirmationWaitsForAnOpenDialogToClose() async throws {
        let harness = Harness()
        let controller = make(harness, settings: .defaults)
        let host = PickyHubModalHost()
        let presenter = PickyHubTelegramConfirmationPresenter(modalHost: host, controller: controller)
        let other = host.present(accessibilityLabel: "other dialog") { EmptyView() }

        let connect = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { presenter.isWaitingForAnotherDialog }
        #expect(host.presentationID == other)
        #expect(controller.telegramEnableRequest != nil)

        host.dismiss()
        let title = L10n.t("settings.remote.telegram.confirm.title")
        try await waitUntil { host.presentation?.accessibilityLabel == title }
        #expect(!presenter.isWaitingForAnotherDialog)

        // Answered (here as Cancel does), the confirmation closes and the CLI hears the answer.
        controller.answerTelegramEnableRequest(confirmed: false)
        #expect(await connect.value.failureCode == "MESSENGER_NOT_CONFIRMED")
        try await waitUntil { !host.isPresenting }
        #expect(!host.isPresenting)
    }

    /// Esc or a click outside the confirmation declines it, as Cancel does, and the dialog does not come back.
    @Test func escapeOnTheConnectConfirmationDeclinesIt() async throws {
        let harness = Harness()
        // A dialog that kept coming back would end only at this bound, as a timeout instead of a decline.
        let controller = make(harness, settings: .defaults, timeouts: PickyRemoteMessengerControlTimeouts(
            confirmation: .seconds(2), channel: .seconds(1), ownerLink: .seconds(1), settings: .seconds(1), poll: .milliseconds(10)
        ))
        let host = PickyHubModalHost()
        let presenter = PickyHubTelegramConfirmationPresenter(modalHost: host, controller: controller)
        let connect = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        let title = L10n.t("settings.remote.telegram.confirm.title")
        try await waitUntil { host.presentation?.accessibilityLabel == title }

        host.requestDismiss()
        #expect(await connect.value.failureCode == "MESSENGER_NOT_CONFIRMED")
        try await waitUntil { !host.isPresenting }
        try await Task.sleep(for: .milliseconds(100))
        #expect(!host.isPresenting)
        #expect(controller.telegramEnableRequest == nil)
        #expect(harness.secrets.secret(for: .telegramBotToken) == nil)
        _ = presenter
    }

    /// While Telegram is on, a token other than the saved one replaces the bot, so it waits for the Hub too:
    /// declining or no answer leaves the old token, the owner, and the gateway's bot as they were.
    @Test func aNewTokenOnAChannelThatIsOnWaitsForTheHubAndADeclineKeepsTheOldBot() async throws {
        let harness = Harness()
        let oldToken = "987654321:AAH-old_token_not_real_00000000000"
        harness.secrets.setSecret(oldToken, for: .telegramBotToken)
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        let owner = PickyRemoteMessengerOwner(name: "종학", username: "jong", approvedAt: Date())
        let connected = PickyRemoteMessengerStatus(
            channel: .telegram, state: .connected, account: Self.bot, owner: owner, candidates: [], failure: nil
        )
        harness.transport.onMessage?(.messengerStatus(connected))
        let configsBefore = harness.transport.sent.count

        let declined = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        #expect(controller.telegramEnableRequest?.kind == .replaceBot)
        #expect(harness.remotePageShown == 1)
        controller.answerTelegramEnableRequest(confirmed: false)
        #expect(await declined.value.failureCode == "MESSENGER_NOT_CONFIRMED")
        #expect(harness.secrets.secret(for: .telegramBotToken) == oldToken)
        #expect(controller.telegramStatus?.owner == owner)
        #expect(controller.settings.telegram.enabled)
        #expect(harness.transport.sent.count == configsBefore)

        let quick = Harness()
        quick.secrets.setSecret(oldToken, for: .telegramBotToken)
        let unanswered = make(quick, settings: settings, timeouts: PickyRemoteMessengerControlTimeouts(
            confirmation: .milliseconds(50), channel: .seconds(1), ownerLink: .seconds(1), settings: .seconds(1), poll: .milliseconds(10)
        ))
        #expect(await unanswered.runMessengerControl(.connect(token: Self.token, fromClipboard: false)).failureCode == "MESSENGER_CONFIRM_TIMEOUT")
        #expect(quick.secrets.secret(for: .telegramBotToken) == oldToken)

        // Confirmed: the new token is saved and handed to the gateway, which reports the new bot from here on.
        let replaced = Task { await controller.runMessengerControl(.connect(token: Self.token, fromClipboard: false)) }
        try await waitUntil { controller.telegramEnableRequest != nil }
        controller.answerTelegramEnableRequest(confirmed: true)
        #expect(harness.secrets.secret(for: .telegramBotToken) == Self.token)
        #expect(lastMessengerConfig(harness)?.credential == Self.token)
        harness.transport.onMessage?(.messengerStatus(connected))
        #expect(try (await replaced.value).get().state == .connected)
    }

    /// The saved token again, or no token at all, on a channel that is on changes nothing, so nobody is asked.
    @Test func connectWithTheSavedTokenOnAChannelThatIsOnNeedsNoConfirmation() async throws {
        let harness = Harness()
        harness.secrets.setSecret(Self.token, for: .telegramBotToken)
        harness.clipboard = Self.token
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.onMessage?(.messengerStatus(PickyRemoteMessengerStatus(
            channel: .telegram, state: .connected, account: Self.bot,
            owner: PickyRemoteMessengerOwner(name: "종학", username: "jong", approvedAt: Date()), candidates: [], failure: nil
        )))
        for operation in [PickyAppControlMessengerOperation.connect(token: nil, fromClipboard: true), .connect(token: nil, fromClipboard: false)] {
            #expect(try (await controller.runMessengerControl(operation)).get().state == .connected)
        }
        #expect(harness.remotePageShown == 0)
        #expect(controller.telegramEnableRequest == nil)
    }

    /// A clipboard without a bot token changes nothing: no Keychain write, no dialog.
    @Test func connectRefusesAClipboardOrTokenThatIsNotABotTokenAndNeedsOneSomewhere() async {
        let harness = Harness()
        harness.clipboard = "hello"
        let controller = make(harness, settings: .defaults)
        let clipboard = await controller.runMessengerControl(.connect(token: nil, fromClipboard: true))
        #expect(clipboard.failureCode == "MESSENGER_TOKEN_INVALID")
        #expect(clipboard.failureMessage?.contains("clipboard") == true)
        let given = await controller.runMessengerControl(.connect(token: "nope", fromClipboard: false))
        #expect(given.failureCode == "MESSENGER_TOKEN_INVALID")
        #expect(given.failureMessage?.contains("nope") == false)
        let none = await controller.runMessengerControl(.connect(token: nil, fromClipboard: false))
        #expect(none.failureCode == "MESSENGER_TOKEN_REQUIRED")
        #expect(harness.secrets.secret(for: .telegramBotToken) == nil)
        #expect(controller.telegramEnableRequest == nil)
        #expect(harness.remotePageShown == 0)
    }

    @Test func openHereOpensNothingWithoutATelegramAppAndSaysSo() async throws {
        let harness = Harness()
        harness.telegramApp = nil
        harness.secrets.setSecret(Self.token, for: .telegramBotToken)
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.onMessage?(.messengerStatus(PickyRemoteMessengerStatus(
            channel: .telegram, state: .awaitingOwner, account: Self.bot, owner: nil, candidates: [], failure: nil
        )))
        let linked = Task { await controller.runMessengerControl(.ownerLink(openLinkOnMac: true)) }
        try await waitUntil { controller.isRequestingTelegramOwnerLink }
        let link = PickyRemoteMessengerOwnerLink(url: "https://t.me/my_picky_bot?start=pk_ghi", expiresAt: Date().addingTimeInterval(600))
        harness.transport.onMessage?(.messengerOwnerLink(channel: .telegram, answer: .link(link)))
        #expect(try (await linked.value).get().ownerLink == PickyAppControlMessengerSnapshot.OwnerLink(expiresAt: link.expiresAt, openedOnMac: false))
        // No browser fallback: the link stays in the Hub's QR code only.
        #expect(harness.openedURLs.isEmpty)
        #expect(controller.telegramOwnerLink == link)
        // The Hub button the user presses may still hand the https link to the browser.
        #expect(controller.openTelegramOwnerLinkOnThisMac())
        #expect(harness.openedURLs.map(\.absoluteString) == [link.url])
    }

    @Test func ownerLinkStatusAndOffAnswerWithTheChannelsSnapshot() async throws {
        let harness = Harness()
        harness.secrets.setSecret(Self.token, for: .telegramBotToken)
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        // No gateway yet: the settings and the Keychain imply the state.
        #expect(try (await controller.runMessengerControl(.status)).get().state == .connecting)

        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.onMessage?(.messengerStatus(PickyRemoteMessengerStatus(
            channel: .telegram, state: .awaitingOwner, account: Self.bot, owner: nil, candidates: [], failure: nil
        )))
        // `--open-here`: the link also opens in Telegram on this Mac, and the answer says so.
        let linked = Task { await controller.runMessengerControl(.ownerLink(openLinkOnMac: true)) }
        try await waitUntil { controller.isRequestingTelegramOwnerLink }
        let link = PickyRemoteMessengerOwnerLink(url: "https://t.me/my_picky_bot?start=pk_def", expiresAt: Date().addingTimeInterval(600))
        harness.transport.onMessage?(.messengerOwnerLink(channel: .telegram, answer: .link(link)))
        #expect(try (await linked.value).get().ownerLink == PickyAppControlMessengerSnapshot.OwnerLink(expiresAt: link.expiresAt, openedOnMac: true))
        // In the Telegram app, never as the https link a browser tab would show.
        #expect(harness.openedURLs.map(\.absoluteString) == ["tg://resolve?domain=my_picky_bot&start=pk_def"])
        #expect(harness.remotePageShown == 1)
        // Status alone never hands the link out.
        #expect(try (await controller.runMessengerControl(.status)).get().ownerLink == nil)

        let refused = Task { await controller.runMessengerControl(.ownerLink()) }
        try await waitUntil { controller.isRequestingTelegramOwnerLink }
        harness.transport.onMessage?(.messengerOwnerLink(channel: .telegram, answer: .unavailable(.hasOwner)))
        #expect(try (await refused.value).get().ownerLink == nil)
        #expect(controller.telegramOwnerLinkUnavailable == .hasOwner)

        let off = try (await controller.runMessengerControl(.off)).get()
        #expect(off.state == .off && !off.enabled && off.tokenSaved)
        #expect(!controller.settings.telegram.enabled)
    }

    /// People paste the bot's whole message; the gateway drops anything over 40 characters
    /// without answering, so the Hub picks the code out or answers by itself.
    @Test func aPastedBotMessageSendsTheCodeInsideItAndTextWithoutACodeIsAnsweredOnTheMac() {
        let harness = Harness()
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        let pasted = "Picky 연결 코드: k7qm-2xrt\n\nMac의 Picky Hub > 원격 접속 > 메신저에서 이 코드를 입력하면 이 계정이 연결돼요. 10분 동안 쓸 수 있어요."
        #expect(controller.approveTelegram(code: pasted))
        #expect(harness.transport.sent.last == .messengerApprove(channel: .telegram, code: "K7QM-2XRT"))
        // A second press while the first waits sends nothing.
        let sentCount = harness.transport.sent.count
        #expect(!controller.approveTelegram(code: "ABCD-EFGH"))
        #expect(harness.transport.sent.count == sentCount)
        harness.transport.onMessage?(.messengerApproval(channel: .telegram, result: .approved))

        #expect(!controller.approveTelegram(code: String(repeating: "long text without a code ", count: 3)))
        #expect(controller.telegramApproval == .wrongCode)
        #expect(!controller.isApprovingTelegram)
        #expect(harness.transport.sent.count == sentCount)
    }

    @Test func anApprovalTheGatewayNeverAnswersEndsAsUnavailable() async throws {
        let harness = Harness()
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = PickyRemoteAccessController(
            settings: settings,
            gateway: harness.gateway,
            transport: harness.transport,
            overlaySource: nil,
            hostEndpointSource: nil,
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: harness.mainAgent, dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            quickTunnel: harness.quickTunnel,
            quickTunnelAddressMemory: PickyQuickTunnelAddressMemory(load: { nil }, save: { _ in }),
            appSupportRoot: URL(fileURLWithPath: NSTemporaryDirectory()),
            tokenFactory: { "test-token" },
            secretStore: harness.secrets,
            messengerApprovalTimeout: 0.05
        )
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        #expect(controller.approveTelegram(code: "K7QM-2XRT"))
        for _ in 0..<100 where controller.isApprovingTelegram {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        #expect(!controller.isApprovingTelegram)
        #expect(controller.telegramApproval == .unavailable)
    }

    /// The socket drops what it cannot send, so a disconnect while it is down would
    /// look done and leave the account connected.
    @Test func disconnectingTheOwnerNeedsTheGatewaySocket() {
        let harness = Harness()
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        controller.approveTelegram(code: "K7QM-2XRT")
        harness.transport.onMessage?(.messengerApproval(channel: .telegram, result: .wrongCode))

        harness.transport.simulateDisconnected()
        controller.resetTelegramOwner()
        #expect(!harness.transport.sent.contains(.messengerResetOwner(channel: .telegram)))
        #expect(controller.telegramApproval == .wrongCode)

        harness.transport.simulateConnected()
        controller.resetTelegramOwner()
        #expect(harness.transport.sent.last == .messengerResetOwner(channel: .telegram))
    }

    /// A "wrong code" from before must not greet the user after the channel, the
    /// gateway, or the bot changed.
    @Test func anOldApprovalAnswerIsClearedWhenTheChannelGatewayOrTokenChanges() {
        let harness = Harness()
        var settings = PickyRemoteAccessSettings.defaults
        settings.telegram.enabled = true
        let controller = make(harness, settings: settings)
        func failApproval() {
            harness.gateway.transition(to: .running(port: 17640))
            harness.transport.simulateConnected()
            controller.approveTelegram(code: "K7QM-2XRT")
            harness.transport.onMessage?(.messengerApproval(channel: .telegram, result: .wrongCode))
            #expect(controller.telegramApproval == .wrongCode)
        }

        failApproval()
        #expect(controller.saveTelegramToken("123456789:AAH-example_token_not_real_000000"))
        #expect(controller.telegramApproval == nil)

        failApproval()
        controller.removeTelegramToken()
        #expect(controller.telegramApproval == nil)

        // Turning Telegram off while the web keeps the same gateway running.
        var both = settings
        both.enabled = true
        controller.apply(settings: both)
        failApproval()
        var webOnly = both
        webOnly.telegram.enabled = false
        controller.apply(settings: webOnly)
        #expect(controller.telegramApproval == nil)

        controller.apply(settings: both)
        failApproval()
        controller.restartGateway()
        #expect(controller.telegramApproval == nil)
    }

    private func lastMessengerConfig(_ harness: Harness) -> PickyRemoteMessengerConfig? {
        for message in harness.transport.sent.reversed() {
            if case .messengerConfig(let config) = message { return config }
        }
        return nil
    }

    @Test func theHandshakeTellsTheGatewayEverythingItNeedsToServeAPhone() throws {
        let harness = Harness()
        harness.overlay.snapshot = PickyRemoteOverlaySnapshot(
            activeSessionIds: ["s1"],
            archivedSessionIds: [],
            groups: [],
            folders: .empty
        )
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        #expect(harness.transport.sentTypes == ["hub.hello", "hub.host", "hub.overlay", "hub.config", "hub.messenger.config"])
        let config = try #require(harness.transport.lastConfig())
        #expect(config.publicUrl == "https://picky.example.com")
        #expect(config.dictation == .availableNow)
        #expect(controller.isHubConnected)
    }

    /// The phone hides its mic button from this flag, so a permission granted
    /// (or a service switched) on the Mac has to be pushed, not polled.
    @Test func dictationChangesAreResentAsConfig() throws {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        let baseline = harness.transport.sent.count

        harness.readiness = .needsPermission
        controller.refreshDictation()
        #expect(harness.transport.sentTypes.count == baseline + 1)
        #expect(harness.transport.lastConfig()?.dictation == .unavailable(.macPermission))

        // Same readiness twice is not news.
        controller.refreshDictation()
        #expect(harness.transport.sentTypes.count == baseline + 1)
    }

    @Test func aRenameIsPushedToAConnectedGatewayWithoutRestartingIt() {
        let harness = Harness()
        let settings = PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareURL: "https://picky.example.com")
        let controller = make(harness, settings: settings)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        #expect(harness.transport.lastMainAgentName() == "Picky")
        let startCount = harness.gateway.startCalls.count

        controller.apply(settings: settings, mainAgentDisplayName: "루미")

        #expect(harness.transport.lastMainAgentName() == "루미")
        #expect(harness.gateway.startCalls.count == startCount)
        #expect(harness.gateway.stopCount == 0)
    }

    /// The name is read before the "remote is off" early return, so a rename
    /// made while remote access is off is what the first handshake carries.
    @Test func aRenameMadeWhileRemoteAccessIsOffReachesTheNextHandshake() {
        let harness = Harness()
        let controller = make(harness, settings: .defaults)

        controller.apply(settings: .defaults, mainAgentDisplayName: "루미")
        #expect(harness.gateway.startCalls.isEmpty)

        controller.apply(
            settings: PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareURL: "https://picky.example.com"),
            mainAgentDisplayName: nil
        )
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        #expect(harness.transport.lastMainAgentName() == "루미")
    }

    /// A reconnect after a brief Mac sleep re-handshakes with the saved name, not "Picky".
    @Test func aReconnectKeepsTheLatestName() {
        let harness = Harness()
        let controller = make(harness, mainAgentDisplayName: "루미")
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.simulateDisconnected()
        harness.transport.simulateConnected()

        #expect(harness.transport.lastMainAgentName() == "루미")
        #expect(controller.isHubConnected)
    }

    @Test func gatewayRequestsAreAnsweredOnTheSameSocket() async throws {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        harness.transport.onMessage?(.request(
            requestId: "req-1",
            deviceId: "dev-1",
            request: .mainAbort
        ))
        let deadline = Date().addingTimeInterval(2)
        while harness.transport.sent.last != .response(.ok(requestId: "req-1", data: nil)), Date() < deadline {
            try await Task.sleep(nanoseconds: 10_000_000)
        }

        #expect(harness.mainAgent.abortCount == 1)
        #expect(harness.transport.sent.last == .response(.ok(requestId: "req-1", data: nil)))
        #expect(controller.isHubConnected)
    }

    @Test func pairingAndDeviceUpdatesDriveWhatTheSettingsPageShows() throws {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        controller.startPairing()
        #expect(harness.transport.sentTypes.last == "hub.pairing.start")

        let expires = Date(timeIntervalSince1970: 2_000_000_000)
        harness.transport.onMessage?(.pairing(code: "K7QM-4XTR", expiresAt: expires, url: "https://picky.example.com/#pair=K7QM4XTR"))
        #expect(controller.pairing == .waiting(PickyRemotePairingSession(
            code: "K7QM-4XTR",
            expiresAt: expires,
            url: "https://picky.example.com/#pair=K7QM4XTR"
        )))

        harness.transport.onMessage?(.pairingEnded(reason: .paired, deviceName: "iPhone"))
        #expect(controller.pairing == .ended(reason: .paired, deviceName: "iPhone"))
        controller.dismissPairingResult()
        #expect(controller.pairing == .idle)

        harness.transport.onMessage?(.devices([
            PickyRemoteDevice(id: "d1", name: "iPhone", createdAt: expires, lastSeenAt: expires, online: true, pushEnabled: true),
            PickyRemoteDevice(id: "d2", name: "iPad", createdAt: expires, lastSeenAt: nil, online: false, pushEnabled: false)
        ]))
        #expect(controller.devices.count == 2)
        #expect(controller.onlineDeviceCount == 1)

        controller.revokeDevice(id: "d1")
        #expect(harness.transport.sent.last == .devicesRevoke(deviceId: "d1"))
        controller.renameDevice(id: "d2", name: "  ")
        #expect(harness.transport.sent.last == .devicesRevoke(deviceId: "d1"))
    }

    private static func approvalRequest(id: String = "pairreq_8f3a2c1d") -> PickyRemotePairingApprovalRequest {
        PickyRemotePairingApprovalRequest(
            requestId: id, deviceName: "Galaxy Z Fold", browser: "Chrome · Android", ingress: .tailscale,
            clientIp: "100.101.102.103", confirmCode: "47", expiresAt: Date(timeIntervalSince1970: 2_000_000_000)
        )
    }

    private func showCode(_ harness: Harness, _ controller: PickyRemoteAccessController) {
        controller.startPairing()
        harness.transport.onMessage?(.pairing(code: "K7QM-4XTR", expiresAt: Date(timeIntervalSince1970: 2_000_000_000), url: nil))
    }

    /// The app says it can answer a pairing request, so a new gateway asks it instead of pairing at once.
    @Test func theHandshakeNamesThePairingApproval() {
        let harness = Harness()
        _ = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        guard case .hello(_, _, _, let features) = harness.transport.sent.first else {
            Issue.record("no hello was sent first")
            return
        }
        #expect(features == [PickyRemoteHubFeature.pairingApproval, PickyRemoteHubFeature.remoteLock])
    }

    private static let lockedFromFold = PickyRemoteLockStatus(
        locked: true,
        lockedAt: Date(timeIntervalSince1970: 1_797_000_000),
        by: .device(id: "d1", name: "Galaxy Z Fold", ingress: .tailscale, ip: "100.101.4.22")
    )

    /// Locked while the app was open and had seen it unlocked: the page shows it and the Dock and a banner say so. The state
    /// found on connecting only marks the page (the Hub's remote access row), and turning it back on goes to the gateway once.
    @Test func aLockIsShownAndTurnedBackOnFromTheMac() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.onMessage?(.remoteLock(PickyRemoteLockStatus(locked: false)))
        #expect(!controller.lockState.isLocked)

        harness.transport.onMessage?(.remoteLock(Self.lockedFromFold))
        #expect(controller.lockState.status == Self.lockedFromFold)
        #expect(harness.attention.locks == [Self.lockedFromFold])
        #expect(PickyHubRemotePairingAvailability.resolve(
            isRunning: controller.isRunning, isHubConnected: controller.isHubConnected, isLocked: controller.lockState.isLocked,
            entrance: .cloudflare, publicURL: "https://picky.example.com"
        ) == .locked)

        controller.releaseRemoteLock()
        #expect(harness.transport.sent.last == .remoteLockRelease)
        harness.transport.onMessage?(.remoteLock(PickyRemoteLockStatus(locked: false)))
        #expect(!controller.lockState.isLocked)
        #expect(harness.attention.liftedCount == 1)
        controller.releaseRemoteLock()
        #expect(harness.transport.sent.filter { $0 == .remoteLockRelease }.count == 1)
    }

    /// A lock the gateway could not save, and a turn back on it could not save, are both shown on the Mac.
    @Test func anUnsavedLockOrTurnBackOnIsShown() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        var unsaved = Self.lockedFromFold
        unsaved.unsaved = true
        harness.transport.onMessage?(.remoteLock(unsaved))
        #expect(controller.lockState.status?.unsaved == true)
        harness.transport.onMessage?(.remoteLock(PickyRemoteLockStatus(locked: false, unsaved: true)))
        #expect(!controller.lockState.isLocked)
        #expect(controller.lockState.releaseUnsaved)
        harness.transport.onMessage?(.remoteLock(PickyRemoteLockStatus(locked: false)))
        #expect(!controller.lockState.releaseUnsaved)
        #expect(PickyRemoteLockPresentation.body(telegramOn: false, hasDevices: true).contains(L10n.t("settings.remote.lock.body.telegram")) == false)
        #expect(PickyRemoteLockPresentation.body(telegramOn: true, hasDevices: true).contains(L10n.t("settings.remote.lock.body.telegram")))
    }

    /// Opening the app to a lock that happened while it was closed marks the page without a banner; a dropped gateway
    /// takes the mark away until the next one says, so no "Turn back on" goes nowhere.
    @Test func aLockFoundOnConnectingOnlyMarksThePage() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.transport.onMessage?(.remoteLock(Self.lockedFromFold))
        #expect(controller.lockState.isLocked)
        #expect(harness.attention.locks.isEmpty)
        harness.transport.simulateDisconnected()
        #expect(!controller.lockState.isLocked)
        controller.releaseRemoteLock()
        #expect(!harness.transport.sent.contains(.remoteLockRelease))
    }

    /// A code or a request on the pairing sheet ends with the lock: the gateway takes no new device while it lasts.
    @Test func aLockEndsThePairingOnTheSheet() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        showCode(harness, controller)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
        harness.transport.onMessage?(.remoteLock(Self.lockedFromFold))
        #expect(controller.pairing == .ended(reason: .cancelled, deviceName: nil))
        #expect(harness.attention.settledCount > 0)
    }

    /// Who, when and from where, in one line; a file the gateway could not read says so instead of guessing.
    @Test func theLockCardSaysWhoLockedItAndFromWhere() {
        let locale = Locale(identifier: "en_US")
        let now = Date(timeIntervalSince1970: 1_797_000_600)
        let detail = PickyRemoteLockPresentation.detail(Self.lockedFromFold, locale: locale, now: now)
        #expect(detail.contains("Galaxy Z Fold"))
        #expect(detail.contains("100.101.4.22"))
        #expect(detail.contains("Tailscale"))
        let telegram = PickyRemoteLockPresentation.detail(PickyRemoteLockStatus(locked: true, lockedAt: now, by: .messenger(channel: "telegram")), locale: locale, now: now)
        #expect(telegram.contains("Telegram"))
        #expect(PickyRemoteLockPresentation.detail(PickyRemoteLockStatus(locked: true, unreadable: true), locale: locale) == L10n.t("settings.remote.lock.detailsUnknown"))
    }

    /// The request shows where the code was, tells the user if the Hub is not in front, and Connect goes to the gateway once.
    @Test func connectSendsTheDecisionAndWaitsForThePairing() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        showCode(harness, controller)

        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
        #expect(controller.pairing == .approval(Self.approvalRequest()))
        #expect(harness.attention.arrived == ["pairreq_8f3a2c1d"])

        controller.decidePairing(approve: true)
        #expect(harness.transport.sent.last == .pairingDecision(requestId: "pairreq_8f3a2c1d", approve: true))
        #expect(controller.pairing == .connecting(deviceName: "Galaxy Z Fold"))
        controller.decidePairing(approve: true)
        #expect(harness.transport.sent.filter { $0.type == "hub.pairing.decision" }.count == 1)

        harness.transport.onMessage?(.pairingEnded(reason: .paired, deviceName: "Galaxy Z Fold"))
        #expect(controller.pairing == .ended(reason: .paired, deviceName: "Galaxy Z Fold"))
        #expect(controller.pairingNotice == nil)
    }

    /// Declined, unanswered, or withdrawn: a new code takes the request's place at once, with the reason above it.
    @Test func aRequestThatEndsWithoutADeviceIsFollowedByANewCode() {
        for reason in [PickyRemotePairingEndReason.rejected, .approvalExpired, .withdrawn, .unclaimed] {
            let harness = Harness()
            let controller = make(harness)
            harness.gateway.transition(to: .running(port: 17640))
            harness.transport.simulateConnected()
            showCode(harness, controller)
            harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
            if reason == .unclaimed {
                controller.decidePairing(approve: true)
            }
            if reason == .rejected {
                controller.decidePairing(approve: false)
                #expect(harness.transport.sent.last == .pairingDecision(requestId: "pairreq_8f3a2c1d", approve: false))
            }
            let starts = harness.transport.sentTypes.filter { $0 == "hub.pairing.start" }.count

            harness.transport.onMessage?(.pairingEnded(reason: reason, deviceName: "Galaxy Z Fold"))
            #expect(controller.pairingNotice == reason)
            #expect(harness.transport.sentTypes.filter { $0 == "hub.pairing.start" }.count == starts + 1)
            harness.transport.onMessage?(.pairing(code: "R2DW-9PLK", expiresAt: Date(timeIntervalSince1970: 2_000_000_300), url: nil))
            guard case .waiting(let session) = controller.pairing else {
                Issue.record("\(reason): no new code on screen")
                continue
            }
            #expect(session.code == "R2DW-9PLK")
            #expect(controller.pairingNotice == reason)
            #expect(harness.attention.settledCount > 0)
        }
    }

    /// The request on screen, sent again because its code came back, is marked so the person looks twice.
    @Test func aContestedRequestUpdatesTheOneOnScreen() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        showCode(harness, controller)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
        var contested = Self.approvalRequest()
        contested.contested = true
        harness.transport.onMessage?(.pairingApproval(contested))
        #expect(controller.pairing == .approval(contested))
        #expect(harness.attention.arrived.count == 2)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest(id: "pairreq_other")))
        #expect(controller.pairing == .approval(contested))
    }

    /// Closing the sheet after Connect leaves the phone to collect its device; closing it while a new code is on its way
    /// gives that code up.
    @Test func closingTheSheetCancelsOnlyWhatIsStillOpen() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        showCode(harness, controller)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
        controller.decidePairing(approve: true)
        controller.closePairingSheet()
        #expect(!harness.transport.sent.contains(.pairingCancel))
        #expect(controller.pairing == .idle)
        // The gateway finishes it either way; the closed sheet does not turn that into a new code.
        harness.transport.onMessage?(.pairingEnded(reason: .paired, deviceName: "Galaxy Z Fold"))
        #expect(controller.pairing == .ended(reason: .paired, deviceName: "Galaxy Z Fold"))

        showCode(harness, controller)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest(id: "pairreq_2")))
        harness.transport.onMessage?(.pairingEnded(reason: .rejected, deviceName: "Galaxy Z Fold"))
        #expect(controller.pairing == .idle)
        controller.closePairingSheet()
        #expect(harness.transport.sent.last == .pairingCancel)
    }

    /// Closing the sheet or losing the gateway never leaves a Connect that goes nowhere; a late request is not shown.
    @Test func aRequestEndsWithTheSheetOrTheConnection() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        showCode(harness, controller)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
        controller.cancelPairing()
        #expect(harness.transport.sent.last == .pairingCancel)
        #expect(controller.pairing == .idle)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest(id: "pairreq_late")))
        #expect(controller.pairing == .idle)

        showCode(harness, controller)
        harness.transport.onMessage?(.pairingApproval(Self.approvalRequest()))
        harness.transport.simulateDisconnected()
        #expect(controller.pairing == .ended(reason: .cancelled, deviceName: nil))
    }

    @Test func aMismatchedGatewayVersionIsReportedInsteadOfFailingRequestLater() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        harness.transport.onMessage?(.hello(protocolVersion: PickyRemoteHubProtocol.version + 1, version: "9.9.9", port: 17640))
        guard case .failed = controller.gatewayState else {
            Issue.record("Expected a failed state, got \(controller.gatewayState)")
            return
        }
    }

    private static let temporary = PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .quick)

    @Test func theTemporaryAddressComesFromPickysTunnelAndReachesTheGateway() throws {
        let harness = Harness()
        let controller = make(harness, settings: Self.temporary)
        #expect(harness.quickTunnel.startPorts == [17640])

        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        // No address yet: pairing waits, and the status says so without
        // asking the user to set anything up.
        #expect(controller.publicURL == nil)
        #expect(controller.isEntranceAddressPending)
        #expect(PickyHubRemotePairingAvailability.resolve(
            isRunning: controller.isRunning,
            isHubConnected: controller.isHubConnected,
            entrance: controller.settings.entrance,
            publicURL: controller.publicURL
        ) == .needsEntrance)

        harness.quickTunnel.transition(to: .running(url: "https://argued-libraries.trycloudflare.com"))
        #expect(controller.publicURL == "https://argued-libraries.trycloudflare.com")
        #expect(controller.entranceURL == "https://argued-libraries.trycloudflare.com")
        #expect(!controller.isEntranceAddressPending)
        let config = try #require(harness.transport.lastConfig())
        #expect(config.publicUrl == "https://argued-libraries.trycloudflare.com")
    }

    @Test func theTunnelFollowsTheSettingsAndOutlivesAGatewayRestart() {
        let harness = Harness()
        let controller = make(harness, settings: Self.temporary)
        harness.quickTunnel.transition(to: .running(url: "https://a-b.trycloudflare.com"))

        // A gateway restart must not cost the phone its address.
        harness.gateway.transition(to: .failed("exited"))
        harness.gateway.transition(to: .running(port: 17640))
        controller.restartGateway()
        #expect(harness.quickTunnel.stopCount == 0)
        #expect(controller.publicURL == "https://a-b.trycloudflare.com")

        var mine = Self.temporary
        mine.cloudflareMode = .custom
        mine.cloudflareURL = "https://picky.example.com"
        controller.apply(settings: mine)
        #expect(harness.quickTunnel.stopCount == 1)
        #expect(controller.publicURL == "https://picky.example.com")

        controller.apply(settings: Self.temporary)
        #expect(harness.quickTunnel.state == .starting)

        var off = Self.temporary
        off.enabled = false
        controller.apply(settings: off)
        #expect(harness.quickTunnel.stopCount == 2)

        let custom = make(Harness(), settings: PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareURL: "https://picky.example.com"))
        #expect(custom.quickTunnelState == .stopped)
    }

    @Test func quittingStopsTheTunnelAndWaitsForIt() {
        let harness = Harness()
        let controller = make(harness, settings: Self.temporary)
        controller.stopForAppTermination()
        #expect(harness.quickTunnel.waitedStopCount == 1)
    }

    @Test func aNewTemporaryAddressAsksPairedPhonesToPairAgain() {
        let harness = Harness()
        harness.rememberedQuickTunnelURL = "https://old-words.trycloudflare.com"
        let controller = make(harness, settings: Self.temporary)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        harness.quickTunnel.transition(to: .running(url: "https://new-words.trycloudflare.com"))
        #expect(harness.rememberedQuickTunnelURL == "https://new-words.trycloudflare.com")
        // No phone holds the old address yet, so there is nothing to say.
        #expect(!controller.showsQuickTunnelAddressChange)

        let seen = Date(timeIntervalSince1970: 2_000_000_000)
        harness.transport.onMessage?(.devices([
            PickyRemoteDevice(id: "d1", name: "Fold", createdAt: seen, lastSeenAt: seen, online: false, pushEnabled: false)
        ]))
        #expect(controller.showsQuickTunnelAddressChange)

        // Pairing through the new address is what resolves it.
        harness.transport.onMessage?(.pairingEnded(reason: .paired, deviceName: "Fold"))
        #expect(!controller.showsQuickTunnelAddressChange)

        // The same address coming back (a reconnect inside one run) is no change.
        harness.quickTunnel.transition(to: .starting)
        harness.quickTunnel.transition(to: .running(url: "https://new-words.trycloudflare.com"))
        #expect(!controller.showsQuickTunnelAddressChange)
    }

    // MARK: Reachability of the temporary address

    /// Answers like the address would: Picky's gateway repeats the nonce, a misrouted address gets Cloudflare's 404.
    private final class FakeAddresses: @unchecked Sendable {
        private let lock = NSLock()
        private var fetched: [URL] = []
        var urls: [URL] { lock.withLock { fetched } }

        func check(answer: @escaping @Sendable (URL) throws -> PickyReachabilityResponse) -> PickyEntranceReachabilityCheck {
            PickyEntranceReachabilityCheck(
                fetch: { [self] url in
                    lock.withLock { fetched.append(url) }
                    return try answer(url)
                },
                sleep: { _ in await Task.yield() }
            )
        }

        static func picky(_ url: URL) -> PickyReachabilityResponse {
            let nonce = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "nonce" }?.value ?? ""
            return PickyReachabilityResponse(
                status: 200, headers: ["cf-ray": "a-ICN", "content-type": "application/json"],
                body: Data(#"{"picky":"gateway","nonce":"\#(nonce)"}"#.utf8)
            )
        }

        static let cloudflare404 = PickyReachabilityResponse(status: 404, headers: ["cf-ray": "b-ICN", "server": "cloudflare"], body: Data())
    }

    private func waitForReachability(_ controller: PickyRemoteAccessController) async {
        for _ in 0..<500 where controller.quickTunnelReachability == .unchecked || controller.isRecheckingAddress { await Task.yield() }
    }

    private func pairing(_ controller: PickyRemoteAccessController) -> PickyHubRemotePairingAvailability {
        PickyHubRemotePairingAvailability.resolve(
            isRunning: controller.isRunning, isHubConnected: controller.isHubConnected, entrance: controller.settings.entrance,
            publicURL: controller.publicURL, isEntranceUnreachable: controller.isQuickTunnelUnreachable
        )
    }

    private func status(_ controller: PickyRemoteAccessController) -> PickyHubRemoteAccessStatus {
        PickyHubRemoteAccessStatus.resolve(
            isEnabled: true, gatewayState: controller.gatewayState, entranceURL: controller.entranceURL,
            isEntranceAddressPending: controller.isEntranceAddressPending, isEntranceUnreachable: controller.isQuickTunnelUnreachable
        )
    }

    @Test(arguments: [401, 403, 407, 429, 451, 511, 302, 200, 503])
    func repeatedPolicyOrChallengeResponsesKeepTheAddressAndPairing(_ code: Int) async {
        let harness = Harness()
        let addresses = FakeAddresses()
        let controller = make(harness, settings: Self.temporary, reachabilityCheck: addresses.check { _ in
            var headers = ["cf-ray": "block-ICN", "server": "cloudflare"]
            if code == 200 || code == 503 { headers["cf-mitigated"] = "challenge" }
            return PickyReachabilityResponse(status: code, headers: headers, body: Data())
        })
        let url = "https://blocked-here.trycloudflare.com"
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.quickTunnel.transition(to: .running(url: url))
        await waitForReachability(controller)
        #expect(addresses.urls.count >= 2)
        #expect(controller.quickTunnelReachability == .unknown)
        #expect(status(controller) == .running(address: url))
        #expect(pairing(controller) == .available)
    }

    @Test(arguments: [true, false])
    func retryChecksTheSameAddressOnceWithoutResettingPairing(_ recovers: Bool) async {
        let harness = Harness()
        let addresses = FakeAddresses()
        let controller = make(harness, settings: Self.temporary, reachabilityCheck: addresses.check { url in
            if addresses.urls.count <= 2 { return FakeAddresses.cloudflare404 }
            if recovers { return FakeAddresses.picky(url) }
            throw URLError(.cannotFindHost)
        })
        let url = "https://retry-here.trycloudflare.com"
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.quickTunnel.transition(to: .running(url: url))
        controller.startPairing()
        harness.transport.onMessage?(.pairing(code: "K7QM-4XTR", expiresAt: Date().addingTimeInterval(240), url: url + "/#pair=K7QM4XTR"))
        let session = controller.pairing
        guard case .waiting = session else { Issue.record("Missing pairing session"); return }
        await waitForReachability(controller)
        controller.recheckQuickTunnelAddress()
        controller.recheckQuickTunnelAddress()
        #expect(controller.isRecheckingAddress)
        #expect(pairing(controller) == .entranceUnreachable)
        await waitForReachability(controller)
        #expect(controller.quickTunnelReachability == (recovers ? .reachable : .unknown))
        #expect(addresses.urls.count == 3)
        #expect(addresses.urls.allSatisfy { $0.host == "retry-here.trycloudflare.com" })
        #expect(controller.pairing == session)
        #expect(status(controller) == .running(address: url))
        #expect(pairing(controller) == .available)
        #expect(harness.quickTunnel.restartPorts.isEmpty)
        #expect(harness.quickTunnel.stopCount == 0)
    }

    @Test func aTemporaryAddressThatDoesNotReachPickyIsNotOfferedAndANewOneIsOnlyAskedForByTheUser() async {
        let harness = Harness()
        let addresses = FakeAddresses()
        let controller = make(harness, settings: Self.temporary, reachabilityCheck: addresses.check { url in
            url.host == "misrouted-words.trycloudflare.com" ? FakeAddresses.cloudflare404 : FakeAddresses.picky(url)
        })
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.quickTunnel.transition(to: .running(url: "https://misrouted-words.trycloudflare.com"))
        // Until the check answers, the address is shown and offered as before.
        #expect(pairing(controller) == .available)

        await waitForReachability(controller)
        #expect(controller.quickTunnelReachability == .unreachable(status: 404))
        #expect(addresses.urls.allSatisfy { $0.path == "/api/reachability" && $0.host == "misrouted-words.trycloudflare.com" })
        #expect(status(controller) == .unreachable)
        #expect(pairing(controller) == .entranceUnreachable)
        let requestsBeforeWake = addresses.urls.count
        controller.recheckAfterWake()
        #expect(pairing(controller) == .entranceUnreachable)
        await waitForReachability(controller)
        #expect(addresses.urls.count > requestsBeforeWake)
        #expect(pairing(controller) == .entranceUnreachable)
        // Cloudflare refuses Quick Tunnels asked for too often: a failed check never restarts the tunnel by itself.
        #expect(harness.quickTunnel.restartPorts.isEmpty)
        #expect(harness.quickTunnel.stopCount == 0)

        controller.restartQuickTunnel()
        #expect(harness.quickTunnel.restartPorts == [17640])
        #expect(!controller.isQuickTunnelUnreachable)
        harness.quickTunnel.transition(to: .running(url: "https://fresh-words.trycloudflare.com"))
        await waitForReachability(controller)
        #expect(controller.quickTunnelReachability == .reachable)
        #expect(status(controller) == .running(address: "https://fresh-words.trycloudflare.com"))
        #expect(pairing(controller) == .available)
    }

    @Test func anAddressTheMacCouldNotCheckStaysConnectedAndIsNotLookedUpAgain() async {
        let harness = Harness()
        let addresses = FakeAddresses()
        let controller = make(harness, settings: Self.temporary, reachabilityCheck: addresses.check { _ in
            throw URLError(.cannotFindHost)
        })
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        harness.quickTunnel.transition(to: .running(url: "https://new-words.trycloudflare.com"))
        await waitForReachability(controller)
        #expect(controller.quickTunnelReachability == .unknown)
        // One lookup only: asking again would renew macOS's cached "no such name" for this Mac's browser too.
        #expect(addresses.urls.count == 1)
        #expect(!controller.isQuickTunnelUnreachable)
        #expect(status(controller) == .running(address: "https://new-words.trycloudflare.com"))
        #expect(pairing(controller) == .available)
    }

    @Test func theAddressIsCheckedOnlyOnceTheGatewayBehindItRuns() async {
        let harness = Harness()
        let addresses = FakeAddresses()
        let controller = make(harness, settings: Self.temporary, reachabilityCheck: addresses.check { FakeAddresses.picky($0) })
        harness.quickTunnel.transition(to: .running(url: "https://calm-river.trycloudflare.com"))
        for _ in 0..<50 { await Task.yield() }
        #expect(addresses.urls.isEmpty)
        #expect(controller.quickTunnelReachability == .unchecked)

        harness.gateway.transition(to: .running(port: 17640))
        await waitForReachability(controller)
        #expect(controller.quickTunnelReachability == .reachable)
        // A gateway restart keeps the address and its result; nothing is asked again.
        harness.gateway.transition(to: .starting)
        harness.gateway.transition(to: .running(port: 17640))
        for _ in 0..<50 { await Task.yield() }
        #expect(addresses.urls.count == 1)
        #expect(controller.quickTunnelReachability == .reachable)
    }

    // MARK: Tailscale Serve after leaving the Tailscale entrance

    private static let rootProxy = #"{"TCP":{"443":{"HTTPS":true}},"Web":{"mac.tailnet-1234.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:17640"}}}}}"#
    private typealias ServeFixture = (cli: URL, calls: URL, root: URL)

    private func serveController(_ fake: ServeFixture, settings: PickyRemoteAccessSettings = .init(enabled: true, entrance: .tailscale)) -> PickyRemoteAccessController {
        let harness = Harness()
        harness.supportRoot = fake.root
        let service = PickyTailscaleService(
            locateExecutable: { FileManager.default.isExecutableFile(atPath: fake.cli.path) ? fake.cli : nil },
            locateApp: { nil }
        )
        return make(harness, settings: settings, tailscale: service)
    }

    private func fakeTailscale(serveStatus: String = "{}") throws -> ServeFixture {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyTailscaleServe-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try serveStatus.write(to: root.appendingPathComponent("status.json"), atomically: true, encoding: .utf8)
        let script = root.appendingPathComponent("tailscale")
        try """
        #!/bin/sh
        echo "$*" >> '\(root.path)/calls'
        if [ "$1" = "status" ]; then
            if [ -f '\(root.path)/offline' ]; then echo '{"BackendState":"Stopped"}'; exit 0; fi
            if [ -f '\(root.path)/no-name' ]; then echo '{"BackendState":"Running"}'; exit 0; fi
            if [ -f '\(root.path)/status-error' ]; then exit 1; fi
            echo '{"BackendState":"Running","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}'; exit 0
        fi
        if [ "$*" = "serve --bg --https=443 http://127.0.0.1:17640" ]; then
            echo '\(Self.rootProxy)' > '\(root.path)/status.json'
            if [ -f '\(root.path)/fail-start' ]; then exit 1; fi
            exit 0
        fi
        if [ "$1" = "serve" ] && [ "$3" = "off" ]; then echo '{}' > '\(root.path)/status.json'; exit 0; fi
        if [ "$1" = "serve" ] && [ "$2" = "status" ]; then
            if [ -f '\(root.path)/serve-error' ]; then exit 1; fi
            if [ -f '\(root.path)/unreadable' ]; then echo 'not json'; exit 0; fi
            cat '\(root.path)/status.json'; exit 0
        fi
        exit 0
        """.write(to: script, atomically: true, encoding: .utf8)
        chmod(script.path, 0o755)
        return (script, root.appendingPathComponent("calls"), root)
    }

    private func calls(_ url: URL) -> [String] {
        ((try? String(contentsOf: url, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
    }

    @Test func leavingTheTailscaleEntranceTurnsOffAServeThatLeadsOnlyToPicky() async throws {
        let fake = try fakeTailscale()
        defer { try? FileManager.default.removeItem(at: fake.root) }
        let controller = serveController(fake)
        await controller.setTailscaleServe(enabled: true)
        #expect(controller.tailscaleStatus?.isServing == true)
        #expect(!calls(fake.calls).contains("serve --https=443 off"))

        controller.apply(settings: Self.temporary)
        await controller.tailscaleServeRelease?.value
        #expect(calls(fake.calls).contains("serve --https=443 off"))
        #expect(controller.settings.entrance == .cloudflare)
    }

    @Test func disablingWebWithoutChangingEntranceReleasesTheGatewayServe() async throws {
        let fake = try fakeTailscale()
        defer { try? FileManager.default.removeItem(at: fake.root) }
        let controller = serveController(fake)
        await controller.setTailscaleServe(enabled: true)
        controller.apply(settings: PickyRemoteAccessSettings(enabled: false, entrance: .tailscale))
        await controller.tailscaleServeRelease?.value
        #expect(calls(fake.calls).contains("serve --https=443 off"))
        #expect(controller.tailscaleStatus?.isServing == false)
    }

    @Test func returningToTailscaleBeforeCleanupFinishesKeepsServe() async throws {
        let fake = try fakeTailscale()
        defer { try? FileManager.default.removeItem(at: fake.root) }
        let controller = serveController(fake)
        let settings = controller.settings
        await controller.setTailscaleServe(enabled: true)
        controller.apply(settings: Self.temporary)
        controller.apply(settings: settings)
        await controller.tailscaleServeRelease?.value
        #expect(!calls(fake.calls).contains("serve --https=443 off"))
    }

    @Test(arguments: ["offline", "no-name", "status-error", "serve-error", "unreadable", "missing-cli"], [false, true])
    func unavailableServeIsRecheckedAfterRestart(_ failure: String, _ changed: Bool) async throws {
        let fake = try fakeTailscale()
        let files = FileManager.default
        defer { try? files.removeItem(at: fake.root) }
        let controller = serveController(fake)
        await controller.setTailscaleServe(enabled: true)
        let marker = fake.root.appendingPathComponent(failure)
        if failure == "missing-cli" {
            try files.moveItem(at: fake.cli, to: marker)
        } else {
            try Data().write(to: marker)
        }
        await controller.refreshTailscaleStatus()
        controller.apply(settings: Self.temporary)
        await controller.tailscaleServeRelease?.value
        #expect(!calls(fake.calls).contains("serve --https=443 off"))

        let config = fake.root.appendingPathComponent("status.json")
        if changed {
            try Self.rootProxy.replacingOccurrences(of: "127.0.0.1", with: "[::1]").write(to: config, atomically: true, encoding: .utf8)
        }
        if failure == "missing-cli" {
            try files.moveItem(at: marker, to: fake.cli)
        } else {
            try files.removeItem(at: marker)
        }
        let next = serveController(fake, settings: Self.temporary)
        await next.tailscaleServeRelease?.value
        #expect(calls(fake.calls).contains("serve --https=443 off") == !changed)
        if changed {
            try Self.rootProxy.write(to: config, atomically: true, encoding: .utf8)
            let later = serveController(fake, settings: Self.temporary)
            await later.tailscaleServeRelease?.value
            #expect(!calls(fake.calls).contains("serve --https=443 off"))
        }
    }

    @Test(arguments: ["ipv6", "path", "https", "localhost", "suffix", "port", "mixed", "unknown", "empty", "null"])
    func changedServeIsProtectedAndCannotReviveAnOldReceipt(_ change: String) async throws {
        let fake = try fakeTailscale()
        defer { try? FileManager.default.removeItem(at: fake.root) }
        let controller = serveController(fake)
        await controller.setTailscaleServe(enabled: true)
        let edits = ["ipv6": ("127.0.0.1", "[::1]"), "path": ("\"/\"", "\"/custom\""), "https": ("http:", "https:"),
                     "localhost": ("127.0.0.1", "localhost"), "suffix": ("17640", "17640/custom"), "port": ("17640", "9999"),
                     "mixed": ("\"/\":", "\"/files\":{\"Path\":\"/srv\"},\"/\":"), "unknown": ("\"Proxy\":", "\"Other\":true,\"Proxy\":"),
                     "empty": (Self.rootProxy, "{}"), "null": (Self.rootProxy, "null")]
        let (from, to) = try #require(edits[change])
        let file = fake.root.appendingPathComponent("status.json")
        let modified = Self.rootProxy.replacingOccurrences(of: from, with: to)
        try modified.write(to: file, atomically: true, encoding: .utf8)
        controller.apply(settings: Self.temporary)
        await controller.tailscaleServeRelease?.value
        #expect(try String(contentsOf: file, encoding: .utf8) == modified)
        try Self.rootProxy.write(to: file, atomically: true, encoding: .utf8)
        let next = serveController(fake, settings: Self.temporary)
        await next.tailscaleServeRelease?.value
        #expect(!calls(fake.calls).contains("serve --https=443 off"))
    }

    @Test(arguments: ["manual", "alreadyConfigured", "failedStart"])
    func neverAdoptAnUnownedProxyButAllowExplicitStop(_ scenario: String) async throws {
        let fake = try fakeTailscale(serveStatus: scenario == "failedStart" ? "{}" : Self.rootProxy)
        defer { try? FileManager.default.removeItem(at: fake.root) }
        let controller = serveController(fake)
        if scenario == "failedStart" { try Data().write(to: fake.root.appendingPathComponent("fail-start")) }
        if scenario != "manual" { await controller.setTailscaleServe(enabled: true) }
        controller.apply(settings: Self.temporary)
        await controller.tailscaleServeRelease?.value
        let next = serveController(fake, settings: Self.temporary)
        await next.tailscaleServeRelease?.value
        #expect(!calls(fake.calls).contains("serve --https=443 off"))
        next.apply(settings: PickyRemoteAccessSettings(enabled: true, entrance: .tailscale))
        await next.setTailscaleServe(enabled: false)
        #expect(calls(fake.calls).contains("serve --https=443 off"))
    }

    @Test func aServeLeftBehindByAnEarlierSwitchIsTurnedOffWhenPickyStartsWithCloudflare() async throws {
        let fake = try fakeTailscale()
        defer { try? FileManager.default.removeItem(at: fake.root) }
        await serveController(fake).setTailscaleServe(enabled: true)
        let controller = serveController(fake, settings: Self.temporary)
        await controller.tailscaleServeRelease?.value
        #expect(calls(fake.calls).contains("serve --https=443 off"))
    }

    @Test func theLocalOnlyEntranceHasNoPublicURLButStillHasAnAddressToOpen() {
        let harness = Harness()
        let controller = make(harness, settings: PickyRemoteAccessSettings(enabled: false, entrance: .localOnly, port: 17641))
        #expect(controller.publicURL == nil)
        #expect(controller.entranceURL == "http://127.0.0.1:17641")
    }

    /// A gateway restart drops the socket and the gateway forgets every daemon
    /// link and projection it had. If the second connection only repeated the
    /// hello, the phone would show an empty room list until the dock happened
    /// to change.
    @Test func aReconnectResendsTheWholeSnapshotEvenWhenNothingChanged() {
        let harness = Harness()
        _ = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        #expect(harness.transport.sentTypes == ["hub.hello", "hub.host", "hub.overlay", "hub.config", "hub.messenger.config"])

        harness.transport.simulateDisconnected()
        harness.transport.simulateConnected()
        #expect(harness.transport.sentTypes == [
            "hub.hello", "hub.host", "hub.overlay", "hub.config", "hub.messenger.config",
            "hub.hello", "hub.host", "hub.overlay", "hub.config", "hub.messenger.config"
        ])
    }

    /// The Host restarts on its own port: the gateway has to hear the new address,
    /// and an unchanged address must not be sent twice.
    @Test func aChangedHostEndpointIsSentOnceAndAnUnchangedOneIsNot() async throws {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()
        let hostMessages = { harness.transport.sentTypes.filter { $0 == "hub.host" }.count }
        #expect(hostMessages() == 1)

        // The controller hops to the main queue before it sends, so wait for the
        // last change and only then count.
        harness.hostEndpoint.subject.send(harness.hostEndpoint.endpoint)
        harness.hostEndpoint.subject.send(PickyRemoteHostEndpoint(token: "tok", url: "ws://127.0.0.1:53211/"))
        harness.hostEndpoint.subject.send(PickyRemoteHostEndpoint(token: "tok", url: nil))
        let deadline = Date().addingTimeInterval(2)
        while !harness.transport.sent.contains(.host(token: "tok", url: nil)), Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        #expect(hostMessages() == 3)
        withExtendedLifetime(controller) {}
    }

    /// Saving a new port replaces the gateway process. Leaving the socket
    /// attached to the old one meant the hub kept talking to a process that was
    /// on its way out.
    @Test func changingThePortDropsTheSocketBeforeTheNewGatewayStarts() {
        let harness = Harness()
        let controller = make(harness)
        harness.gateway.transition(to: .running(port: 17640))
        harness.transport.simulateConnected()

        controller.apply(settings: PickyRemoteAccessSettings(
            enabled: true,
            entrance: .cloudflare,
            cloudflareURL: "https://picky.example.com",
            port: 17650
        ))
        #expect(harness.transport.disconnectCount == 1)
        #expect(harness.gateway.stopCount == 1)
        #expect(harness.gateway.startCalls.map(\.port) == [17640, 17650])
    }
}

// MARK: - Hub socket

@MainActor
struct PickyRemoteHubClientTests {
    /// `resume()` returns long before the upgrade succeeds, and it returns just
    /// the same for a 401 or a dead port. Anything the controller sends in that
    /// window is silently thrown away.
    @Test func theSocketCountsAsConnectedOnlyAfterTheGatewayAnswers() async throws {
        let factory = FakeHubSocketFactory()
        let client = PickyRemoteHubClient(factory: factory)
        var changes: [Bool] = []
        client.onConnectedChange = { changes.append($0) }

        client.connect(url: URL(string: "ws://127.0.0.1:17640/hub")!, token: "t")
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(client.isConnected == false)
        #expect(changes.isEmpty)

        client.send(.pairingStart)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(factory.sockets.first?.sentTexts.isEmpty == true)

        factory.sockets.first?.deliverGatewayHello()
        let deadline = Date().addingTimeInterval(2)
        while !client.isConnected, Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        #expect(client.isConnected)
        #expect(changes == [true])
    }

    /// The launcher restarts the gateway while a reconnect from the drop is
    /// still pending. That reconnect used to open a second socket behind the
    /// fresh one; the gateway keeps only the newest hub socket, so the
    /// handshake sent on the one it replaced was lost.
    @Test func aPendingReconnectDoesNotOpenASocketBehindAFreshConnection() async throws {
        let factory = FakeHubSocketFactory()
        let client = PickyRemoteHubClient(factory: factory)
        var changes: [Bool] = []
        client.onConnectedChange = { changes.append($0) }
        let url = URL(string: "ws://127.0.0.1:17640/hub")!

        client.connect(url: url, token: "t")
        factory.sockets[0].deliverGatewayHello()
        var deadline = Date().addingTimeInterval(2)
        while !client.isConnected, Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }

        factory.sockets[0].drop()
        deadline = Date().addingTimeInterval(2)
        while client.isConnected, Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        #expect(client.isConnected == false)

        // The gateway came back and the controller reconnects immediately.
        client.connect(url: url, token: "t")
        factory.sockets[1].deliverGatewayHello()
        // Past the first reconnect delay (0.5 s), so a surviving reconnect task
        // would have opened a third socket by now.
        try await Task.sleep(nanoseconds: 900_000_000)

        #expect(factory.sockets.count == 2)
        #expect(client.isConnected)
        // One connection, one handshake: the controller sends it on each rising edge.
        #expect(changes == [true, false, true])
    }
}

// MARK: - Host endpoint

@MainActor
struct PickyRemoteHostEndpointProviderTests {
    /// The gateway dials exactly what the launcher published as the Host's session
    /// endpoint, never the control path or a daemon port.
    @Test func theEndpointIsTheHostSessionURLAndFollowsTheLauncher() {
        let launcherEndpoint = CurrentValueSubject<PickyHostEndpoint?, Never>(nil)
        let provider = PickyRemoteHostEndpointProvider(
            token: "tok",
            currentEndpoint: { launcherEndpoint.value },
            endpoints: launcherEndpoint.eraseToAnyPublisher()
        )
        var published: [PickyRemoteHostEndpoint] = []
        let subscription = provider.remoteHostEndpointPublisher.sink { published.append($0) }
        defer { subscription.cancel() }

        #expect(provider.currentRemoteHostEndpoint() == PickyRemoteHostEndpoint(token: "tok", url: nil))

        launcherEndpoint.send(PickyHostEndpoint(port: 53211))
        #expect(published.last == PickyRemoteHostEndpoint(token: "tok", url: "ws://127.0.0.1:53211/"))
        #expect(provider.currentRemoteHostEndpoint().url == "ws://127.0.0.1:53211/")

        // A launcher that republishes the same endpoint, or loses it while the Host
        // restarts, must not look like a new address to the gateway.
        launcherEndpoint.send(PickyHostEndpoint(port: 53211))
        launcherEndpoint.send(nil)
        #expect(published.map(\.url) == [nil, "ws://127.0.0.1:53211/", nil])
    }
}

// MARK: - Remote access the Host runs

/// The background Host runs the gateway and the tunnel (docs/host-background-mode.md U6). The app
/// starts neither: it follows `Remote/host-remote-access.json` and connects with the Host's token.
@MainActor
struct PickyHostRemoteAccessControllerTests {
    private final class Fixture {
        let root: URL
        let files: PickyHostRemoteAccessFiles
        init() throws {
            root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyHostRemote-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: root.appendingPathComponent("Remote"), withIntermediateDirectories: true)
            files = PickyHostRemoteAccessFiles(appSupportRoot: root)
        }
        deinit { try? FileManager.default.removeItem(at: root) }

        func writeState(gateway: String, quickTunnel: String, hostPid: Int32 = ProcessInfo.processInfo.processIdentifier) throws {
            try """
            {"version":1,"hostPid":\(hostPid),"updatedAt":"2026-12-10T00:00:00Z","gateway":\(gateway),"quickTunnel":\(quickTunnel)}
            """.write(to: files.stateURL, atomically: true, encoding: .utf8)
        }
    }

    private func make(_ fixture: Fixture, transport: FakeHubTransport, monitor: PickyHostRemoteAccessMonitor, port: Int = PickyRemoteAccessSettings.defaultPort) -> PickyRemoteAccessController {
        PickyRemoteAccessController(
            settings: PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .quick, port: port, keepAwake: true),
            gateway: PickyHostRemoteGateway(monitor: monitor),
            transport: transport,
            overlaySource: FakeOverlaySource(),
            hostEndpointSource: FakeHostEndpointSource(),
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: FakeRemoteMainAgent(), dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            quickTunnel: PickyHostQuickTunnel(monitor: monitor),
            quickTunnelAddressMemory: PickyQuickTunnelAddressMemory(load: { nil }, save: { _ in }),
            appSupportRoot: fixture.root,
            appVersion: "1.2.3",
            macName: "Test Mac",
            tokenFactory: { "app-made-token" },
            openURL: { _ in },
            hostRunsGateway: { true }
        )
    }

    @Test func theHubConnectsToTheHostsGatewayWithTheHostsTokenAndAddress() throws {
        let fixture = try Fixture()
        try "host-token\n".write(to: fixture.files.hubTokenURL, atomically: true, encoding: .utf8)
        try fixture.writeState(
            gateway: #"{"state":"running","port":18123}"#,
            quickTunnel: #"{"state":"running","url":"https://calm-river.trycloudflare.com"}"#
        )
        let transport = FakeHubTransport()
        let monitor = PickyHostRemoteAccessMonitor(files: fixture.files)
        let controller = make(fixture, transport: transport, monitor: monitor, port: 18123)

        #expect(controller.gatewayState == .running(port: 18123))
        #expect(transport.connectedURLs == [URL(string: "ws://127.0.0.1:18123/hub")!])
        #expect(transport.connectedTokens == ["host-token"])
        transport.simulateConnected()
        #expect(transport.lastConfig()?.publicUrl == "https://calm-river.trycloudflare.com")

        // Quitting the app leaves the Host's processes alone: nothing to stop, the file says what runs.
        controller.stopForAppTermination()
        #expect(fixture.files.readState()?.gateway.state == "running")
    }

    @Test func tryAgainAsksTheHostThroughTheRestartRequest() throws {
        let fixture = try Fixture()
        try fixture.writeState(gateway: #"{"state":"failed","port":18124,"reason":"portInUse"}"#, quickTunnel: #"{"state":"notInstalled"}"#)
        let monitor = PickyHostRemoteAccessMonitor(files: fixture.files)
        let controller = make(fixture, transport: FakeHubTransport(), monitor: monitor, port: 18124)
        #expect(controller.gatewayState == .failed(L10n.t("settings.remote.error.portInUse", "18124")))
        #expect(controller.quickTunnelState == .notInstalled)

        // Composing the controller may already have asked; only the button's request is under test.
        try? FileManager.default.removeItem(at: fixture.files.restartRequestURL)
        controller.apply(settings: PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .quick, port: 18124, keepAwake: false))
        // Saving an unrelated setting is not "try again": the Host's backoff is left alone.
        #expect(FileManager.default.fileExists(atPath: fixture.files.restartRequestURL.path) == false)

        controller.restartGateway()
        #expect(FileManager.default.fileExists(atPath: fixture.files.restartRequestURL.path))
        try FileManager.default.removeItem(at: fixture.files.restartRequestURL)
        controller.restartQuickTunnel()
        #expect(FileManager.default.fileExists(atPath: fixture.files.restartRequestURL.path))
    }

    /// "Get a new address" while the Host's tunnel runs: the Host hears it through its own request file (the plain
    /// restart request only restarts a failed tunnel), and the address it replaces is not shown again meanwhile.
    @Test func aNewTemporaryAddressIsAskedOfTheHostWhileItsTunnelRuns() throws {
        let fixture = try Fixture()
        try fixture.writeState(gateway: #"{"state":"running","port":18126}"#, quickTunnel: #"{"state":"running","url":"https://misrouted-words.trycloudflare.com"}"#)
        let monitor = PickyHostRemoteAccessMonitor(files: fixture.files)
        let controller = make(fixture, transport: FakeHubTransport(), monitor: monitor, port: 18126)
        #expect(controller.quickTunnelState == .running(url: "https://misrouted-words.trycloudflare.com"))
        #expect(!FileManager.default.fileExists(atPath: fixture.files.quickTunnelRestartRequestURL.path))

        controller.restartQuickTunnel()
        #expect(FileManager.default.fileExists(atPath: fixture.files.quickTunnelRestartRequestURL.path))
        #expect(controller.quickTunnelState == .starting)
        #expect(controller.publicURL == nil)
        // The Host has not read the request yet: its file still names the old address.
        monitor.refresh()
        #expect(controller.quickTunnelState == .starting)

        try fixture.writeState(gateway: #"{"state":"running","port":18126}"#, quickTunnel: #"{"state":"running","url":"https://fresh-words.trycloudflare.com"}"#)
        monitor.refresh()
        #expect(controller.quickTunnelState == .running(url: "https://fresh-words.trycloudflare.com"))
    }

    /// The app and a background Host never both run a gateway: the side follows the launch's Host lifetime at every
    /// start, and a launch that falls back to its own child Host (or back) moves the gateway and the tunnel over
    /// when the Host endpoint changes.
    @Test func theGatewayAndTunnelFollowTheHostLifetime() async throws {
        var background = true
        let appGateway = FakeGateway()
        let hostGateway = FakeGateway()
        let appTunnel = FakeQuickTunnel()
        let hostTunnel = FakeQuickTunnel()
        let endpoints = FakeHostEndpointSource()
        let controller = PickyRemoteAccessController(
            settings: PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .quick),
            gateway: PickyRemoteGatewaySwitch(app: appGateway, host: hostGateway, hostRunsGateway: { background }),
            transport: FakeHubTransport(),
            overlaySource: FakeOverlaySource(),
            hostEndpointSource: endpoints,
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: FakeRemoteMainAgent(), dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            quickTunnel: PickyQuickTunnelSwitch(app: appTunnel, host: hostTunnel, hostRunsGateway: { background }),
            quickTunnelAddressMemory: PickyQuickTunnelAddressMemory(load: { nil }, save: { _ in }),
            appSupportRoot: FileManager.default.temporaryDirectory,
            tokenFactory: { "token" },
            openURL: { _ in },
            hostRunsGateway: { background }
        )
        #expect(hostGateway.startCalls.count == 1)
        #expect(appGateway.startCalls.isEmpty)
        #expect(hostTunnel.startPorts.count == 1)
        #expect(appTunnel.startPorts.isEmpty)
        #expect(controller.isRunByBackgroundHost)

        // The same Host again: nothing restarts.
        endpoints.subject.send(endpoints.endpoint)
        try await Task.sleep(for: .milliseconds(100))
        #expect(hostGateway.startCalls.count == 1)

        // The launch fell back to its own child Host: the app runs both now.
        background = false
        endpoints.subject.send(PickyRemoteHostEndpoint(token: "tok", url: "ws://127.0.0.1:17631/"))
        // The endpoint arrives on the main queue.
        for _ in 0..<100 where appGateway.startCalls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        #expect(hostGateway.stopCount >= 1)
        #expect(appGateway.startCalls.count == 1)
        #expect(appTunnel.startPorts.count == 1)
        #expect(hostTunnel.stopCount >= 1)
        #expect(controller.isRunByBackgroundHost == false)
    }

    /// A Host that never writes its state (one from before U6, being replaced after an update) does not leave the
    /// page saying "starting" forever.
    @Test func aHostThatNeverAnswersShowsAFailureInsteadOfStartingForever() async throws {
        let fixture = try Fixture()
        let monitor = PickyHostRemoteAccessMonitor(files: fixture.files, silenceLimit: .milliseconds(50))
        let gateway = PickyHostRemoteGateway(monitor: monitor)
        let tunnel = PickyHostQuickTunnel(monitor: monitor)
        gateway.start(port: 18_126, hubToken: "unused", appSupportRoot: fixture.root, webEnabled: true)
        tunnel.start(port: 18_126)
        #expect(gateway.state == .starting)
        #expect(tunnel.state == .starting)
        try await Task.sleep(for: .milliseconds(400))
        // Both lines say the Host is not serving, not a spinner for the tunnel.
        #expect(gateway.state == .failed(L10n.t("settings.remote.error.hostNotServing")))
        #expect(tunnel.state == .failed(L10n.t("settings.remote.error.hostNotServing")))
    }

    /// Right after a port change the Host's file still names the old gateway; the page says "starting", not "running" on a
    /// port nothing listens on yet.
    @Test func aStateForAnotherPortReadsAsStarting() throws {
        let fixture = try Fixture()
        try fixture.writeState(gateway: #"{"state":"running","port":18127}"#, quickTunnel: #"{"state":"stopped"}"#)
        let gateway = PickyHostRemoteGateway(monitor: PickyHostRemoteAccessMonitor(files: fixture.files))
        gateway.start(port: 18_128, hubToken: "unused", appSupportRoot: fixture.root, webEnabled: true)
        #expect(gateway.state == .starting)
        try fixture.writeState(gateway: #"{"state":"running","port":18128}"#, quickTunnel: #"{"state":"stopped"}"#)
        gateway.stop()
        gateway.start(port: 18_128, hubToken: "unused", appSupportRoot: fixture.root, webEnabled: true)
        #expect(gateway.state == .running(port: 18_128))
    }

    /// A file a Host left behind when it died describes nothing.
    @Test func aStateFileWhoseHostIsGoneIsIgnored() throws {
        let fixture = try Fixture()
        try fixture.writeState(gateway: #"{"state":"running","port":18125}"#, quickTunnel: #"{"state":"stopped"}"#, hostPid: 999_999)
        let transport = FakeHubTransport()
        let controller = make(fixture, transport: transport, monitor: PickyHostRemoteAccessMonitor(files: fixture.files))
        #expect(controller.gatewayState == .starting)
        #expect(transport.connectedURLs.isEmpty)
    }
}

// MARK: - Gateway process policy

@MainActor
struct PickyRemoteGatewayLauncherPolicyTests {
    /// Flipping the web switch with Telegram on restarts the gateway on the same port.
    /// The old process lets go of the port only when it exits, so a new one started
    /// right away ended in "port in use" with no retry. A shell script stands in for
    /// the gateway: it holds a lock directory as its port and keeps it for a moment
    /// after SIGTERM, like the gateway's own cleanup.
    @Test func aRestartWaitsForThePreviousGatewayToLetGoOfThePort() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyGatewayRestart-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let script = root.appendingPathComponent("gateway.sh")
        let lock = root.appendingPathComponent("port.lock")
        try """
        #!/bin/sh
        if ! mkdir "$1" 2>/dev/null; then
          echo "PICKY_GATEWAY_PORT_IN_USE:$PICKY_GATEWAY_PORT" >&2
          exit 3
        fi
        trap 'sleep 0.4; rmdir "$1"; exit 0' TERM
        echo "picky-gateway listening on 127.0.0.1:$PICKY_GATEWAY_PORT"
        while true; do sleep 0.05; done
        """.write(to: script, atomically: true, encoding: .utf8)
        let command = PickyRemoteGatewayCommand(
            executableURL: URL(fileURLWithPath: "/bin/sh"),
            arguments: [script.path, lock.path],
            workingDirectory: root,
            requiredExecutableName: nil
        )
        let launcher = PickyRemoteGatewayLauncher(appSupportRoot: root, resolveCommand: { command })
        defer { launcher.stopAndWaitForExit() }
        var states: [PickyRemoteGatewayState] = []
        launcher.onStateChange = { states.append($0) }

        func waitForSettledState() async throws -> PickyRemoteGatewayState {
            for _ in 0..<200 {
                switch launcher.state {
                case .running, .failed: return launcher.state
                case .starting, .stopped: try await Task.sleep(nanoseconds: 25_000_000)
                }
            }
            return launcher.state
        }

        launcher.start(port: 17699, hubToken: "t", appSupportRoot: root, webEnabled: false)
        #expect(try await waitForSettledState() == .running(port: 17699))

        launcher.stop()
        launcher.start(port: 17699, hubToken: "t", appSupportRoot: root, webEnabled: true)
        #expect(try await waitForSettledState() == .running(port: 17699))
        #expect(!states.contains { if case .failed = $0 { true } else { false } })
    }

    @Test func aBusyPortIsRecognizedFromTheGatewaysOwnLine() {
        #expect(PickyRemoteGatewayLauncher.portInUse(from: "PICKY_GATEWAY_PORT_IN_USE:17640") == 17640)
        #expect(PickyRemoteGatewayLauncher.portInUse(from: "  PICKY_GATEWAY_PORT_IN_USE:17640  ") == 17640)
        #expect(PickyRemoteGatewayLauncher.portInUse(from: "gateway: something else") == nil)
    }

    /// Retrying into an occupied port repeats the same failure every 30 seconds
    /// and never tells the user what to do, so a port conflict ends the restart
    /// loop until the settings change.
    @Test func aPortConflictStopsTheRestartLoopAndOtherExitsDoNot() {
        #expect(
            PickyRemoteGatewayExitDecision.resolve(status: 1, desiredPort: 17640, reportedPortConflict: 17640)
                == .portInUse(port: 17640)
        )
        // stderr can be lost; the exit code carries the same meaning.
        #expect(
            PickyRemoteGatewayExitDecision.resolve(status: 3, desiredPort: 17640, reportedPortConflict: nil)
                == .portInUse(port: 17640)
        )
        #expect(
            PickyRemoteGatewayExitDecision.resolve(status: 1, desiredPort: 17640, reportedPortConflict: nil)
                == .restart(status: 1)
        )
        #expect(
            PickyRemoteGatewayExitDecision.resolve(status: 0, desiredPort: nil, reportedPortConflict: nil)
                == .stopped
        )
    }

    /// App termination waits for the gateway. A gateway stuck in its SIGTERM
    /// handler would otherwise hold the main thread forever, so the wait has a
    /// deadline and SIGKILL after it.
    @Test func aGatewayThatIgnoresSIGTERMIsKilledAfterTheGracePeriod() {
        var clock = Date(timeIntervalSince1970: 0)
        var sleeps: [TimeInterval] = []
        let needsKill = PickyRemoteGatewayTermination.needsKillAfterGracePeriod(
            isRunning: { true },
            now: { clock },
            sleep: { interval in
                clock = clock.addingTimeInterval(interval)
                sleeps.append(interval)
            }
        )
        #expect(needsKill)
        #expect(sleeps.isEmpty == false)
        #expect(sleeps.reduce(0, +) >= PickyRemoteGatewayTermination.gracePeriod)
    }

    @Test func aGatewayThatExitsOnItsOwnIsNotKilled() {
        var polls = 0
        var clock = Date(timeIntervalSince1970: 0)
        let needsKill = PickyRemoteGatewayTermination.needsKillAfterGracePeriod(
            isRunning: {
                polls += 1
                return polls <= 3
            },
            now: { clock },
            sleep: { clock = clock.addingTimeInterval($0) }
        )
        #expect(needsKill == false)
        #expect(clock.timeIntervalSince1970 < PickyRemoteGatewayTermination.gracePeriod)
    }
}

// MARK: - Phone dictation hints

@MainActor
struct PickyRemoteDictationHintsTests {
    private final class RecordingProvider: BuddyTranscriptionProvider {
        let displayName = "Recording"
        let requiresSpeechRecognitionPermission = false
        let isConfigured = true
        let unavailableExplanation: String? = nil
        private(set) var receivedHints: [BuddyTranscriptionHints] = []

        private final class Session: BuddyStreamingTranscriptionSession {
            let finalTranscriptFallbackDelaySeconds: TimeInterval = 0
            let onFinal: (String) -> Void
            init(onFinal: @escaping (String) -> Void) { self.onFinal = onFinal }
            func appendAudioBuffer(_ audioBuffer: AVAudioPCMBuffer) {}
            func requestFinalTranscript() { onFinal("안녕하세요") }
            func cancel() {}
        }

        func startStreamingSession(
            hints: BuddyTranscriptionHints,
            onTranscriptUpdate: @escaping (String) -> Void,
            onFinalTranscriptReady: @escaping (String) -> Void,
            onError: @escaping (Error) -> Void
        ) async throws -> any BuddyStreamingTranscriptionSession {
            receivedHints.append(hints)
            return Session(onFinal: onFinalTranscriptReady)
        }
    }

    private func writeRecording() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("picky-hints-\(UUID().uuidString).wav")
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true))
        let file = try AVAudioFile(forWriting: url, settings: format.settings)
        // AVAudioFile's processing format defaults to Float32 even when the
        // on-disk WAV is Int16. Its input buffer must match that format.
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 1_600))
        buffer.frameLength = 1_600
        buffer.floatChannelData?[0].initialize(repeating: 0, count: 1_600)
        try file.write(from: buffer)
        return url
    }

    /// The phone path used to send no hints at all. It reads settings once per
    /// request, so the provider and the hints cannot come from different saves.
    @Test func aPhoneRecordingIsTranscribedWithTheSavedMainAgentName() async throws {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.mainAgentDisplayName = "루미"
        let provider = RecordingProvider()
        var settingsReads = 0
        let transcriber = PickyRemoteDictationTranscriber(
            settingsProvider: {
                settingsReads += 1
                return settings
            },
            providerFactory: { _ in provider },
            authorizationStatusProvider: { .authorized }
        )

        let text = try await transcriber.transcribe(filePath: writeRecording().path, mime: "audio/wav")

        #expect(text == "안녕하세요")
        #expect(settingsReads == 1)
        #expect(provider.receivedHints == [BuddyTranscriptionHints(mainAgentDisplayName: "루미")])
    }

    @Test func aMalformedSavedNameFallsBackToThePhoneDefaultHint() async throws {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.mainAgentDisplayName = "Lu\u{202E}mi"
        let provider = RecordingProvider()
        let transcriber = PickyRemoteDictationTranscriber(
            settingsProvider: { settings },
            providerFactory: { _ in provider },
            authorizationStatusProvider: { .authorized }
        )

        _ = try await transcriber.transcribe(filePath: writeRecording().path, mime: "audio/wav")

        #expect(provider.receivedHints.first?.mainAgentDisplayName == "Picky")
    }
}

private extension Result where Success == PickyAppControlMessengerSnapshot, Failure == PickyAppControlFailure {
    var failureCode: String? {
        if case .failure(let failure) = self { return failure.code }
        return nil
    }

    var failureMessage: String? {
        if case .failure(let failure) = self { return failure.message }
        return nil
    }
}
