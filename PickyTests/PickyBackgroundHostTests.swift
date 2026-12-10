//
//  PickyBackgroundHostTests.swift
//  PickyTests
//
//  The app's background Host mode (docs/host-background-mode.md, U2): which mode a launch uses, the files it reads, and the
//  launcher attaching to, replacing, starting, and re-finding a Host. The Host, its process, and its `hostStatus` answers are
//  fakes here; nothing is started and no port is bound.
//

import Combine
import Darwin
import Foundation
import Testing
@testable import Picky

// MARK: - Fakes

/// The Mac's processes, as far as the connector can see them.
private final class FakeProcesses: PickyProcessProbing {
    var alive: Set<Int32> = []
    private(set) var signals: [(pid: Int32, signal: Int32)] = []
    /// Processes that end when they receive SIGTERM.
    var endOnTerm = true

    /// Alive processes that are something else than a Host (a pid a crashed Host left, used by another program now).
    var notHosts: Set<Int32> = []

    /// What `proc_pidpath` answers, for the Hosts a test places on the runtime copy or the bundle.
    var executables: [Int32: String] = [:]
    func executablePath(pid: Int32) -> String? { executables[pid] }

    func isAlive(pid: Int32) -> Bool { alive.contains(pid) }
    func isHostProcess(pid: Int32) -> Bool { alive.contains(pid) && !notHosts.contains(pid) }
    func signal(pid: Int32, _ signal: Int32) {
        signals.append((pid, signal))
        if signal == SIGKILL || (signal == SIGTERM && endOnTerm) { alive.remove(pid) }
    }
    private(set) var groupSignals: [(group: Int32, signal: Int32)] = []
    func signal(processGroup: Int32, _ signal: Int32) {
        groupSignals.append((processGroup, signal))
        if signal == SIGKILL || (signal == SIGTERM && endOnTerm) { alive.remove(processGroup) }
    }
}

/// Answers `hostStatus` for the Hosts the test put in `statuses`, keyed by port; `stop` ends that Host's process.
private final class FakeLifecycleQuerier: PickyHostLifecycleQuerying {
    var statuses: [Int: PickyHostStatusEvent] = [:]
    private(set) var stopRequests: [Int] = []
    private(set) var tokens: [String] = []
    var onStop: ((Int) -> Void)?

    func status(endpoint: PickyHostEndpoint, token: String) async throws -> PickyHostStatusEvent {
        tokens.append(token)
        guard let status = statuses[endpoint.port] else { throw PickyHostClientError.notConnected("no Host on \(endpoint.port)") }
        return status
    }

    private(set) var stopRunIds: [String?] = []
    func stop(endpoint: PickyHostEndpoint, token: String, runId: String?) async throws {
        stopRunIds.append(runId)
        tokens.append(token)
        stopRequests.append(endpoint.port)
        onStop?(endpoint.port)
    }
}

/// Records every start; `onSpawn` plays the Host that starts (writes its connection file, answers its status).
private final class FakeSpawner: PickyDetachedHostSpawning {
    struct Spawn { var executableURL: URL; var arguments: [String]; var environment: [String: String] }
    private(set) var spawns: [Spawn] = []
    var nextPid: Int32 = 7000
    var onSpawn: ((Int32, @escaping @Sendable (Int32) -> Void) -> Void)?

    func spawn(
        executableURL: URL, arguments: [String], environment: [String: String], workingDirectory: URL,
        standardOutput: URL?, standardError: URL?, onExit: @escaping @Sendable (Int32) -> Void
    ) throws -> Int32 {
        spawns.append(Spawn(executableURL: executableURL, arguments: arguments, environment: environment))
        nextPid += 1
        onSpawn?(nextPid, onExit)
        return nextPid
    }
}

private final class UnusedRunner: PickyProcessRunning {
    var terminationHandler: ((Int32) -> Void)?
    private(set) var launches = 0
    private(set) var terminations = 0
    func launch(configuration: PickyAgentDaemonConfiguration, stdout: @escaping (Data) -> Void, stderr: @escaping (Data) -> Void) throws {
        launches += 1
        self.stderr = stderr
    }
    private var stderr: ((Data) -> Void)?
    func terminate() { terminations += 1 }
    func exit(code: Int32) { terminationHandler?(code) }
    func emitStderr(_ text: String) { stderr?(Data(text.utf8)) }
}

private struct NodeOnPath: PickyExecutableChecking {
    func executableExists(named name: String, environment: [String: String]) -> Bool { true }
    func executablePath(named name: String, environment: [String: String]) -> String? { "/fake/bin/\(name)" }
}

// MARK: - Fixtures

private struct BackgroundFixture {
    let root: URL
    let agentd: URL
    let token = "host-token-1"
    let appBuild = "0.30.0+aaa"

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-bg-host-\(UUID().uuidString)", isDirectory: true)
        agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try FileManager.default.createDirectory(at: agentd, withIntermediateDirectories: true)
        try "{}".write(to: agentd.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)
    }

    var configuration: PickyAgentDaemonConfiguration {
        var configuration = PickyAgentDaemonConfiguration(
            port: 19100,
            token: token,
            appSupportRoot: root,
            defaultCwd: "/tmp",
            runtime: "mock",
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/host/index.js"]
        )
        configuration.hostLifetime = .background
        configuration.expectedHostBuildId = appBuild
        configuration.baseEnvironment = ["PATH": "/usr/bin", "HOME": NSHomeDirectory(), "PICKY_AGENTD_PARENT_PID": "1"]
        return configuration
    }

    /// What a Host writes once it listens.
    func writeRecord(pid: Int32, port: Int, token: String? = nil, build: String? = nil, lifetime: String = "background", mode: Int = 0o600) throws {
        let url = PickyHostConnectionRecord.url(appSupportRoot: root)
        let json = #"{"protocolVersion":"x","url":"ws://127.0.0.1:\#(port)","token":"\#(token ?? self.token)","port":\#(port),"pid":\#(pid),"hostBuildId":"\#(build ?? appBuild)","hostLifetime":"\#(lifetime)","hostRunId":"run-\#(pid)"}"#
        try json.write(to: url, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
    }

    func removeRecord() {
        try? FileManager.default.removeItem(at: PickyHostConnectionRecord.url(appSupportRoot: root))
    }

    func status(pid: Int32, build: String? = nil, lifetime: PickyHostLifetime = .background) -> PickyHostStatusEvent {
        PickyHostStatusEvent(commandId: "c", buildId: build ?? appBuild, lifetime: lifetime, pid: Int(pid), runId: "run-\(pid)")
    }
}

@MainActor
private func waitUntil(timeout: TimeInterval = 3, _ predicate: @escaping @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting")
}

@MainActor
private struct Harness {
    let fixture: BackgroundFixture
    let processes = FakeProcesses()
    let querier = FakeLifecycleQuerier()
    let spawner = FakeSpawner()
    let runner = UnusedRunner()
    let port = PortState()
    let launcher: PickyAgentDaemonLauncher

    final class PortState { var inUse = false }

