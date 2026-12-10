//
//  PickyHostIntegrationTests.swift
//  PickyTests
//
//  The only test that runs the real Host with real daemons under the app's own launcher, and the app's
//  production router and client against it. Everything else about the Host uses fakes on one side or
//  the other, so the pieces that only exist between the app and Node (the entry the launcher runs, the
//  endpoint line, the bearer token, the one connection to the Host's session endpoint, creating a
//  Pickle and following it up through that connection, the spawn and release round trip, the Host
//  starting a released Pickle's child again for the next follow-up, a read mark that starts no child, a
//  deletion that leaves no folder behind, a follow-up to a Pickle an earlier run left behind that starts a
//  child for it, and the shutdown inside the 2 s the app allows) are unproven there.
//
//  Opt-in, because it spawns Node (through pnpm and tsx) and binds ports:
//
//    TEST_RUNNER_PICKY_HOST_INTEGRATION=1 xcodebuild ... test \
//      -only-testing:PickyTests/PickyHostIntegrationTests
//
//  It never touches the user's Picky: a free port for the Host (never 17631 or 17640), the mock
//  runtime, and a throwaway application support directory.
//

import Darwin
import Foundation
import Testing

@testable import Picky

private enum HostIntegrationSwitch {
    static let environmentKey = "PICKY_HOST_INTEGRATION"
    static var isEnabled: Bool { ProcessInfo.processInfo.environment[environmentKey] == "1" }
}

private enum HostIntegrationSupport {
    /// `<repo>/PickyTests/<this file>` -> `<repo>`.
    static func repositoryRoot(filePath: String = #filePath) -> URL {
        URL(fileURLWithPath: filePath).deletingLastPathComponent().deletingLastPathComponent()
    }

    /// A port nobody is listening on right now, picked by binding to 0.
    static func freeLoopbackPort() -> Int? {
        for _ in 0..<20 {
            guard let port = bindEphemeralPort(), port != 17631, port != 17640 else { continue }
            return port
        }
        return nil
    }

    private static func bindEphemeralPort() -> Int? {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return nil }
        defer { close(descriptor) }
        var address = loopbackAddress(port: 0)
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0 else { return nil }
        var assigned = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let read = withUnsafeMutablePointer(to: &assigned) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(descriptor, $0, &length) }
        }
        guard read == 0 else { return nil }
        return Int(UInt16(bigEndian: assigned.sin_port))
    }

    /// True while something accepts TCP on 127.0.0.1:port.
    static func portAcceptsConnections(_ port: Int) -> Bool {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        var address = loopbackAddress(port: port)
        let result = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return result == 0
    }

    private static func loopbackAddress(port: Int) -> sockaddr_in {
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(port).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        return address
    }

    static func isAlive(_ pid: Int) -> Bool {
        guard pid > 0 else { return false }
        return kill(pid_t(pid), 0) == 0 || errno == EPERM
    }

    /// The files an earlier app run's child left for a Pickle: `sessions/<id>/<id>.json` with a completed session.
    static func seedEarlierRunPickle(id: String, cwd: String, appSupportRoot: URL) throws {
        let folder = appSupportRoot.appendingPathComponent("sessions/\(id)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let session: [String: Any] = [
            "id": id,
            "revision": 0,
            "title": "Earlier run",
            "status": "completed",
            "cwd": cwd,
            "createdAt": "2026-05-01T00:00:00.000Z",
            "updatedAt": "2026-05-01T00:00:10.000Z",
            "logs": ["manual pickle: waiting for first instruction", "manual pickle cwd: \(cwd)"],
            "tools": [],
            "artifacts": [],
            "changedFiles": [],
            "activitySummary": ["read": 0, "bash": 0, "edit": 0, "write": 0, "thinking": 0, "other": 0],
        ]
        try JSONSerialization.data(withJSONObject: session, options: [.prettyPrinted])
            .write(to: folder.appendingPathComponent("\(id).json"))
    }

    /// The pids the Host recorded for what it started (`<app support>/Host/daemons.json`).
    struct RecordedProcesses {
        var host: Int
        var primary: Int?
        var children: [String: Int]
    }

    static func recordedProcesses(appSupportRoot: URL) -> RecordedProcesses? {
        let url = appSupportRoot.appendingPathComponent("Host/daemons.json")
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let host = object["hostPid"] as? Int else { return nil }
        let primary = (object["primary"] as? [String: Any])?["pid"] as? Int
        var children: [String: Int] = [:]
        for child in object["children"] as? [[String: Any]] ?? [] {
            if let sessionId = child["sessionId"] as? String, let pid = child["pid"] as? Int { children[sessionId] = pid }
        }
        return RecordedProcesses(host: host, primary: primary, children: children)
    }
}

