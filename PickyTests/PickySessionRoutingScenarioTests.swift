//
//  PickySessionRoutingScenarioTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

/// Swift runner for the language-neutral scenarios in
/// `contracts/session-routing/` (format: that directory's README).
///
/// The scenarios pin what a user sees while daemon lifecycle, session
/// ownership, and projection fan-in live in the Mac app: which sessions the
/// list shows, which daemon's state a card shows, and which daemon a follow-up
/// reaches. This runner drives the production `PickyAgentClientRouter`,
/// `PickyAgentDaemonPool` (stub process launcher), and
/// `PickySessionListViewModel` over `PickyRegistrySessionProjectionStorage`,
/// wired the way `PickyApp.wireDockGroupsProvider` wires them. Only the
/// websocket clients and the Node processes are stubs. The TypeScript Host
/// must later pass the same files.
@Suite(.serialized)
@MainActor
struct PickySessionRoutingScenarioTests {
    /// The shared contract directory must resolve and must not shrink. Zero
    /// executed scenarios is not a pass, and a deleted scenario is a silently
    /// dropped regression guard.
    @Test func findsEveryRoutingScenario() {
        #expect(
            routingScenarioFiles.count >= 14,
            "Expected at least the 14 pinned routing scenarios, found \(routingScenarioFiles.count): \(routingScenarioFiles)"
        )
    }

    @Test(arguments: routingScenarioFiles)
    func routesScenario(_ fileName: String) async throws {
        let scenario = try RoutingScenario.load(fileName: fileName)
        #expect(scenario.name + ".json" == fileName, "scenario name must equal its file name")
        #expect(!scenario.description.isEmpty, "\(scenario.name): every scenario states the regression it pins")
        let harness = try RoutingHarness()
        defer { harness.tearDown() }
        do {
            try await harness.run(scenario)
        } catch let failure as RoutingScenarioFailure {
            Issue.record("\(failure.description)")
        }
    }
}

/// Scenario file names, resolved from this repository rather than the working
/// directory so the runner works from any `xcodebuild` invocation.
private let routingScenarioFiles: [String] = ((try? fixtureURLs(in: "contracts/session-routing")) ?? [])
    .map(\.lastPathComponent)

// MARK: - Scenario format

private struct RoutingScenario: Decodable {
    let name: String
    let description: String
    let steps: [RoutingStep]

    static func load(fileName: String) throws -> Self {
        let url = try #require(try fixtureURLs(in: "contracts/session-routing").first { $0.lastPathComponent == fileName })
        return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }
}

private struct RoutingStep: Decodable {
    let action: String?
    let expect: String?
    let daemon: String?
    let session: String?
    let title: String?
    let status: String?
    let revision: Int?
    let epoch: String?
    let sessions: [String]?
    let includes: [String]?
    let excludes: [String]?
    let to: String?
    let spawnsChild: Bool?
    let cwd: String?

    private enum CodingKeys: String, CodingKey {
        case action = "do"
        case expect, daemon, session, title, status, revision, epoch, sessions, includes, excludes, to, spawnsChild, cwd
    }

    var summary: String {
        [
            action.map { "do=\($0)" },
            expect.map { "expect=\($0)" },
            daemon.map { "daemon=\($0)" },
            session.map { "session=\($0)" },
            title.map { "title=\($0)" },
            sessions.map { "sessions=\($0)" },
            to.map { "to=\($0)" },
            spawnsChild.map { "spawnsChild=\($0)" },
            epoch.map { "epoch=\($0)" },
        ].compactMap { $0 }.joined(separator: " ")
    }
}

private struct RoutingScenarioFailure: Error, CustomStringConvertible {
    let context: String
    let detail: String
    var description: String { "\(context): \(detail)" }
}

// MARK: - Stubs (kept minimal; the router tests' equivalents are private)

@MainActor
private final class RoutingStubClient: PickyAgentClient {
    let events: AsyncStream<PickyClientEvent>
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    private(set) var sentCommands: [PickyCommandEnvelope] = []