    init(fixture: BackgroundFixture, maxRestartAttempts: Int = 5, handoverHost: ((PickyHostConnectionRecord, String) -> PickyHostHandoverControlling)? = nil) {
        self.fixture = fixture
        var timing = PickyBackgroundHostConnector.Timing()
        timing.readinessTimeout = 1
        timing.readinessPollInterval = 0.01
        timing.stopGrace = 0.3
        timing.killGrace = 0.1
        timing.exitPollInterval = 0.01
        timing.watchInterval = 0.01
        timing.holderGrace = 0.05
        timing.launchAgentHolderGrace = 0.05
        timing.launchAgentRespawnWait = 0.3
        let port = port
        let connector = PickyBackgroundHostConnector(
            appSupportRoot: fixture.root,
            token: fixture.token,
            appBuildId: fixture.appBuild,
            hostPort: 19100,
            portIsInUse: { _ in port.inUse },
            querier: querier,
            spawner: spawner,
            processes: processes,
            timing: timing,
            sleep: { delay in try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
        )
        launcher = PickyAgentDaemonLauncher(
            configuration: fixture.configuration,
            runner: runner,
            logDirectory: fixture.root.appendingPathComponent("Logs"),
            executableChecker: NodeOnPath(),
            maxRestartAttempts: maxRestartAttempts,
            restartSleep: { _ in try? await Task.sleep(nanoseconds: 5_000_000) },
            backgroundConnector: connector,
            processProbe: processes,
            otherHostSettle: 0.2,
            handoverHost: handoverHost
        )
    }

    /// The next start plays a Host that comes up on `port` and runs `build`.
    func hostStarts(port: Int, build: String? = nil) {
        let fixture = fixture
        spawner.onSpawn = { [processes, querier] pid, _ in
            processes.alive.insert(pid)
            querier.statuses[port] = fixture.status(pid: pid, build: build)
            try? fixture.writeRecord(pid: pid, port: port, build: build)
        }
    }
}

// MARK: - Mode and files

struct PickyHostLifetimeModeTests {
    @Test func theEnvironmentSwitchDecidesOverTheSetting() {
        let on = PickyBackgroundHostSettings(enabled: true)
        let off = PickyBackgroundHostSettings(enabled: false)
        #expect(PickyHostLifetimeMode.resolve(environment: [:], settings: off, availability: .available, agentStatus: .enabled, isRunningUnitTests: false) == .appChild)
        #expect(PickyHostLifetimeMode.resolve(environment: [:], settings: on, availability: .available, agentStatus: .enabled, isRunningUnitTests: false) == .background)
        #expect(PickyHostLifetimeMode.resolve(environment: ["PICKY_BACKGROUND_HOST": "1"], settings: off, availability: .available, agentStatus: .enabled, isRunningUnitTests: false) == .background)
        #expect(PickyHostLifetimeMode.resolve(environment: ["PICKY_BACKGROUND_HOST": "0"], settings: on, availability: .available, agentStatus: .enabled, isRunningUnitTests: false) == .appChild)
        // The unit test host never leaves a Host running, whatever the switches say.
        #expect(PickyHostLifetimeMode.resolve(environment: ["PICKY_BACKGROUND_HOST": "1"], settings: on, availability: .available, agentStatus: .enabled, isRunningUnitTests: true) == .appChild)
    }