@MainActor
private func waitUntil(
    _ description: String,
    timeout: TimeInterval = 60,
    condition: @MainActor () -> Bool
) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if condition() { return }
        try await Task.sleep(nanoseconds: 50_000_000)
    }
    Issue.record("Timed out after \(Int(timeout))s waiting for: \(description)")
    throw CancellationError()
}

@MainActor
private final class LineRecorder {
    private(set) var lines: [String] = []
    func record(_ line: String) { lines.append(line) }
}

@MainActor
private final class IntegrationArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

@MainActor
@Suite(.serialized)
struct PickyHostIntegrationTests {
    /// Background mode against the real Host (docs/host-background-mode.md, U2): the launcher starts a detached background Host when
    /// none runs, attaches once it answers `hostStatus`, and leaves it running when it stops (app quit). A second launcher, as the next
    /// app run, attaches to that same Host without starting another; a client then stops it with `stopHost`.
    @Test(.enabled(if: HostIntegrationSwitch.isEnabled), .timeLimit(.minutes(3)))
    func aBackgroundHostOutlivesTheLauncherAndTheNextRunAttachesToIt() async throws {
        let agentdRoot = HostIntegrationSupport.repositoryRoot().appendingPathComponent("agentd", isDirectory: true)
        try #require(FileManager.default.fileExists(atPath: agentdRoot.appendingPathComponent("src/host/index.ts").path))
        let port = try #require(HostIntegrationSupport.freeLoopbackPort(), "No free loopback port")
        let appSupportRoot = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("picky-host-background-\(UUID().uuidString)", isDirectory: true)
        let piAgentDir = appSupportRoot.appendingPathComponent("pi-agent", isDirectory: true)
        let workspace = appSupportRoot.appendingPathComponent("workspace", isDirectory: true)
        for directory in [appSupportRoot, piAgentDir, workspace] {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        var environment = ProcessInfo.processInfo.environment
        environment["PICKY_AGENTD_ROOT"] = agentdRoot.path
        environment["PICKY_AGENTD_RUNTIME"] = "mock"
        environment.removeValue(forKey: "PICKY_HOST_PORT")
        environment["PATH"] = PickyAgentDaemonConfiguration.augmentedExecutablePATH(from: environment)
        var development = PickyAgentDaemonConfiguration.development(
            port: port,
            appSupportRoot: appSupportRoot,
            defaultCwd: workspace.path,
            mainAgentCwd: workspace.path,
            piCodingAgentDir: piAgentDir.path,
            environment: environment,
            bundleResourceURL: nil
        )
        development.baseEnvironment = environment
        let configuration = development.applyingHostLifetime(.background, environment: environment, bundleResourceURL: nil)
        #expect(configuration.hostLifetime == .background)
        #expect(configuration.expectedHostBuildId == "dev")

        var hostPid: Int32?
        defer {
            if let hostPid, HostIntegrationSupport.isAlive(Int(hostPid)) { kill(hostPid, SIGKILL) }
            if let processes = HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot) {
                for pid in (processes.primary.map { [$0] } ?? []) + Array(processes.children.values) where HostIntegrationSupport.isAlive(pid) {
                    kill(pid_t(pid), SIGKILL)
                }
            }
            try? FileManager.default.removeItem(at: appSupportRoot)
        }

        // 1. No Host runs: the launcher starts one apart from itself and attaches once it answers.
        let first = PickyAgentDaemonLauncher(configuration: configuration)
        first.start()
        try await waitUntil("the launcher attaches to the Host it started", timeout: 120) { first.state == .running }
        #expect(first.hostEndpoint == PickyHostEndpoint(port: port))
        let record = try PickyHostConnectionRecordReader.read(appSupportRoot: appSupportRoot).get()
        hostPid = record.pid
        #expect(record.hostLifetime == "background")
        #expect(record.token == configuration.token, "the Host took the token the app wrote first")
        #expect(PickyDarwinProcessProbe().isHostProcess(pid: record.pid))
        // Its own session: not in this test's process group, so it does not end with it.
        #expect(getpgid(record.pid) != getpgrp())

        // 2. App quit: the launcher lets go, the Host stays and still answers.
        first.stopAndWaitForExit()
        try await Task.sleep(nanoseconds: 1_000_000_000)
        #expect(HostIntegrationSupport.isAlive(Int(record.pid)))
        let status = try await PickyHostClientLifecycleQuerier().status(endpoint: record.endpoint, token: configuration.token)
        #expect(status.lifetime == .background)
        #expect(status.pid == Int(record.pid))
        #expect(status.buildId == "dev")

        // 3. The next app run attaches to that Host instead of starting one.
        let second = PickyAgentDaemonLauncher(configuration: configuration)
        second.start()
        try await waitUntil("the next run attaches", timeout: 30) { second.state == .running }
        #expect(try PickyHostConnectionRecordReader.read(appSupportRoot: appSupportRoot).get().pid == record.pid)
        second.stopAndWaitForExit()

        // 4. stopHost ends it (exit 0 for launchd), meant for this run.
        try await PickyHostClientLifecycleQuerier().stop(endpoint: record.endpoint, token: configuration.token, runId: record.hostRunId)
        try await waitUntil("the Host exits after stopHost", timeout: 30) { !HostIntegrationSupport.isAlive(Int(record.pid)) }
    }