    init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { continuation.yield(.connected) }
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "routing-receipt", message: "")
    }
    func send(_ command: PickyCommandEnvelope) async throws { sentCommands.append(command) }
    func disconnect() { continuation.yield(.disconnected) }
    func emit(_ event: PickyClientEvent) { continuation.yield(event) }

    var registrationIDs: [String] { sentCommands.filter { $0.type == .registerAppCapabilities }.map(\.id) }
}

private final class RoutingStubRunner: PickyProcessRunning {
    let port: Int
    var terminationHandler: ((Int32) -> Void)?
    private var stdout: ((Data) -> Void)?
    private(set) var launchCount = 0

    init(port: Int) { self.port = port }

    func launch(configuration: PickyAgentDaemonConfiguration, stdout: @escaping (Data) -> Void, stderr: @escaping (Data) -> Void) throws {
        self.stdout = stdout
        launchCount += 1
    }
    func terminate() {}
    func emitReady() { stdout?(Data("picky-agentd listening on 127.0.0.1:\(port)\n".utf8)) }
    func emitTermination(exitCode: Int32) { terminationHandler?(exitCode) }
}

private struct RoutingAlwaysExists: PickyExecutableChecking {
    func executableExists(named name: String, environment: [String: String]) -> Bool { true }
    func executableVersion(named name: String, environment: [String: String], workingDirectory: URL) -> String? {
        name == "node" ? "v22.19.0" : nil
    }
}

/// Launcher factory and websocket client factory in one place, so a child's
/// client can be named after the session whose ready line produced its port.
@MainActor
private final class RoutingDaemons: PickyAgentDaemonLauncherMaking, PickyAgentClientFactoryProtocol {
    let agentdRoot: URL
    private var nextPort = 49_000
    private var runnersBySession: [String: [RoutingStubRunner]] = [:]
    private var sessionByPort: [Int: String] = [:]
    private(set) var spawnedCwds: [String: [String]] = [:]
    private(set) var madeClients: [(session: String, client: RoutingStubClient)] = []

    init(agentdRoot: URL) { self.agentdRoot = agentdRoot }

    func makeLauncher(
        configuration: PickyAgentDaemonConfiguration,
        stdoutLineObserver: @escaping (String) -> Void
    ) -> PickyAgentDaemonLauncher {
        var rerouted = configuration
        rerouted.workingDirectory = agentdRoot
        nextPort += 1
        let runner = RoutingStubRunner(port: nextPort)
        if case .child(let sessionId, let cwd, _) = configuration.role {
            runnersBySession[sessionId, default: []].append(runner)
            spawnedCwds[sessionId, default: []].append(cwd)
        }
        return PickyAgentDaemonLauncher(
            configuration: rerouted,
            runner: runner,
            executableChecker: RoutingAlwaysExists(),
            stdoutLineObserver: stdoutLineObserver
        )
    }

    func makeClient(endpoint: URL, token: String) -> PickyAgentClient {
        let session = sessionByPort[endpoint.port ?? 0] ?? "unknown-port-\(endpoint.port ?? 0)"
        let client = RoutingStubClient()
        madeClients.append((session, client))
        return client
    }

    func launchCount(session: String) -> Int { runnersBySession[session]?.count ?? 0 }
    func newestRunner(session: String) -> RoutingStubRunner? { runnersBySession[session]?.last }
    func latestClient(session: String) -> RoutingStubClient? { madeClients.last { $0.session == session }?.client }

    /// Answers the launch with the ready line the pool waits for.
    func emitReady(session: String) {
        guard let runner = newestRunner(session: session) else { return }
        sessionByPort[runner.port] = session
        runner.emitReady()
    }
}

// MARK: - Harness

@MainActor
private final class RoutingHarness {
    private static let boundedWait: TimeInterval = 5

    private let root: URL
    private let primary = RoutingStubClient()
    private let daemons: RoutingDaemons
    private let pool: PickyAgentDaemonPool
    private let router: PickyAgentClientRouter
    private let storage = PickyRegistrySessionProjectionStorage()
    private let viewModel: PickySessionListViewModel
    private var applicationTask: Task<Void, Never>?
    private var seenBarriers = Set<String>()
    private var barrierCount = 0
    private var frameCount = 0
    private var context = "scenario"