    /// D6: a user who never chose follows the default, which is on, including settings written before the default changed; a
    /// user who turned it off stays off across a save and a load.
    @Test func theSettingIsOnUntilTheUserTurnsItOffAndRoundTrips() throws {
        let older = try JSONDecoder().decode(PickySettings.self, from: Data("{}".utf8))
        #expect(older.backgroundHost.enabled)
        let unmarked = try JSONDecoder().decode(PickySettings.self, from: Data(#"{"backgroundHost":{"enabled":false}}"#.utf8))
        #expect(unmarked.backgroundHost.enabled)

        var settings = older
        settings.backgroundHost.enabled = false
        let data = try JSONEncoder().encode(settings)
        let object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect((object["backgroundHost"] as? [String: Any])?["enabled"] as? Bool == false)
        #expect((object["backgroundHost"] as? [String: Any])?["userChose"] as? Bool == true)
        #expect(try JSONDecoder().decode(PickySettings.self, from: data).backgroundHost.enabled == false)
    }

    /// The default is on, but only an installed release build acts on it; the unit test host never does.
    @Test func theDefaultStartsABackgroundHostOnlyInAnAvailableBuild() {
        let untouched = PickyBackgroundHostSettings.defaults
        #expect(PickyHostLifetimeMode.resolve(environment: [:], settings: untouched, availability: .available, agentStatus: .notRegistered, isRunningUnitTests: false) == .background)
        #expect(PickyHostLifetimeMode.resolve(environment: [:], settings: untouched, availability: .developmentBuild, agentStatus: .notRegistered, isRunningUnitTests: false) == .appChild)
        #expect(PickyHostLifetimeMode.resolve(environment: [:], settings: untouched, availability: .available, agentStatus: .notRegistered, isRunningUnitTests: true) == .appChild)
    }

    @Test func aBackgroundHostIsStartedWithoutTheAppsPidAndWithItsLifetime() throws {
        let fixture = try BackgroundFixture()
        let background = fixture.configuration.environment
        #expect(background["PICKY_HOST_LIFETIME"] == "background")
        #expect(background["PICKY_AGENTD_PARENT_PID"] == nil)
        #expect(background["PICKY_AGENTD_TOKEN"] == fixture.token)

        var appChild = fixture.configuration
        appChild.hostLifetime = .appChild
        #expect(appChild.environment["PICKY_HOST_LIFETIME"] == "app")
        #expect(appChild.environment["PICKY_AGENTD_PARENT_PID"] == String(ProcessInfo.processInfo.processIdentifier))
    }

    @Test func theHostTokenIsCreatedOncePrivatelyAndThenKept() throws {
        let fixture = try BackgroundFixture()
        let made = String(repeating: "a", count: 43)
        let first = try #require(PickyHostTokenFile.readOrCreate(appSupportRoot: fixture.root, makeToken: { made }))
        #expect(first == made)
        let url = PickyHostTokenFile.url(appSupportRoot: fixture.root)
        let mode = try #require(try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)
        #expect(mode.intValue & 0o777 == 0o600)
        #expect(PickyHostTokenFile.readOrCreate(appSupportRoot: fixture.root, makeToken: { "b" + made }) == made)
    }

    /// A value the Host would replace is replaced here too, so the app and the Host it starts hold the same token.
    @Test func aTokenTheHostWouldNotUseIsReplaced() throws {
        let fixture = try BackgroundFixture()
        let url = PickyHostTokenFile.url(appSupportRoot: fixture.root)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "short\n".write(to: url, atomically: true, encoding: .utf8)
        let token = try #require(PickyHostTokenFile.readOrCreate(appSupportRoot: fixture.root))
        #expect(PickyHostTokenFile.isUsable(token))
        #expect(token.count >= 43)
        #expect(try String(contentsOf: url, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines) == token)
    }

    @Test func theBackgroundConfigurationUsesTheHostsTokenForEveryClient() throws {
        let fixture = try BackgroundFixture()
        try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("Host"), withIntermediateDirectories: true)
        try "kept-token-0123456789-0123456789-0123\n".write(to: PickyHostTokenFile.url(appSupportRoot: fixture.root), atomically: true, encoding: .utf8)
        var base = fixture.configuration
        base.hostLifetime = .appChild
        base.token = "per-run"

        let background = base.applyingHostLifetime(.background, environment: [:], bundleResourceURL: nil)
        #expect(background.hostLifetime == .background)
        #expect(background.token == "kept-token-0123456789-0123456789-0123")
        #expect(base.applyingHostLifetime(.appChild, environment: [:], bundleResourceURL: nil) == base)
    }

    @Test func theExpectedBuildIsTheOneOfTheHostTheAppWouldStart() throws {
        let fixture = try BackgroundFixture()
        let dist = fixture.agentd.appendingPathComponent("dist", isDirectory: true)
        try FileManager.default.createDirectory(at: dist, withIntermediateDirectories: true)
        try #"{"buildId":"0.30.0+bbb"}"#.write(to: dist.appendingPathComponent("build-info.json"), atomically: true, encoding: .utf8)

        #expect(PickyHostBuildIdentity.expected(location: .bundled(fixture.agentd), infoPlistBuildId: "0.30.0+aaa") == "0.30.0+aaa")
        #expect(PickyHostBuildIdentity.expected(location: .bundled(fixture.agentd), infoPlistBuildId: nil) == "0.30.0+bbb")
        // PICKY_AGENTD_ROOT names another agentd: its build, not the app's.
        #expect(PickyHostBuildIdentity.expected(location: .externalCompiled(fixture.agentd), infoPlistBuildId: "0.30.0+aaa") == "0.30.0+bbb")
        #expect(PickyHostBuildIdentity.expected(location: .externalSource(fixture.agentd), infoPlistBuildId: "0.30.0+aaa") == "dev")
    }

    @Test func buildsMatchExactlyAndDevelopmentRunsMatchEachOther() {
        #expect(PickyHostBuildIdentity.matches(appBuildId: "0.30.0+aaa", hostBuildId: "0.30.0+aaa"))
        #expect(!PickyHostBuildIdentity.matches(appBuildId: "0.30.0+aaa", hostBuildId: "0.30.0+aab"))
        #expect(!PickyHostBuildIdentity.matches(appBuildId: "0.30.0+aaa", hostBuildId: "dev-123"))
        #expect(PickyHostBuildIdentity.matches(appBuildId: "dev", hostBuildId: "dev-123"))
    }

    @Test func aConnectionFileOthersCanReadIsNotTrusted() throws {
        let fixture = try BackgroundFixture()
        #expect(PickyHostConnectionRecordReader.read(appSupportRoot: fixture.root) == .failure(.missing))
        try fixture.writeRecord(pid: 42, port: 19100, mode: 0o644)
        #expect(PickyHostConnectionRecordReader.read(appSupportRoot: fixture.root) == .failure(.insecurePermissions))
        try fixture.writeRecord(pid: 42, port: 19100)
        #expect(PickyHostConnectionRecordReader.read(appSupportRoot: fixture.root) == .success(PickyHostConnectionRecord(
            token: fixture.token, port: 19100, pid: 42, hostBuildId: fixture.appBuild, hostLifetime: "background", hostRunId: "run-42"
        )))
    }

    @Test func theDecisionFollowsTheFileTheProcessTheTokenAndTheBuild() {
        let record = PickyHostConnectionRecord(token: "t", port: 1, pid: 9)
        let same = PickyHostStatusEvent(commandId: "c", buildId: "b1", lifetime: .background, pid: 9, runId: "r")
        func decide(_ record: PickyHostConnectionRecord?, alive: Bool = true, token: String = "t", status: PickyHostStatusEvent?) -> PickyBackgroundHostDecision {
            PickyBackgroundHostDecision.decide(record: record, processAlive: alive, appToken: token, status: status, appBuildId: "b1")
        }
        #expect(decide(nil, status: nil) == .launch)
        #expect(decide(record, alive: false, status: same) == .launch)
        #expect(decide(record, status: same) == .attach)
        #expect(decide(record, token: "other", status: nil) == .otherPickysHost)
        #expect(decide(record, status: nil) == .launch)
        var other = same
        other.buildId = "b2"
        #expect(decide(record, status: other) == .replace(.otherBuild("b2")))
        var appOwned = same
        appOwned.lifetime = .app
        #expect(decide(record, status: appOwned) == .replace(.notBackground))
    }
}

// MARK: - Launcher in background mode