    @Test(.enabled(if: HostIntegrationSwitch.isEnabled), .timeLimit(.minutes(3)))
    func theAppTalksOnlyToTheHostWhichRoutesCreationFollowUpReleaseAndRespawnAndLeavesNothingBehind() async throws {
        let agentdRoot = HostIntegrationSupport.repositoryRoot().appendingPathComponent("agentd", isDirectory: true)
        let hostEntry = agentdRoot.appendingPathComponent("src/host/index.ts")
        try #require(FileManager.default.fileExists(atPath: hostEntry.path), "Missing \(hostEntry.path)")

        // The port the app has always configured for the daemon: the Host listens here, and the
        // primary binds a free port of its own behind it.
        let configuredPort = try #require(HostIntegrationSupport.freeLoopbackPort(), "No free loopback port")
        let appSupportRoot = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("picky-host-integration-\(UUID().uuidString)", isDirectory: true)
        let piAgentDir = appSupportRoot.appendingPathComponent("pi-agent", isDirectory: true)
        let childCwd = appSupportRoot.appendingPathComponent("workspace", isDirectory: true)
        for directory in [appSupportRoot, piAgentDir, childCwd] {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        // A Pickle an earlier app run left behind: its own folder and file under sessions/, and no child running.
        let earlierRunID = "earlier-run-pickle"
        try HostIntegrationSupport.seedEarlierRunPickle(id: earlierRunID, cwd: childCwd.path, appSupportRoot: appSupportRoot)

        // The production launcher with the development entry (`pnpm exec tsx src/host/index.ts`), the
        // mock runtime, and this repository's agentd tree.
        var environment = ProcessInfo.processInfo.environment
        environment["PICKY_AGENTD_ROOT"] = agentdRoot.path
        environment["PICKY_AGENTD_RUNTIME"] = "mock"
        environment.removeValue(forKey: "PICKY_HOST_PORT")
        environment["PATH"] = PickyAgentDaemonConfiguration.augmentedExecutablePATH(from: environment)
        let token = UUID().uuidString
        var configuration = PickyAgentDaemonConfiguration.development(
            port: configuredPort,
            token: token,
            appSupportRoot: appSupportRoot,
            defaultCwd: childCwd.path,
            mainAgentCwd: childCwd.path,
            piCodingAgentDir: piAgentDir.path,
            environment: environment,
            bundleResourceURL: nil
        )
        configuration.baseEnvironment = environment
        #expect(configuration.arguments.suffix(2) == ["tsx", "src/host/index.ts"])

        let recorder = LineRecorder()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            stdoutLineObserver: { recorder.record($0) }
        )
        let hostClient = PickyHostClient(configuration: PickyHostClient.Configuration(token: token))
        // The production stack: one client to the Host's session endpoint under the router, a releaser that
        // asks the Host to stop children, and the view model the HUD uses, over isolated stores.
        let agentClient = WebSocketPickyAgentClient(configuration: .init(port: configuredPort, token: token))
        let router = PickyAgentClientRouter(primaryClient: agentClient, childReleaser: PickyHostChildReleaser(client: hostClient), supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(
            client: router,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: IntegrationArchiveStore(),
            childSessionReleaser: router,
            projectionOwnerReconnector: router,
            sessionProjectionStorage: storage,
            pickleRuntimeDefaultsStore: PickySettingsStore(appSupportRoot: appSupportRoot)
        )
        router.pickleSessionSummariesProvider = { viewModel.pickleSessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { completions.append($0) }

        var recorded: HostIntegrationSupport.RecordedProcesses?
        defer {
            viewModel.stop()
            hostClient.stop()
            launcher.stopAndWaitForExit()
            // Safety net: never leave a process of this test behind, whatever failed above.
            if let processes = recorded ?? HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot) {
                for pid in [processes.host] + (processes.primary.map { [$0] } ?? []) + Array(processes.children.values)
                where HostIntegrationSupport.isAlive(pid) && pid != Int(ProcessInfo.processInfo.processIdentifier) {
                    kill(pid_t(pid), SIGKILL)
                }
            }
            try? FileManager.default.removeItem(at: appSupportRoot)
        }

        // 1. The Host starts on the configured port, tells the launcher, and starts the primary on another.
        launcher.start()
        try await waitUntil("the Host publishes its endpoint", timeout: 90) { launcher.hostEndpoint != nil }
        let endpoint = try #require(launcher.hostEndpoint)
        #expect(endpoint.port == configuredPort, "clients keep connecting where they always did")
        try await waitUntil("the primary reports it is listening", timeout: 90) {
            recorder.lines.contains { $0.hasPrefix("picky-agentd listening on 127.0.0.1:") }
        }
        let primaryLine = try #require(recorder.lines.first { $0.hasPrefix("picky-agentd listening on 127.0.0.1:") })
        let primaryPort = try #require(Int(primaryLine.split(separator: ":").last ?? ""))
        #expect(primaryPort != configuredPort)
        let hostIndex = try #require(recorder.lines.firstIndex(of: "picky-host listening on 127.0.0.1:\(configuredPort)"))
        let primaryIndex = try #require(recorder.lines.firstIndex(of: primaryLine))
        #expect(hostIndex < primaryIndex, "the Host announces itself before the primary's ready line")
        #expect(HostIntegrationSupport.portAcceptsConnections(primaryPort))

        // 2. The router registers once on the Host's session endpoint and sees the bootstrap completion.
        hostClient.setEndpoint(endpoint)
        viewModel.start()
        try await waitUntil("the app registers and the Host completes the bootstrap", timeout: 60) { !completions.isEmpty }
        #expect(!viewModel.isLoadingInitialSessionSnapshot)
        try await waitUntil("the earlier run's Pickle is listed (the primary reports it but does not run it)", timeout: 60) {
            viewModel.sessions.contains { $0.id == earlierRunID }
        }

        // 3. Create a Pickle the way the HUD does: send `createEmptyPickleSession` naming the new session through the Host
        // client. The app spawns nothing; the Host starts the Pickle's child and delivers the command there.
        let sessionID = try await viewModel.createEmptyPickleSession(cwd: childCwd.path)
        try await waitUntil("the new Pickle appears in the list", timeout: 60) {
            viewModel.sessions.contains { $0.id == sessionID }
        }
        recorded = HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot)
        let processes = try #require(recorded, "the Host wrote no registry")
        let childPid = try #require(processes.children[sessionID])
        let primaryPid = try #require(processes.primary)
        #expect(HostIntegrationSupport.isAlive(processes.host))
        #expect(HostIntegrationSupport.isAlive(childPid))
        #expect(HostIntegrationSupport.isAlive(primaryPid))
        let listed = try await hostClient.listPickleDaemons()
        #expect(listed.primary?.port == primaryPort)
        #expect(listed.children.map(\.sessionId) == [sessionID], "the earlier run's Pickle has no child until a runtime command needs one")
        let initial = try #require(viewModel.sessions.first { $0.id == sessionID })

        // 4. A follow-up goes out on the same connection; only the Pickle's own daemon can answer it, so
        // its projection changing proves the Host routed it there.
        try await viewModel.followUp(text: "integration follow-up", sessionID: sessionID)
        try await waitUntil("the follow-up changes the Pickle's projection", timeout: 60) {
            guard let card = viewModel.sessions.first(where: { $0.id == sessionID }) else { return false }
            return card.status != initial.status || card.messages.count > initial.messages.count
        }

        // 5. Releasing the child stops that daemon only: the connection and the card stay.
        router.releaseChild(sessionId: sessionID)
        try await waitUntil("the child process is gone", timeout: 30) { !HostIntegrationSupport.isAlive(childPid) }
        // The Host says what still runs: the app keeps no list of children.
        var stillListed = try await hostClient.listPickleDaemons().children
        for _ in 0..<100 where !stillListed.isEmpty {
            try await Task.sleep(nanoseconds: 100_000_000)
            stillListed = try await hostClient.listPickleDaemons().children
        }
        #expect(stillListed.isEmpty, "the Host lists no child after the release")
        #expect(HostIntegrationSupport.isAlive(primaryPid))
        #expect(viewModel.sessions.contains { $0.id == sessionID } || viewModel.archivedSessions.contains { $0.id == sessionID })

        // 5b. A read mark goes to the primary, which holds the released Pickle's write lease again: no child starts for it.
        let readMark = try await router.sendAwaitingError(
            PickyCommandEnvelope(type: .markSessionRead, sessionId: sessionID),
            timeout: 30,
            requireAcknowledgement: true
        )
        #expect(readMark == nil)
        #expect(try await hostClient.listPickleDaemons().children.isEmpty, "a read mark starts no child")
        #expect(HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot)?.children[sessionID] == nil)

        // 6. A follow-up for the released Pickle: the Host starts its child again, a new process under generation 2,
        // without the app asking, and that child answers. The mock runtime cannot resume a saved Pi session, so its
        // answer is a refusal; only a daemon that holds the session gives it (the primary would say "Unknown session").
        let reply = try await router.sendAwaitingError(
            PickyCommandEnvelope(type: .followUp, sessionId: sessionID, text: "are you back?"),
            timeout: 90,
            requireAcknowledgement: true
        )
        #expect(reply?.code == "runtimeUnavailable")
        let respawned = try await hostClient.listPickleDaemons()
        #expect(respawned.children.map(\.sessionId) == [sessionID])
        #expect(respawned.children.map(\.generation) == [2])
        let respawnedProcesses = try #require(HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot))
        recorded = respawnedProcesses
        let secondChildPid = try #require(respawnedProcesses.children[sessionID])
        #expect(secondChildPid != childPid)
        #expect(HostIntegrationSupport.isAlive(secondChildPid))

        // 7. Releasing that child through the app ends it too: the Host started it, and the app asks the Host.
        router.releaseChild(sessionId: sessionID)
        try await waitUntil("the respawned child process is gone", timeout: 30) { !HostIntegrationSupport.isAlive(secondChildPid) }
        #expect(HostIntegrationSupport.isAlive(primaryPid))

        // 7b. Deleting the archived Pickle removes its folder (the primary holds the lease again) and starts no child.
        let archiveReply = try await router.sendAwaitingError(
            PickyCommandEnvelope(type: .setSessionArchived, sessionId: sessionID, archived: true),
            timeout: 30,
            requireAcknowledgement: true
        )
        #expect(archiveReply == nil)
        let sessionFolder = appSupportRoot.appendingPathComponent("sessions/\(sessionID)", isDirectory: true)
        #expect(FileManager.default.fileExists(atPath: sessionFolder.path))
        let deleteReply = try await router.sendAwaitingError(
            PickyCommandEnvelope(type: .deleteSession, sessionId: sessionID),
            timeout: 30,
            requireAcknowledgement: true
        )
        #expect(deleteReply == nil)
        #expect(!FileManager.default.fileExists(atPath: sessionFolder.path), "the deleted Pickle's folder is gone")
        #expect(try await hostClient.listPickleDaemons().children.isEmpty, "a deletion starts no child")

        // 7c. A follow-up to the Pickle the earlier run left behind: the Host lends the lease, starts a child for it
        // (generation 1), and that child answers; the primary only remembered it.
        let earlierReply = try await router.sendAwaitingError(
            PickyCommandEnvelope(type: .followUp, sessionId: earlierRunID, text: "pick up where you left off"),
            timeout: 90,
            requireAcknowledgement: true
        )
        #expect(earlierReply?.code == "runtimeUnavailable")
        let earlierChildren = try await hostClient.listPickleDaemons().children
        #expect(earlierChildren.map(\.sessionId) == [earlierRunID])
        #expect(earlierChildren.map(\.generation) == [1])
        let earlierProcesses = try #require(HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot))
        recorded = earlierProcesses
        let earlierChildPid = try #require(earlierProcesses.children[earlierRunID])
        #expect(HostIntegrationSupport.isAlive(earlierChildPid))

        // 8. Stopping the launcher stops the Host and everything it started, inside the app's 2 s.
        viewModel.stop()
        let stoppedAt = Date()
        launcher.stopAndWaitForExit()
        let elapsed = Date().timeIntervalSince(stoppedAt)
        #expect(elapsed < 2.5, "stopping took \(elapsed)s")
        try await waitUntil("every process of the test is gone", timeout: 5) {
            !HostIntegrationSupport.isAlive(processes.host)
                && !HostIntegrationSupport.isAlive(primaryPid)
                && !HostIntegrationSupport.isAlive(childPid)
                && !HostIntegrationSupport.isAlive(secondChildPid)
                && !HostIntegrationSupport.isAlive(earlierChildPid)
        }
        #expect(!HostIntegrationSupport.portAcceptsConnections(primaryPort))
        #expect(!HostIntegrationSupport.portAcceptsConnections(configuredPort))
        #expect(launcher.hostEndpoint == nil)
    }
}