    private var epochs: [String: String] = [:]
    private var lastRevisions: [String: [String: Int]] = [:]
    private var socketUp: [String: Bool] = [:]
    private var spawnCwds: [String: String] = [:]

    init() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-routing-scenario-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try FileManager.default.createDirectory(at: agentd.appendingPathComponent("dist", isDirectory: true), withIntermediateDirectories: true)
        try "{}".write(to: agentd.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)
        try "console.log('stub');\n".write(to: agentd.appendingPathComponent("dist/index.js"), atomically: true, encoding: .utf8)

        daemons = RoutingDaemons(agentdRoot: agentd)
        pool = PickyAgentDaemonPool(
            configuration: .init(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: daemons
        )
        router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            clientFactory: daemons,
            supportsSessionProjectionV2: true
        )
        viewModel = PickySessionListViewModel(
            client: router,
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: RoutingSelectionStore(),
            archiveStore: RoutingArchiveStore(),
            manualOrderStore: RoutingManualOrderStore(),
            composerDraftStore: RoutingComposerDraftStore(),
            composerAttachmentDraftStore: RoutingAttachmentDraftStore(),
            manualPickleChildSpawner: router,
            childSessionReleaser: router,
            sessionProjectionStorage: storage
        )
        // The same seams `PickyApp.wireDockGroupsProvider` connects.
        router.pickleSessionSummariesProvider = { [weak viewModel] in viewModel?.pickleSessionSummariesForCLI() ?? [] }
        viewModel.onSessionProjectionStorageChanged = { [weak router] in router?.sessionProjectionStorageDidChange() }
        router.onSessionProjectionSnapshotReceived = { [weak viewModel] isPrimary in
            viewModel?.handleSessionProjectionSnapshotReceived(isPrimary: isPrimary)
        }
    }

    func tearDown() {
        router.disconnect()
        applicationTask?.cancel()
        pool.terminateAllChildren()
        try? FileManager.default.removeItem(at: root)
    }

    func run(_ scenario: RoutingScenario) async throws {
        for (index, step) in scenario.steps.enumerated() {
            context = "\(scenario.name) step \(index + 1) [\(step.summary)]"
            try await perform(step)
        }
    }

    // MARK: Steps

    private func perform(_ step: RoutingStep) async throws {
        if let action = step.action {
            try await perform(action: action, step: step)
        } else if let expectation = step.expect {
            try await perform(expectation: expectation, step: step)
        } else {
            throw fail("step has neither `do` nor `expect`")
        }
    }

    private func perform(action: String, step: RoutingStep) async throws {
        switch action {
        case "start":
            try await start()
        case "snapshot":
            let daemon = try required(step.daemon, "daemon"), session = try required(step.session, "session")
            let revision = step.revision ?? 1
            let epoch = step.epoch ?? currentEpoch(daemon)
            try emitFrame([
                "type": "sessionProjectionSnapshot", "sessionId": session, "epoch": epoch, "revision": revision,
                "complete": true, "omittedFields": [String](),
                "projection": [
                    "id": session, "title": required(step.title, "title"), "status": step.status ?? "running",
                    "cwd": cwd(daemon: daemon, session: session),
                    "createdAt": "2026-08-25T00:00:00.000Z", "updatedAt": "2026-08-25T00:00:00.000Z",
                ],
            ], on: daemon)
            lastRevisions[daemon, default: [:]][session] = revision
            try await barrier(daemon)
        case "update":
            let daemon = try required(step.daemon, "daemon"), session = try required(step.session, "session")
            let revision = try required(step.revision, "revision")
            guard let base = lastRevisions[daemon]?[session] else {
                throw fail("update needs an earlier snapshot of \(session) from \(daemon)")
            }
            try emitFrame([
                "type": "sessionProjectionTransaction", "sessionId": session, "epoch": currentEpoch(daemon),
                "baseRevision": base, "revision": revision,
                "mutations": [["type": "metaPatch", "patch": ["title": required(step.title, "title"), "updatedAt": "2026-08-25T00:00:01.000Z"]]],
            ], on: daemon)
            lastRevisions[daemon, default: [:]][session] = revision
            try await barrier(daemon)
        case "complete":
            let daemon = try required(step.daemon, "daemon")
            guard let bootstrapID = try connection(daemon).registrationIDs.last else {
                throw fail("\(daemon) has not registered, so it has no current bootstrap")
            }
            try await emitCompletion(daemon: daemon, bootstrapID: bootstrapID, epoch: step.epoch ?? currentEpoch(daemon), sessions: step.sessions ?? [])
        case "completeStale":
            let daemon = try required(step.daemon, "daemon")
            // An earlier registration of the same daemon when there is one, otherwise an id it never issued.
            let registrations = try connection(daemon).registrationIDs
            let staleID = registrations.count >= 2 ? registrations[0] : "stale-bootstrap-\(daemon)"
            try await emitCompletion(daemon: daemon, bootstrapID: staleID, epoch: currentEpoch(daemon), sessions: step.sessions ?? [])
        case "spawnChild":
            let session = try required(step.session, "session")
            try await spawnChild(session: session, cwd: step.cwd ?? "/tmp/\(session)")
        case "releaseChild":
            let session = try required(step.session, "session")
            router.releaseChild(sessionId: session)
            socketUp["child:\(session)"] = false
            guard pool.endpoint(for: session) == nil else { throw fail("pool still holds a child endpoint for \(session) after release") }
        case "childExits":
            let session = try required(step.session, "session")
            guard let runner = daemons.newestRunner(session: session) else { throw fail("no child process was ever launched for \(session)") }
            runner.emitTermination(exitCode: 9)
            try await until("the pool to drop the exited child of \(session)") { self.pool.endpoint(for: session) == nil }
            socketUp["child:\(session)"] = false
        case "reconnect":
            let daemon = try required(step.daemon, "daemon")
            try await dropSocket(daemon)
            try await bringSocketUp(daemon)
        case "restart":
            let daemon = try required(step.daemon, "daemon")
            epochs[daemon] = try required(step.epoch, "epoch")
            try await dropSocket(daemon)
            try await bringSocketUp(daemon)
        case "disconnect":
            try await dropSocket(try required(step.daemon, "daemon"))
        case "disconnectAll":
            for daemon in liveDaemons() { try await dropSocket(daemon) }
        default:
            throw fail("unknown `do` value `\(action)`")
        }
    }

    private func perform(expectation: String, step: RoutingStep) async throws {
        switch expectation {
        case "visible":
            let visible = storage.registry.activeSessionIDs
            if let expected = step.sessions {
                guard Set(visible) == Set(expected) else {
                    throw fail("session list shows \(visible.sorted()), expected exactly \(expected.sorted())")
                }
            }
            for included in step.includes ?? [] where !visible.contains(included) {
                throw fail("session list shows \(visible.sorted()), expected it to include \(included)")
            }
            for excluded in step.excludes ?? [] where visible.contains(excluded) {
                throw fail("session list shows \(visible.sorted()), expected it to exclude \(excluded)")
            }
        case "title":
            let session = try required(step.session, "session"), expected = try required(step.title, "title")
            let observed = storage.session(id: session)?.title
            guard observed == expected else {
                throw fail("card for \(session) shows title \(observed.map { "\"\($0)\"" } ?? "no card"), expected \"\(expected)\"")
            }
        case "route":
            try await route(
                session: try required(step.session, "session"),
                to: try required(step.to, "to"),
                spawnsChild: step.spawnsChild ?? false
            )
        default:
            throw fail("unknown `expect` value `\(expectation)`")
        }
    }

    // MARK: Daemon lifecycle

    private func start() async throws {
        let stream = router.events
        applicationTask = Task { @MainActor [weak self] in
            for await event in stream {
                guard let self else { return }
                if case .recoverableError(let message) = event, message.hasPrefix("routing-barrier-") {
                    self.seenBarriers.insert(message)
                    continue
                }
                self.viewModel.apply(event)
            }
        }
        await router.connect()
        socketUp["primary"] = true
        try await until("the primary to receive registerAppCapabilities") { !self.primary.registrationIDs.isEmpty }
    }

    private func spawnChild(session: String, cwd: String) async throws {
        let launchesBefore = daemons.launchCount(session: session)
        spawnCwds[session] = cwd
        let spawn = Task { @MainActor in try await self.router.spawnChildClient(sessionId: session, cwd: cwd) }
        try await until("a child launch for \(session)") {
            self.daemons.launchCount(session: session) > launchesBefore && (self.daemons.newestRunner(session: session)?.launchCount ?? 0) > 0
        }
        daemons.emitReady(session: session)
        do {
            _ = try await spawn.value
        } catch {
            throw fail("spawning the child for \(session) failed: \(error)")
        }
        let daemon = "child:\(session)"
        socketUp[daemon] = true
        let child = try connection(daemon)
        try await until("the child of \(session) to register") { !child.registrationIDs.isEmpty }
    }

    private func dropSocket(_ daemon: String) async throws {
        try connection(daemon).emit(.disconnected)
        socketUp[daemon] = false
        try await barrier(daemon)
    }

    private func bringSocketUp(_ daemon: String) async throws {
        let client = try connection(daemon)
        let registrationsBefore = client.registrationIDs.count
        client.emit(.connected)
        socketUp[daemon] = true
        try await until("\(daemon) to register again after reconnecting") { client.registrationIDs.count > registrationsBefore }
        try await barrier(daemon)
    }

    private func liveDaemons() -> [String] {
        var live = ["primary"]
        for sessionID in Set(daemons.madeClients.map(\.session)).sorted() where pool.endpoint(for: sessionID) != nil {
            live.append("child:\(sessionID)")
        }
        return live
    }

    // MARK: Frames

    private func currentEpoch(_ daemon: String) -> String { epochs[daemon] ?? "\(daemon)-e1" }

    private func cwd(daemon: String, session: String) -> String {
        guard daemon.hasPrefix("child:") else { return "/tmp/ws" }
        return spawnCwds[String(daemon.dropFirst("child:".count))] ?? "/tmp/\(session)"
    }

    private func emitCompletion(daemon: String, bootstrapID: String, epoch: String, sessions: [String]) async throws {
        try emitFrame([
            "type": "sessionProjectionBootstrapComplete", "epoch": epoch, "bootstrapId": bootstrapID, "sessionIds": sessions,
        ], on: daemon)
        try await barrier(daemon)
    }

    private func emitFrame(_ fields: [String: Any], on daemon: String) throws {
        frameCount += 1
        var frame = fields
        frame["id"] = "routing-frame-\(frameCount)"
        frame["protocolVersion"] = "2026-08-25"
        frame["timestamp"] = "2026-08-25T00:00:00.000Z"
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyEventEnvelope.self,
            from: JSONSerialization.data(withJSONObject: frame)
        )
        try connection(daemon).emit(.protocolEvent(envelope))
    }

    /// Frames from one daemon are forwarded in order, so once a marker sent
    /// after them has come out of the router's event stream, everything before
    /// it has been applied to the list view model.
    private func barrier(_ daemon: String) async throws {
        barrierCount += 1
        let token = "routing-barrier-\(barrierCount)"
        try connection(daemon).emit(.recoverableError(token))
        try await until("the router to forward earlier \(daemon) frames") { self.seenBarriers.contains(token) }
    }

    private func connection(_ daemon: String) throws -> RoutingStubClient {
        if daemon == "primary" { return primary }
        if daemon.hasPrefix("child:"), let client = daemons.latestClient(session: String(daemon.dropFirst("child:".count))) {
            return client
        }
        throw fail("no connection exists for daemon `\(daemon)` (a child exists only after `spawnChild`)")
    }

    private func allConnections() -> [(daemon: String, client: RoutingStubClient)] {
        [("primary", primary)] + daemons.madeClients.map { ("child:\($0.session)", $0.client) }
    }

    // MARK: Routing

    private final class SendOutcome {
        var finished = false
        var error: Error?
    }

    /// Sends a follow-up through the router, the same entry point
    /// `PickySessionListViewModel.followUp` ends up calling, and checks which
    /// stub connection received it.
    ///
    /// The router holds a command for a connection whose socket is down until
    /// it registers again. When the expected target is such a connection, the
    /// socket comes back after a short hold, and the command must then reach
    /// that target and no other daemon.
    private func route(session: String, to target: String, spawnsChild: Bool) async throws {
        let command = PickyCommandEnvelope(type: .followUp, sessionId: session, text: "scenario follow-up")
        let launchesBefore = daemons.launchCount(session: session)
        let outcome = SendOutcome()
        let send = Task { @MainActor in
            do { try await self.router.send(command) } catch { outcome.error = error }
            outcome.finished = true
        }
        defer { send.cancel() }

        let started = Date()
        var spawned = false
        var readyAnswered = false
        var reconnectedTarget = false
        var recipients: [(daemon: String, client: RoutingStubClient)] = []
        while true {
            if daemons.launchCount(session: session) > launchesBefore {
                spawned = true
                if !readyAnswered, (daemons.newestRunner(session: session)?.launchCount ?? 0) > 0 {
                    daemons.emitReady(session: session)
                    readyAnswered = true
                }
            }
            recipients = allConnections().filter { $0.client.sentCommands.contains { $0.id == command.id } }
            if !recipients.isEmpty { break }
            if let error = outcome.error { throw fail("the follow-up failed before any daemon received it: \(error)") }
            let elapsed = Date().timeIntervalSince(started)
            if !reconnectedTarget, socketUp[target] == false, elapsed > 0.15 {
                reconnectedTarget = true
                try await bringSocketUp(target)
            }
            if elapsed > Self.boundedWait {
                throw fail("no daemon received the follow-up within \(Int(Self.boundedWait))s (child launched: \(spawned), target socket down: \(socketUp[target] == false))")
            }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        _ = await send.result

        let names = recipients.map(\.daemon)
        guard names == [target] else {
            throw fail("the follow-up reached \(names), expected only \(target)")
        }
        if target.hasPrefix("child:"), recipients[0].client !== (try connection(target)) {
            throw fail("the follow-up reached an earlier, released \(target) connection instead of the current one")
        }
        guard spawned == spawnsChild else {
            throw fail(spawnsChild ? "expected a child to be started for the follow-up, none was" : "a child was started for the follow-up, expected none")
        }
        if spawnsChild, let expectedCwd = spawnCwds[session], daemons.spawnedCwds[session]?.last != expectedCwd {
            throw fail("the new child was started in \(daemons.spawnedCwds[session]?.last ?? "no folder"), expected \(expectedCwd)")
        }
    }

    // MARK: Support

    private func required<T>(_ value: T?, _ field: String) throws -> T {
        guard let value else { throw fail("step is missing `\(field)`") }
        return value
    }

    private func fail(_ detail: String) -> RoutingScenarioFailure {
        RoutingScenarioFailure(context: context, detail: detail)
    }

    private func until(_ what: String, _ predicate: @escaping () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(Self.boundedWait)
        while Date() < deadline {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        if predicate() { return }
        throw fail("timed out after \(Int(Self.boundedWait))s waiting for \(what)")
    }
}

// MARK: - In-memory stores for the list view model

private final class RoutingSelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky = false
    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = sticky
    }
}

private final class RoutingArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

private final class RoutingManualOrderStore: PickySessionManualOrderStoring {
    var manualOrder: [String] = []
    var isLegacyManualOrderReplayPending = false
}

private final class RoutingComposerDraftStore: PickyComposerDraftStoring {
    func draft(for _: String) -> String? { nil }
    func setDraft(_: String?, for _: String) {}
    func prune(knownSessionIDs _: Set<String>) {}
}

private final class RoutingAttachmentDraftStore: PickyComposerAttachmentDraftStoring {
    func attachmentPaths(for _: String) -> [String] { [] }
    func setAttachmentPaths(_: [String], for _: String) {}
    func prune(knownSessionIDs _: Set<String>) {}
}