@MainActor
struct PickyBackgroundHostLauncherTests {
    @Test func attachesToARunningHostOfTheSameBuildAndLeavesItRunningWhenStopped() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        harness.querier.statuses[19100] = fixture.status(pid: 501)

        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.launcher.hostEndpoint == PickyHostEndpoint(port: 19100))
        #expect(harness.spawner.spawns.isEmpty)
        #expect(harness.runner.launches == 0)
        #expect(Set(harness.querier.tokens) == [fixture.token])

        // App quit: the Host keeps running and is neither asked nor signalled to stop.
        harness.launcher.stopAndWaitForExit()
        #expect(harness.launcher.state == .stopped)
        #expect(harness.launcher.hostEndpoint == nil)
        #expect(harness.querier.stopRequests.isEmpty)
        #expect(harness.processes.signals.isEmpty)
        #expect(harness.processes.alive == [501])
        #expect(harness.runner.terminations == 0)
        // The app no longer writes the daemon logs: the Host does.
        #expect(!FileManager.default.fileExists(atPath: fixture.root.appendingPathComponent("Logs/agentd.stdout.log").path))
    }

    @Test func startsADetachedHostWhenNoneRunsAndAttachesOnceItAnswers() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        harness.hostStarts(port: 19100)

        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        let spawn = try #require(harness.spawner.spawns.first)
        #expect(harness.spawner.spawns.count == 1)
        #expect(spawn.arguments == ["node", "dist/host/index.js"])
        #expect(spawn.environment["PICKY_HOST_LIFETIME"] == "background")
        #expect(spawn.environment["PICKY_AGENTD_PARENT_PID"] == nil)
        #expect(harness.launcher.hostEndpoint == PickyHostEndpoint(port: 19100))
    }

    @Test func aStaleFileOfAHostThatIsGoneStartsANewHost() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 499, port: 19100)
        harness.hostStarts(port: 19101)

        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.spawner.spawns.count == 1)
        #expect(harness.launcher.hostEndpoint == PickyHostEndpoint(port: 19101))
    }

    @Test func aHostOfAnotherBuildIsStoppedAndReplaced() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 600, port: 19100, build: "0.29.0+old")
        harness.processes.alive = [600]
        harness.querier.statuses[19100] = fixture.status(pid: 600, build: "0.29.0+old")
        harness.querier.onStop = { [processes = harness.processes, querier = harness.querier] port in
            processes.alive.remove(600)
            querier.statuses[port] = nil
            fixture.removeRecord()
        }
        harness.hostStarts(port: 19100)

        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.querier.stopRequests == [19100])
        // Meant for the run the file named, so a Host that restarted meanwhile is not stopped by it.
        #expect(harness.querier.stopRunIds == ["run-600"])
        #expect(harness.spawner.spawns.count == 1)
        let attachedPid = try #require(PickyHostConnectionRecordReader.read(appSupportRoot: fixture.root).get().pid)
        #expect(attachedPid != 600)
        #expect(harness.processes.signals.isEmpty, "a Host that stops when asked is not signalled")
    }

    @Test func aHostThatIsGoneIsLookedForAgainAndReplaced() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        harness.querier.statuses[19100] = fixture.status(pid: 501)
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }

        var states: [PickyDaemonLifecycleState] = []
        let observation = harness.launcher.$state.sink { states.append($0) }
        defer { observation.cancel() }
        // The Host crashes and leaves its file behind.
        harness.hostStarts(port: 19102)
        harness.processes.alive.remove(501)

        try await waitUntil { harness.launcher.state == .running && harness.launcher.hostEndpoint?.port == 19102 }
        #expect(harness.spawner.spawns.count == 1)
        #expect(states.contains(.crashed(exitCode: -1)))
        #expect(states.contains { if case .restarting = $0 { true } else { false } })
    }

    @Test func aHostThatKeepsEndingBeforeItIsReadyEndsInAFailureTheHealthPanelShows() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture, maxRestartAttempts: 2)
        harness.spawner.onSpawn = { _, onExit in onExit(1) }

        harness.launcher.start()
        try await waitUntil {
            if case .failedToStart = harness.launcher.state { true } else { false }
        }
        #expect(harness.spawner.spawns.count == 3)
        #expect(harness.launcher.terminalFailure?.cause == .repeatedCrash)
        #expect(harness.launcher.terminalFailure?.lastExitCode == 1)
    }

    @Test func aNodeTooOldIsReadFromTheLogTheHostWrites() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        let logs = fixture.root.appendingPathComponent("Logs", isDirectory: true)
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        let stderrLog = logs.appendingPathComponent("agentd.stderr.log")
        // An earlier run's line must not decide this one.
        try "old PICKY_UNSUPPORTED_NODE:v18.0.0:required=22.19.0\n".write(to: stderrLog, atomically: true, encoding: .utf8)
        var spawned = 0
        harness.spawner.onSpawn = { _, onExit in
            spawned += 1
            if spawned == 2, let handle = try? FileHandle(forWritingTo: stderrLog) {
                handle.seekToEndOfFile()
                handle.write(Data("PICKY_UNSUPPORTED_NODE:v20.1.0:required=22.19.0\n".utf8))
                try? handle.close()
            }
            onExit(1)
        }

        harness.launcher.start()
        try await waitUntil {
            if case .failedToStart = harness.launcher.state { true } else { false }
        }
        #expect(spawned == 2)
        #expect(harness.launcher.terminalFailure?.cause == .nodeUnsupported)
        #expect(harness.launcher.terminalFailure?.message.contains("v20.1.0") == true)
    }

    /// Another Picky's own Host (another token, a development build's child, for example) is never stopped by this app.
    @Test func anotherPickysHostIsLeftRunningAndShownToTheUser() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 900, port: 19100, token: "their-per-run-token", build: "dev", lifetime: "app")
        harness.processes.alive = [900]

        harness.launcher.start()
        try await waitUntil { harness.launcher.state.isFailedToStart }
        #expect(harness.launcher.terminalFailure?.cause == .otherHostRunning)
        #expect(harness.launcher.terminalFailure?.otherHost?.lifetime == "app")
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(harness.processes.signals.isEmpty)
        #expect(harness.querier.stopRequests.isEmpty)
        #expect(harness.spawner.spawns.isEmpty)
        let presentation = try #require(PickyDaemonHealthPresentation.make(
            state: harness.launcher.state, terminalFailure: harness.launcher.terminalFailure, nodeSource: .bundled
        ))
        // That Host ends with its app: quitting that app, then trying again, is the way out.
        #expect(presentation.primaryAction == .retry)
        #expect(!presentation.allActions.contains(.stopOtherHostAndStart))
    }

    /// A crashed Host's file whose pid another program uses now holds nothing, and that program is not signalled.
    @Test func aFileWhosePidIsNoHostNowIsTreatedAsNoHost() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 901, port: 19100, token: "stale-token", lifetime: "app")
        harness.processes.alive = [901]
        harness.processes.notHosts = [901]
        harness.hostStarts(port: 19101)

        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.launcher.hostEndpoint == PickyHostEndpoint(port: 19101))
        #expect(harness.processes.signals.isEmpty)
        #expect(harness.processes.alive.contains(901))
    }

    /// Quitting while another build's Host is being replaced: that Host was asked to stop and finishes its own shutdown,
    /// stopping its daemons, instead of being killed in the middle of it.
    @Test func quittingDuringAReplacementDoesNotKillTheOldHost() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 600, port: 19100, build: "0.29.0+old")
        harness.processes.alive = [600]
        harness.processes.endOnTerm = false
        harness.querier.statuses[19100] = fixture.status(pid: 600, build: "0.29.0+old")

        harness.launcher.start()
        try await waitUntil { harness.querier.stopRequests == [19100] }
        harness.launcher.stopAndWaitForExit()
        try await Task.sleep(nanoseconds: 600_000_000)
        #expect(harness.processes.signals.isEmpty)
        #expect(harness.spawner.spawns.isEmpty)
    }

    @Test func beforeAnUpdateTheAttachedHostIsStopped() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        harness.querier.statuses[19100] = fixture.status(pid: 501)
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }

        harness.launcher.stopHostAndWaitForExit()
        #expect(harness.processes.signals.map(\.signal) == [SIGTERM])
        #expect(harness.processes.alive.isEmpty)
        #expect(harness.launcher.state == .stopped)
        // Stopped on purpose: nothing starts it again.
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(harness.spawner.spawns.isEmpty)
    }
}

// MARK: - Detached start

/// The one real process here: what the detached start promises the Host (its own session, the environment it was given,
/// no descriptor of the app's) and that its exit is reported.
struct PickyDetachedHostSpawnerTests {
    @Test func theHostRunsInItsOwnSessionWithTheGivenEnvironmentAndItsExitIsReported() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picky-detached-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let output = folder.appendingPathComponent("out.txt")
        let exitCodes = AsyncStream<Int32>.makeStream()

        let pid = try PickyPosixDetachedHostSpawner().spawn(
            executableURL: URL(fileURLWithPath: "/bin/sh"),
            arguments: ["-c", #"echo "$(ps -o sess= -p $$) $(ps -o pgid= -p $$) $PICKY_HOST_LIFETIME $(pwd -P)" > out.txt; echo noise; echo PICKY_UNSUPPORTED_NODE:v20 >&2; exit 7"#],
            environment: ["PICKY_HOST_LIFETIME": "background", "PATH": "/usr/bin:/bin"],
            workingDirectory: folder,
            standardOutput: folder.appendingPathComponent("Logs/agentd.stdout.log"),
            standardError: folder.appendingPathComponent("Logs/agentd.stderr.log"),
            onExit: { code in exitCodes.continuation.yield(code) }
        )
        var iterator = exitCodes.stream.makeAsyncIterator()
        let code = await iterator.next()
        #expect(code == 7)

        let fields = try String(contentsOf: output, encoding: .utf8).split(separator: " ").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        #expect(fields.count == 4)
        // A new session led by the process itself: its process group is its own pid, not the test's.
        #expect(fields[1] == String(pid))
        #expect(Int32(fields[1]) != getpgrp())
        #expect(fields[2] == "background")
        #expect(fields[3].hasSuffix("/" + folder.lastPathComponent))
        // What the Host prints before it opens its own logs (a Node too old) lands in them, appended.
        #expect(try String(contentsOf: folder.appendingPathComponent("Logs/agentd.stdout.log"), encoding: .utf8) == "noise\n")
        #expect(try String(contentsOf: folder.appendingPathComponent("Logs/agentd.stderr.log"), encoding: .utf8) == "PICKY_UNSUPPORTED_NODE:v20\n")
    }
}

// MARK: - App-child mode next to another Picky's background Host

@MainActor
struct PickyAppChildNextToBackgroundHostTests {
    @MainActor
    private struct ChildHarness {
        let fixture: BackgroundFixture
        let processes = FakeProcesses()
        let querier = FakeLifecycleQuerier()
        let runner = UnusedRunner()
        let launcher: PickyAgentDaemonLauncher

        init(fixture: BackgroundFixture) {
            self.fixture = fixture
            var configuration = fixture.configuration
            configuration.hostLifetime = .appChild
            configuration.token = "per-run-token"
            var timing = PickyBackgroundHostConnector.Timing()
            timing.stopGrace = 0.3
            timing.killGrace = 0.1
            timing.exitPollInterval = 0.01
            launcher = PickyAgentDaemonLauncher(
                configuration: configuration,
                runner: runner,
                logDirectory: fixture.root.appendingPathComponent("Logs"),
                executableChecker: NodeOnPath(),
                restartSleep: { _ in try? await Task.sleep(nanoseconds: 5_000_000) },
                processProbe: processes,
                hostLifecycleQuerier: querier,
                hostStopTiming: timing,
                otherHostSettle: 0.2
            )
        }
    }

    @Test func anotherPickysBackgroundHostIsNeverStoppedWithoutTheUser() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        try fixture.writeRecord(pid: 800, port: 19100, build: "0.31.0+release")
        harness.processes.alive = [800]

        harness.launcher.start()
        #expect(harness.launcher.state.isFailedToStart)
        #expect(harness.launcher.terminalFailure?.cause == .otherHostRunning)
        #expect(harness.launcher.terminalFailure?.otherHost?.buildId == "0.31.0+release")
        #expect(harness.runner.launches == 0)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(harness.querier.stopRequests.isEmpty)
        #expect(harness.processes.signals.isEmpty)

        let presentation = try #require(PickyDaemonHealthPresentation.make(
            state: harness.launcher.state, terminalFailure: harness.launcher.terminalFailure, nodeSource: .bundled
        ))
        #expect(presentation.primaryAction == .stopOtherHostAndStart)
    }

    @Test func theUsersConfirmedStopEndsThatHostAndStartsThisAppsOwn() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        try fixture.writeRecord(pid: 800, port: 19100, build: "0.31.0+release")
        harness.processes.alive = [800]
        harness.querier.onStop = { [processes = harness.processes] _ in
            processes.alive.remove(800)
            fixture.removeRecord()
        }
        harness.launcher.start()
        #expect(harness.launcher.terminalFailure?.cause == .otherHostRunning)

        harness.launcher.stopOtherHostAndStart()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.querier.stopRequests == [19100])
        // The other Host is asked with its own token, not this run's.
        #expect(harness.querier.tokens == [fixture.token])
        #expect(harness.runner.launches == 1)
    }

    @Test func aHostThatExitsBecauseTheFolderIsTakenIsNotRestarted() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.launcher.start()
        #expect(harness.launcher.state == .running)

        // Another Host came up between the check and this Host's start.
        try fixture.writeRecord(pid: 801, port: 19100)
        harness.processes.alive = [801]
        harness.runner.exit(code: PickyAppChildHostGuard.supportFolderBusyExitCode)
        try await waitUntil { harness.launcher.state.isFailedToStart }
        #expect(harness.launcher.terminalFailure?.cause == .otherHostRunning)
        #expect(harness.launcher.terminalFailure?.otherHost?.pid == 801)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(harness.runner.launches == 1)
    }
}

extension PickyAppChildNextToBackgroundHostTests {
    @Test func aFileLeftByACrashedHostDoesNotKeepThisAppsHostFromStarting() throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        try fixture.writeRecord(pid: 802, port: 19100)
        harness.processes.alive = [802]
        harness.processes.notHosts = [802]

        harness.launcher.start()
        #expect(harness.launcher.state == .running)
        #expect(harness.runner.launches == 1)
    }

    /// Two apps that both start their own Host: the other one's ends with that app, so it is not offered to be stopped.
    @Test func anotherAppsOwnHostIsNamedFromTheMarkerAndNotOfferedToBeStopped() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.processes.alive = [4321]
        harness.launcher.start()
        harness.runner.emitStderr(#"picky-host-already-running {"pid":4321,"lifetime":"app"}"# + "\n")
        try await Task.sleep(nanoseconds: 50_000_000)
        harness.runner.exit(code: PickyAppChildHostGuard.supportFolderBusyExitCode)
        try await waitUntil { harness.launcher.state.isFailedToStart }
        #expect(harness.launcher.terminalFailure?.otherHost == PickyHostHolder(pid: 4321, lifetime: "app"))
        let presentation = try #require(PickyDaemonHealthPresentation.make(
            state: harness.launcher.state, terminalFailure: harness.launcher.terminalFailure, nodeSource: .bundled
        ))
        #expect(presentation.primaryAction == .retry)

        harness.launcher.stopOtherHostAndStart()
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(harness.runner.launches == 1)
        #expect(harness.querier.stopRequests.isEmpty)
    }

    /// The marker line can reach the launcher after the exit; the holder it names still decides what the panel offers.
    @Test func aMarkerThatArrivesAfterTheExitStillNamesABackgroundHolder() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.launcher.start()
        harness.runner.exit(code: PickyAppChildHostGuard.supportFolderBusyExitCode)
        try await waitUntil { harness.launcher.state.isFailedToStart }
        #expect(harness.launcher.terminalFailure?.otherHost == nil)

        try fixture.writeRecord(pid: 803, port: 19100, build: "0.31.0+release")
        harness.processes.alive = [803]
        harness.runner.emitStderr(#"picky-host-already-running {"pid":803}"# + "\n")
        try await waitUntil { harness.launcher.terminalFailure?.otherHost?.isBackground == true }
        #expect(harness.launcher.terminalFailure?.otherHost == PickyHostHolder(pid: 803, lifetime: "background", buildId: "0.31.0+release"))
        let presentation = try #require(PickyDaemonHealthPresentation.make(
            state: harness.launcher.state, terminalFailure: harness.launcher.terminalFailure, nodeSource: .bundled
        ))
        #expect(presentation.primaryAction == .stopOtherHostAndStart)
    }
}

/// What an app-child launcher does when its Host ends on request (agentd `host/main.ts`): 0 for `stopHost` or a signal, 75 for
/// `retireHost now`.
extension PickyAppChildNextToBackgroundHostTests {
    @Test func aHostStoppedOnRequestIsNotStartedAgainUntilTheUserSaysSo() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.launcher.start()
        harness.runner.exit(code: 0)
        try await waitUntil { harness.launcher.state.isFailedToStart }
        #expect(harness.launcher.terminalFailure?.cause == .hostStopped)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(harness.runner.launches == 1)
        let presentation = try #require(PickyDaemonHealthPresentation.make(
            state: harness.launcher.state, terminalFailure: harness.launcher.terminalFailure, nodeSource: .bundled
        ))
        #expect(presentation.primaryAction == .retry)

        harness.launcher.retryAfterFailure()
        #expect(harness.launcher.state == .running)
        #expect(harness.runner.launches == 2)
    }

    @Test func aRetiredHostIsStartedAgainAtOnceOutsideTheBackoff() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.launcher.start()
        var states: [PickyDaemonLifecycleState] = []
        let observation = harness.launcher.$state.sink { states.append($0) }
        defer { observation.cancel() }

        harness.runner.exit(code: 75)
        try await waitUntil { harness.runner.launches == 2 }
        #expect(harness.launcher.state == .running)
        #expect(!states.contains { if case .restarting = $0 { true } else { false } })

        // A Host that keeps retiring right after it starts falls back to the ordinary backoff.
        for expected in 3...4 {
            harness.runner.exit(code: 75)
            try await waitUntil { harness.runner.launches == expected }
        }
        harness.runner.exit(code: 75)
        try await waitUntil { states.contains { if case .restarting = $0 { true } else { false } } }
    }
}

/// PR #36 review: a Host this app's previous run left (a crash, Xcode's relaunch) still holds the folder for a moment; the
/// launcher waits for it instead of reporting another Picky. A background holder is reported at once.
extension PickyAppChildNextToBackgroundHostTests {
    @Test func aHostOfThePreviousRunThatIsGoingDownIsWaitedFor() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        try fixture.writeRecord(pid: 950, port: 19100, token: "previous-run", lifetime: "app")
        harness.processes.alive = [950]

        harness.launcher.start()
        #expect(harness.runner.launches == 0)
        #expect(!harness.launcher.state.isFailedToStart)
        // It ends and takes its file with it.
        harness.processes.alive = []
        fixture.removeRecord()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.runner.launches == 1)
        #expect(harness.launcher.terminalFailure == nil)
    }

    @Test func aHostThatExitedWith73BesideOneGoingDownStartsAgain() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.launcher.start()
        harness.processes.alive = [951]
        harness.runner.emitStderr(#"picky-host-already-running {"pid":951}"# + "\n")
        try await Task.sleep(nanoseconds: 20_000_000)
        harness.runner.exit(code: PickyAppChildHostGuard.supportFolderBusyExitCode)
        try await Task.sleep(nanoseconds: 50_000_000)
        harness.processes.alive = []
        try await waitUntil { harness.runner.launches == 2 }
        #expect(!harness.launcher.state.isFailedToStart)
    }
}

extension PickyAppChildNextToBackgroundHostTests {
    /// PR #36 second review: the exit 73 reaches the launcher before the Host's marker line, and the previous run's Host it
    /// names then goes away. The launch is tried again instead of ending in "another Picky is running".
    @Test func a73ThatArrivesBeforeItsMarkerStillWaitsForTheHolder() async throws {
        let fixture = try BackgroundFixture()
        let harness = ChildHarness(fixture: fixture)
        harness.launcher.start()
        harness.processes.alive = [952]
        harness.runner.exit(code: PickyAppChildHostGuard.supportFolderBusyExitCode)
        try await Task.sleep(nanoseconds: 30_000_000)
        #expect(!harness.launcher.state.isFailedToStart)
        harness.runner.emitStderr(#"picky-host-already-running {"pid":952}"# + "\n")
        try await Task.sleep(nanoseconds: 30_000_000)
        harness.processes.alive = []
        try await waitUntil { harness.runner.launches == 2 }
        #expect(!harness.launcher.state.isFailedToStart)
    }
}

extension PickyBackgroundHostLauncherTests {
    /// PR #36 review: something that is no Host holds the port. The started Host exits 0 (as beside a running Host), and the
    /// launcher ends in the port-in-use failure rather than waiting out the readiness bound on every try.
    @Test func aPortHeldByAnotherProgramEndsInThePortFailure() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture, maxRestartAttempts: 1)
        harness.port.inUse = true
        harness.spawner.onSpawn = { _, onExit in onExit(0) }

        harness.launcher.start()
        try await waitUntil { harness.launcher.state.isFailedToStart }
        #expect(harness.launcher.terminalFailure?.cause == .portInUse)
        #expect(harness.launcher.terminalFailure?.port == 19100)
        #expect(harness.spawner.spawns.count == 2)
    }

    /// PR #36 review: an update that comes while a started Host has not written its connection file yet stops that Host too.
    @Test func anUpdateStopsAHostThatIsStillStarting() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        harness.spawner.onSpawn = { [processes = harness.processes] pid, _ in processes.alive.insert(pid) }

        harness.launcher.start()
        try await waitUntil { harness.spawner.spawns.count == 1 }
        let group = harness.spawner.nextPid
        harness.launcher.stopHostAndWaitForExit()
        #expect(harness.processes.groupSignals.map(\.group) == [group])
        #expect(harness.processes.groupSignals.first?.signal == SIGTERM)
        #expect(!harness.processes.alive.contains(group))
    }
}

struct PickyHostProcessIdentityTests {
    /// A real process whose arguments name the Host entry is a Host; the parsing of its argv is what every decision rests on.
    @Test func aProcessRunningTheHostEntryIsAHost() async throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        // `; :` keeps sh from replacing itself with sleep, so the entry stays in its argv.
        process.arguments = ["-c", "sleep 5; :", "/tmp/picky test/agentd/dist/host/index.js"]
        try process.run()
        defer { process.terminate() }
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(PickyDarwinProcessProbe().isHostProcess(pid: process.processIdentifier))
    }

    @Test func onlyTheHostEntryCountsAsAHost() throws {
        #expect(PickyDarwinProcessProbe.isHostEntry("/Applications/Picky.app/Contents/Resources/agentd/dist/host/index.js"))
        #expect(PickyDarwinProcessProbe.isHostEntry("src/host/index.ts"))
        #expect(!PickyDarwinProcessProbe.isHostEntry("/Applications/Picky.app/Contents/Resources/agentd/dist/index.js"))
        #expect(!PickyDarwinProcessProbe.isHostEntry("/tmp/host/index.json"))
        // This test process: its arguments are readable, and it is no Host.
        let arguments = try #require(PickyDarwinProcessProbe.arguments(of: getpid()))
        #expect(!arguments.isEmpty)
        #expect(!PickyDarwinProcessProbe().isHostProcess(pid: getpid()))
        #expect(!PickyDarwinProcessProbe().isHostProcess(pid: 1))
    }
}

private extension PickyDaemonLifecycleState {
    var isFailedToStart: Bool { if case .failedToStart = self { true } else { false } }
}

// MARK: - Release builds: the LaunchAgent starts the Host (U3)

@MainActor
struct PickyLaunchAgentHostLauncherTests {
    @Test func aReleaseWakesTheLaunchAgentInsteadOfStartingTheHostItself() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        var wakes = 0
        harness.launcher.useLaunchAgent { [processes = harness.processes, querier = harness.querier] in
            wakes += 1
            // launchd's Host comes up and writes its file.
            processes.alive.insert(8100)
            querier.statuses[19100] = fixture.status(pid: 8100)
            try? fixture.writeRecord(pid: 8100, port: 19100)
            return .starting
        }

        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        #expect(wakes == 1)
        #expect(harness.spawner.spawns.isEmpty)
        #expect(harness.runner.launches == 0)
        #expect(harness.launcher.hostEndpoint == PickyHostEndpoint(port: 19100))
    }

    @Test func whenLaunchdWillNotRunTheHostThisRunStartsItsOwnChild() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        var fellBack = 0
        harness.launcher.onContinueAsAppChild = { fellBack += 1 }
        harness.launcher.useLaunchAgent { .unavailable(.requiresApproval) }

        harness.launcher.start()
        try await waitUntil { harness.runner.launches == 1 }
        #expect(fellBack == 1)
        #expect(harness.spawner.spawns.isEmpty)
        #expect(harness.launcher.hostLifetime == .appChild)
        // The app's own Host ends with the app and keeps this run's token, which every client already holds.
        #expect(harness.launcher.configuration.environment["PICKY_HOST_LIFETIME"] == "app")
        #expect(harness.launcher.configuration.environment["PICKY_AGENTD_PARENT_PID"] != nil)
        #expect(harness.launcher.configuration.token == fixture.token)
    }

    @Test func aPortHeldByAnotherProgramWhileLaunchdStartsTheHostIsAPortConflict() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture, maxRestartAttempts: 0)
        harness.port.inUse = true
        // launchd's Host found the port taken and exited 0: no file, no pid file.
        harness.launcher.useLaunchAgent { .starting }

        harness.launcher.start()
        try await waitUntil { harness.launcher.terminalFailure != nil }
        #expect(harness.launcher.terminalFailure?.cause == .portInUse)
        #expect(harness.runner.launches == 0)
    }

    @Test func stoppingTheBackgroundHostLetsGoOfItFirstAndAsksTheRunItAttachedTo() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        harness.querier.statuses[19100] = fixture.status(pid: 501)
        harness.querier.onStop = { [processes = harness.processes] _ in processes.alive.remove(501) }
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }

        #expect(await harness.launcher.stopBackgroundHost())
        #expect(harness.querier.stopRunIds == ["run-501"])
        #expect(harness.launcher.state == .stopped)
        // Let go of first: the Host that is gone now is not looked for and started again.
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(harness.launcher.state == .stopped)
        #expect(harness.spawner.spawns.isEmpty)
    }

    @Test func stoppingWaitsForAHostLaunchdIsStartingAndStopsItThroughItsPidFile() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        harness.launcher.useLaunchAgent { .starting }
        // launchd started a Host that took the folder but has not written its connection file.
        let hostDir = fixture.root.appendingPathComponent("Host", isDirectory: true)
        try FileManager.default.createDirectory(at: hostDir, withIntermediateDirectories: true)
        try "8200\n".write(to: hostDir.appendingPathComponent("host.pid"), atomically: true, encoding: .utf8)
        harness.processes.alive = [8200]

        #expect(await harness.launcher.stopBackgroundHost())
        #expect(harness.processes.signals.first.map { [$0.pid, $0.signal] } == [8200, SIGTERM])
        #expect(!harness.processes.alive.contains(8200))
    }

    @Test func stoppingRightAfterACrashWaitsForTheHostLaunchdStartsAgain() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        harness.launcher.useLaunchAgent { .starting }
        harness.querier.onStop = { [processes = harness.processes] _ in processes.alive.remove(8300) }
        // No Host now; launchd brings one back a moment later (KeepAlive after the crash).
        Task { [processes = harness.processes, querier = harness.querier] in
            try? await Task.sleep(nanoseconds: 100_000_000)
            processes.alive.insert(8300)
            querier.statuses[19100] = fixture.status(pid: 8300)
            try? fixture.writeRecord(pid: 8300, port: 19100)
        }

        #expect(await harness.launcher.stopBackgroundHost())
        #expect(harness.querier.stopRunIds == ["run-8300"])
    }

    @Test func anotherPickysHostThatHoldsTheFolderIsNeverSignalled() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        harness.launcher.useLaunchAgent { .starting }
        // A development build's own Host holds the folder: its pid file and its file with another token.
        let hostDir = fixture.root.appendingPathComponent("Host", isDirectory: true)
        try FileManager.default.createDirectory(at: hostDir, withIntermediateDirectories: true)
        try "8400\n".write(to: hostDir.appendingPathComponent("host.pid"), atomically: true, encoding: .utf8)
        try fixture.writeRecord(pid: 8400, port: 19100, token: "another-picky", lifetime: "app")
        harness.processes.alive = [8400]

        #expect(await harness.launcher.stopBackgroundHost())
        #expect(harness.processes.signals.isEmpty)
        #expect(harness.querier.stopRequests.isEmpty)
        #expect(harness.processes.alive == [8400])
    }
}

// MARK: - Version handover (U4)

/// The old Host as the launcher's handover sees it over `/host`: it retires once asked, and its process ends when the test says so.
@MainActor
private final class FakeRetiringHost: PickyHostHandoverControlling {
    var status: PickyHostStatusEvent
    private(set) var retires: [(when: PickyHostRetireWhen, runId: String?)] = []
    var onRetire: ((PickyHostRetireWhen) -> Void)?

    init(status: PickyHostStatusEvent) { self.status = status }

    func hostStatus() async throws -> PickyHostStatusEvent { status }

    func retireHost(when: PickyHostRetireWhen, runId: String?) async throws {
        retires.append((when, runId))
        status.retiring = true
        onRetire?(when)
    }

    func stop() {}
}

@MainActor
struct PickyHostHandoverLauncherTests {
    private func handoverHarness(_ fixture: BackgroundFixture, old: FakeRetiringHost) -> Harness {
        Harness(fixture: fixture, handoverHost: { _, _ in old })
    }

    /// After an update the app finds the previous build's Host: with this build's runtime copy in place it is never stopped. It is
    /// asked to retire once idle, the wait shows how much is left, and the app attaches to the Host launchd starts next.
    @Test func aHostOfThePreviousBuildFinishesItsWorkAndTheAppAttachesToTheNextOne() async throws {
        let fixture = try BackgroundFixture()
        let oldStatus = PickyHostStatusEvent(
            commandId: "c", buildId: "0.29.0+old", lifetime: .background, pid: 600, runId: "run-600",
            work: PickyHostWork(runningPickles: 2, mainTurnRunning: false, runningTasks: 0)
        )
        let old = FakeRetiringHost(status: oldStatus)
        let harness = handoverHarness(fixture, old: old)
        harness.launcher.useRuntimeCopy { true }
        try fixture.writeRecord(pid: 600, port: 19100, build: "0.29.0+old")
        harness.processes.alive = [600]
        harness.querier.statuses[19100] = oldStatus
        harness.launcher.useLaunchAgent { [processes = harness.processes, querier = harness.querier] in
            // launchd starts the Host of this build from the copy.
            processes.alive.insert(700)
            querier.statuses[19100] = fixture.status(pid: 700)
            try? fixture.writeRecord(pid: 700, port: 19100)
            return .starting
        }

        harness.launcher.start()
        try await waitUntil { harness.launcher.hostHandover == .waiting(remaining: 2, switchingNow: false) }
        #expect(old.retires.map(\.when) == [.idle])
        #expect(old.retires.map(\.runId) == ["run-600"])
        #expect(harness.querier.stopRequests.isEmpty, "the previous build's Host is not stopped")
        #expect(harness.processes.signals.isEmpty)

        // Its work ends and it exits 75; launchd starts this build's Host.
        harness.processes.alive.remove(600)
        fixture.removeRecord()
        try await waitUntil(timeout: 6) { harness.launcher.state == .running && harness.launcher.hostHandover == nil }
        let attached = try PickyHostConnectionRecordReader.read(appSupportRoot: fixture.root).get()
        #expect(attached.pid == 700)
    }

    @Test func switchNowRetiresTheOldHostAtOnce() async throws {
        let fixture = try BackgroundFixture()
        let old = FakeRetiringHost(status: PickyHostStatusEvent(
            commandId: "c", buildId: "0.29.0+old", lifetime: .background, pid: 600, runId: "run-600",
            work: PickyHostWork(runningPickles: 1, mainTurnRunning: false, runningTasks: 0)
        ))
        let harness = handoverHarness(fixture, old: old)
        harness.launcher.useRuntimeCopy { true }
        try fixture.writeRecord(pid: 600, port: 19100, build: "0.29.0+old")
        harness.processes.alive = [600]
        harness.querier.statuses[19100] = old.status
        harness.launcher.start()
        try await waitUntil { harness.launcher.hostHandover == .waiting(remaining: 1, switchingNow: false) }

        harness.launcher.switchHostNow()
        try await waitUntil { old.retires.map(\.when) == [.idle, .now] }
        #expect(harness.launcher.hostHandover == .waiting(remaining: 1, switchingNow: true))
    }

    /// Without this build's copy (a development build, or a copy that failed) launchd would start the previous build again, so
    /// the Host is replaced as before.
    @Test func withoutThisBuildsCopyTheOldHostIsReplacedAsBefore() async throws {
        let fixture = try BackgroundFixture()
        let old = FakeRetiringHost(status: fixture.status(pid: 600, build: "0.29.0+old"))
        let harness = handoverHarness(fixture, old: old)
        harness.launcher.useRuntimeCopy { false }
        try fixture.writeRecord(pid: 600, port: 19100, build: "0.29.0+old")
        harness.processes.alive = [600]
        harness.querier.statuses[19100] = old.status
        harness.querier.onStop = { [processes = harness.processes, querier = harness.querier] port in
            processes.alive.remove(600)
            querier.statuses[port] = nil
            fixture.removeRecord()
        }
        harness.hostStarts(port: 19100)
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.querier.stopRequests == [19100])
        #expect(old.retires.isEmpty)
    }

    /// A Host still adopting its daemons counts no work yet: the app asks again before it decides anything about it.
    @Test func aHostStillAdoptingIsAskedAgainBeforeItIsJudged() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        var adopting = fixture.status(pid: 501)
        adopting.adopting = true
        harness.querier.statuses[19100] = adopting
        harness.launcher.start()
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(harness.launcher.state == .starting)
        harness.querier.statuses[19100] = fixture.status(pid: 501)
        try await waitUntil { harness.launcher.state == .running }
        #expect(harness.spawner.spawns.isEmpty)
    }

    /// A Host stopped on request (`stopHost` from the CLI or another app's "stop that work") is not started again behind the
    /// user's back; a crash is.
    @Test func anAttachedHostStoppedOnRequestIsNotStartedAgain() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        harness.querier.statuses[19100] = fixture.status(pid: 501)
        harness.hostStarts(port: 19100)
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }

        try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("Host"), withIntermediateDirectories: true)
        try #"{"runId":"run-501","exitCode":0,"at":"2026-12-10T00:00:00Z"}"#.write(
            to: fixture.root.appendingPathComponent("Host/last-exit.json"), atomically: true, encoding: .utf8)
        harness.processes.alive.remove(501)
        fixture.removeRecord()
        try await waitUntil { harness.launcher.terminalFailure?.cause == .hostStopped }
        #expect(harness.spawner.spawns.isEmpty)
    }

    /// Before an update: a Host on the runtime copy outside the bundle keeps running; one on the bundle is stopped.
    @Test func beforeAnUpdateAHostOnItsCopyIsLeftRunning() async throws {
        let fixture = try BackgroundFixture()
        let harness = Harness(fixture: fixture)
        try fixture.writeRecord(pid: 501, port: 19100)
        harness.processes.alive = [501]
        harness.processes.executables[501] = fixture.root.appendingPathComponent("Runtime/0.30.0+aaa/agentd-runtime/bin/node").path
        harness.querier.statuses[19100] = fixture.status(pid: 501)
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }

        let bundle = fixture.root.appendingPathComponent("Picky.app").path
        harness.launcher.stopHostAndWaitForExit(bundlePath: bundle)
        #expect(harness.processes.signals.isEmpty)
        #expect(harness.processes.alive == [501])
        #expect(harness.launcher.state == .stopped)

        harness.processes.executables[501] = "\(bundle)/Contents/Resources/agentd-runtime/bin/node"
        harness.launcher.start()
        try await waitUntil { harness.launcher.state == .running }
        harness.launcher.stopHostAndWaitForExit(bundlePath: bundle)
        #expect(harness.processes.signals.map(\.signal) == [SIGTERM])
    }
}
