//
//  PickyAgentDaemonLauncherTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

private final class FakeProcessRunner: PickyProcessRunning {
    var terminationHandler: ((Int32) -> Void)?
    private(set) var launchedConfiguration: PickyAgentDaemonConfiguration?
    private(set) var launchCount = 0
    private(set) var didTerminate = false
    var launchError: Error?
    private var stdout: ((Data) -> Void)?
    private var stderr: ((Data) -> Void)?
    private var launchTerminationHandlers: [((Int32) -> Void)?] = []
    private var launchStdouts: [(Data) -> Void] = []
    private var launchStderrs: [(Data) -> Void] = []

    func launch(configuration: PickyAgentDaemonConfiguration, stdout: @escaping (Data) -> Void, stderr: @escaping (Data) -> Void) throws {
        if let launchError { throw launchError }
        launchedConfiguration = configuration
        launchCount += 1
        launchTerminationHandlers.append(terminationHandler)
        self.stdout = stdout
        self.stderr = stderr
        launchStdouts.append(stdout)
        launchStderrs.append(stderr)
    }

    func terminate() { didTerminate = true }
    func emitStdout(_ text: String) { stdout?(Data(text.utf8)) }
    func emitStdoutBytes(_ data: Data) { stdout?(data) }
    func emitStderr(_ text: String) { stderr?(Data(text.utf8)) }
    func crash(code: Int32) { terminationHandler?(code) }
    /// Output on the pipes of an earlier launch (a daemon the next Host adopted still writes there).
    func emitStdout(_ text: String, launch index: Int) { launchStdouts[index](Data(text.utf8)) }
    func emitStderr(_ text: String, launch index: Int) { launchStderrs[index](Data(text.utf8)) }
    func terminateLaunch(at index: Int, code: Int32) { launchTerminationHandlers[index]?(code) }
}

private struct FakeExecutableChecker: PickyExecutableChecking {
    var exists: Bool
    var version: String? = nil
    var probeResult: PickyExecutableVersionProbeResult? = nil
    var missingExecutables: Set<String> = []
    var requiredVersionWorkingDirectory: URL? = nil

    func executableExists(named name: String, environment: [String: String]) -> Bool {
        exists && !missingExecutables.contains(name)
    }

    func executablePath(named name: String, environment: [String: String]) -> String? {
        executableExists(named: name, environment: environment) ? "/fake/bin/\(name)" : nil
    }

    func executableVersion(named name: String, environment: [String: String], workingDirectory: URL) -> String? {
        guard name == "node" else { return nil }
        if let requiredVersionWorkingDirectory, workingDirectory != requiredVersionWorkingDirectory { return nil }
        return version
    }

    func executableVersionProbe(named name: String, environment: [String: String], workingDirectory: URL) -> PickyExecutableVersionProbeResult {
        guard name == "node" else { return .emptyOutput }
        if let probeResult { return probeResult }
        if let requiredVersionWorkingDirectory, workingDirectory != requiredVersionWorkingDirectory { return .emptyOutput }
        guard let version, !version.isEmpty else { return .emptyOutput }
        return .version(version)
    }
}

private final class FakeDaemonClipboardWriter: PickyClipboardWriting {
    private(set) var copiedTexts: [String] = []

    func copy(_ text: String) {
        copiedTexts.append(text)
    }
}

/// Deterministic stand-in for the launcher's restart backoff sleep. Each
/// scheduled restart suspends until the test resumes it, so tests never wait
/// wall-clock backoff time. `resumeNext()` is banked if it arrives before the
/// restart task has started sleeping.
@MainActor
private final class ManualRestartDelayScheduler {
    private(set) var requestedDelays: [TimeInterval] = []
    private var pending: [CheckedContinuation<Void, Never>] = []
    private var bankedResumes = 0

    func sleep(for delay: TimeInterval) async {
        requestedDelays.append(delay)
        if bankedResumes > 0 {
            bankedResumes -= 1
            return
        }
        // A restart task cancelled before it reaches this sleep must not park a
        // continuation that no test-side resume will ever release.
        if Task.isCancelled { return }
        await withCheckedContinuation { pending.append($0) }
    }

    func resumeNext() {
        if pending.isEmpty {
            bankedResumes += 1
        } else {
            pending.removeFirst().resume()
        }
    }

    func resumeAll() {
        bankedResumes = 0
        let continuations = pending
        pending = []
        for continuation in continuations { continuation.resume() }
    }
}

@MainActor
struct PickyAgentDaemonLauncherTests {
    @Test func buildsDaemonEnvironmentAndCapturesLogs() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19002,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/Users/test/project",
            runtime: "mock",
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()
        runner.emitStdout("ready\n")
        runner.emitStderr("warn\n")

        #expect(launcher.state == .running)
        #expect(runner.launchedConfiguration?.environment["PICKY_AGENTD_PORT"] == "19002")
        #expect(runner.launchedConfiguration?.environment["PICKY_AGENTD_TOKEN"] == "token-123")
        #expect(runner.launchedConfiguration?.environment["PICKY_AGENTD_PARENT_PID"] == String(ProcessInfo.processInfo.processIdentifier))
        let appRunID = try #require(runner.launchedConfiguration?.environment["PICKY_APP_RUN_ID"])
        #expect(UUID(uuidString: appRunID) != nil)
        // A Host the launcher starts again in the same app run must carry the same id.
        #expect(configuration.environment["PICKY_APP_RUN_ID"] == appRunID)
        // The app's version reaches the Host for `picky status`, and is left out when the bundle has none.
        #expect(runner.launchedConfiguration?.environment["PICKY_APP_VERSION"] == AppBundleConfiguration.stringValue(forKey: "CFBundleShortVersionString"))
        #expect(runner.launchedConfiguration?.environment["PICKY_MAIN_AGENT_THINKING_LEVEL"] == "medium")
        #expect(runner.launchedConfiguration?.environment["PICKY_AGENTD_RUNTIME"] == "mock")
        #expect(try String(contentsOf: temp.appendingPathComponent("Logs/agentd.stdout.log")).contains("ready"))
        #expect(try String(contentsOf: temp.appendingPathComponent("Logs/agentd.stderr.log")).contains("warn"))
    }

    @Test func interceptsOSC52ClipboardRequestsFromStdout() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let clipboard = FakeDaemonClipboardWriter()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19012,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            clipboardWriter: clipboard
        )

        launcher.start()
        let payload = Data("hello from Pickle".utf8).base64EncodedString()
        runner.emitStdout("before\u{001B}]52;c;\(payload)\u{0007}after\n")

        let stdoutLog = try String(contentsOf: temp.appendingPathComponent("Logs/agentd.stdout.log"))
        #expect(clipboard.copiedTexts == ["hello from Pickle"])
        #expect(stdoutLog.contains("before"))
        #expect(stdoutLog.contains("after"))
        #expect(stdoutLog.contains("[Picky intercepted OSC52 clipboard request: 17 chars]"))
        #expect(!stdoutLog.contains(payload))
        #expect(!stdoutLog.contains("\u{001B}]52"))
    }

    @Test func interceptsOSC52ClipboardRequestsSplitAcrossStdoutChunks() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let clipboard = FakeDaemonClipboardWriter()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19013,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            clipboardWriter: clipboard
        )

        launcher.start()
        let payload = Data("split clipboard".utf8).base64EncodedString()
        runner.emitStdout("prefix\u{001B}]52;c;")
        runner.emitStdout(payload)
        runner.emitStdout("\u{001B}\\suffix")

        let stdoutLog = try String(contentsOf: temp.appendingPathComponent("Logs/agentd.stdout.log"))
        #expect(clipboard.copiedTexts == ["split clipboard"])
        #expect(stdoutLog == "prefix[Picky intercepted OSC52 clipboard request: 15 chars]\nsuffix")
    }

    @Test func interceptsOSC52ClipboardRequestsSplitBetweenEscapeAndBracket() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let clipboard = FakeDaemonClipboardWriter()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19015,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            clipboardWriter: clipboard
        )

        launcher.start()
        let payload = Data("edge split".utf8).base64EncodedString()
        runner.emitStdout("prefix\u{001B}")
        runner.emitStdout("]52;c;\(payload)\u{0007}suffix")

        let stdoutLog = try String(contentsOf: temp.appendingPathComponent("Logs/agentd.stdout.log"))
        #expect(clipboard.copiedTexts == ["edge split"])
        #expect(stdoutLog == "prefix[Picky intercepted OSC52 clipboard request: 10 chars]\nsuffix")
    }

    @Test func stripsNonClipboardOSCSequencesFromStdoutLogs() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let clipboard = FakeDaemonClipboardWriter()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19014,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            clipboardWriter: clipboard
        )

        launcher.start()
        runner.emitStdout("x\u{001B}]0;secret title\u{0007}y")

        let stdoutLog = try String(contentsOf: temp.appendingPathComponent("Logs/agentd.stdout.log"))
        #expect(clipboard.copiedTexts.isEmpty)
        #expect(stdoutLog == "x[Picky stripped terminal OSC sequence: OSC 0]\ny")
    }

    @Test func restartsWithBackoffAfterCrash() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19003,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let scheduler = ManualRestartDelayScheduler()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            restartSleep: { await scheduler.sleep(for: $0) }
        )

        launcher.start()
        runner.crash(code: 9)
        try await waitForState(of: launcher, matching: isRestarting)

        #expect(launcher.state == .restarting(attempt: 1, delay: 1))
        launcher.stop()
        scheduler.resumeAll()
    }

    @Test func repeatedImmediateCrashesIncreaseRestartBackoff() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        var currentTime = Date(timeIntervalSince1970: 1_000)
        let configuration = PickyAgentDaemonConfiguration(
            port: 19032,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let scheduler = ManualRestartDelayScheduler()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            now: { currentTime },
            restartSleep: { await scheduler.sleep(for: $0) }
        )

        launcher.start()
        runner.crash(code: 9)
        try await waitForState(of: launcher, matching: isRestarting)
        #expect(launcher.state == .restarting(attempt: 1, delay: 1))

        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }
        runner.crash(code: 9)
        try await waitForState(of: launcher, matching: isRestarting)
        #expect(launcher.state == .restarting(attempt: 2, delay: 2))

        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }
        currentTime.addTimeInterval(30)
        runner.crash(code: 9)
        try await waitForState(of: launcher, matching: isRestarting)
        #expect(launcher.state == .restarting(attempt: 1, delay: 1))
        launcher.stop()
        scheduler.resumeAll()
    }

    @Test func stopsRestartingAfterRepeatedImmediateCrashesAndPublishesTheCause() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19035, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        let scheduler = ManualRestartDelayScheduler()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            restartSleep: { await scheduler.sleep(for: $0) }
        )
        let limit = PickyAgentDaemonLauncher.defaultMaxRestartAttempts

        launcher.start()
        for _ in 0..<limit {
            runner.crash(code: 9)
            try await waitForState(of: launcher, matching: isRestarting)
            #expect(launcher.terminalFailure == nil)
            scheduler.resumeNext()
            try await waitForState(of: launcher) { $0 == .running }
        }
        runner.crash(code: 9)
        try await waitForState(of: launcher) { if case .failedToStart = $0 { true } else { false } }
        await drainMainActorHops()

        #expect(launcher.terminalFailure?.cause == .repeatedCrash)
        #expect(launcher.terminalFailure?.lastExitCode == 9)
        #expect(launcher.terminalFailure?.restartAttempts == limit)
        #expect(runner.launchCount == limit + 1, "no launch after the limit was reached")
        #expect(scheduler.requestedDelays.count == limit, "no restart is scheduled after giving up")

        // An explicit stop/start begins a fresh run with the counter reset.
        launcher.stop()
        #expect(launcher.terminalFailure == nil)
        launcher.start()
        #expect(launcher.state == .running)
        scheduler.resumeAll()
        launcher.stop()
    }

    @Test func healthStoreHidesTheFirstRestartThenOffersRetryAfterTheLimit() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19036, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        let scheduler = ManualRestartDelayScheduler()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            maxRestartAttempts: 2,
            restartSleep: { await scheduler.sleep(for: $0) }
        )
        let store = PickyDaemonHealthStore(launcher: launcher)

        launcher.start()
        #expect(store.presentation == nil)

        // A single restart usually finishes within a second; showing it would only flash.
        runner.crash(code: 3)
        try await waitForState(of: launcher, matching: isRestarting)
        await drainMainActorHops()
        #expect(store.presentation == nil)
        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }

        runner.crash(code: 3)
        try await waitForState(of: launcher, matching: isRestarting)
        await drainMainActorHops()
        #expect(store.presentation?.kind == .restarting)
        #expect(store.presentation?.allActions.isEmpty == true)
        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }

        runner.crash(code: 3)
        try await waitForState(of: launcher) { if case .failedToStart = $0 { true } else { false } }
        await drainMainActorHops()
        #expect(store.presentation?.kind == .failed)
        #expect(store.presentation?.primaryAction == .retry)
        #expect(store.presentation?.secondaryActions == [.reportProblem, .viewLogs])

        // Retry is the user's explicit restart: a fresh launch, and the notice clears.
        let launchesBeforeRetry = runner.launchCount
        launcher.retryAfterFailure()
        await drainMainActorHops()
        #expect(runner.launchCount == launchesBeforeRetry + 1)
        #expect(launcher.state == .running)
        #expect(store.presentation == nil)
        launcher.stop()
        scheduler.resumeAll()
    }

    @Test func retryAfterFailureIgnoresALauncherThatIsStillRunning() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19037, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()
        launcher.retryAfterFailure()
        #expect(runner.launchCount == 1, "retry must not kill a healthy daemon")
        launcher.stop()
    }

    @Test func missingNodeRecoveryDependsOnWhereNodeCameFrom() {
        let failure = PickyDaemonTerminalFailure(cause: .nodeMissing, message: "PICKY_NODE_PATH=/opt/node is not executable.")
        let shipped = PickyDaemonHealthPresentation.make(state: .failedToStart(failure.message), terminalFailure: failure, nodeSource: .bundled)
        let developer = PickyDaemonHealthPresentation.make(state: .failedToStart(failure.message), terminalFailure: failure, nodeSource: .override)

        // Retrying cannot restore files missing from the bundle; only reinstalling can.
        #expect(shipped?.primaryAction == .openDownloadPage)
        #expect(shipped?.allActions.contains(.retry) == false)
        // A developer override is fixed by changing it, so the launcher's own message is shown.
        #expect(developer?.primaryAction == nil)
        #expect(developer?.technicalDetail == failure.message)
    }

    /// The launcher falls back to PATH node (`.external`) when the bundled node file is
    /// gone, so `nodeSource` alone cannot tell a broken install from a developer setup.
    @Test func brokenBundledNodeInAShippedAppGetsReinstallGuidanceEvenThoughLauncherFellBackToPathNode() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        try makeAgentdPackage(at: resources.appendingPathComponent("agentd", isDirectory: true), compiled: true)
        // The Node runtime directory shipped, but its node binary is missing.
        try FileManager.default.createDirectory(
            at: resources.appendingPathComponent("agentd-runtime/lib/node_modules/npm", isDirectory: true),
            withIntermediateDirectories: true
        )
        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp, environment: [:], bundleResourceURL: resources
        )
        #expect(configuration.nodeSource == .external)

        let failure = PickyDaemonTerminalFailure(cause: .nodeMissing, message: "node not found in PATH.")
        let presentation = PickyDaemonHealthPresentation.make(
            state: .failedToStart(failure.message), terminalFailure: failure,
            nodeSource: configuration.nodeSource, bundleShipsNodeRuntime: configuration.bundleShipsNodeRuntime
        )

        #expect(presentation?.primaryAction == .openDownloadPage)
        #expect(presentation?.allActions.contains(.retry) == false)
    }

    @Test func packageWithoutBundledNodeKeepsDeveloperGuidanceWhenPathNodeIsMissing() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        // `PICKY_SKIP_NODE_BUNDLE=1` package: agentd ships, `agentd-runtime` does not.
        try makeAgentdPackage(at: resources.appendingPathComponent("agentd", isDirectory: true), compiled: true)
        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp, environment: [:], bundleResourceURL: resources
        )
        #expect(configuration.bundleShipsNodeRuntime == false)

        let failure = PickyDaemonTerminalFailure(cause: .nodeMissing, message: "node not found in PATH.")
        let presentation = PickyDaemonHealthPresentation.make(
            state: .failedToStart(failure.message), terminalFailure: failure,
            nodeSource: configuration.nodeSource, bundleShipsNodeRuntime: configuration.bundleShipsNodeRuntime
        )

        #expect(presentation?.primaryAction == nil)
        #expect(presentation?.technicalDetail == failure.message)
    }

    @Test func nodePathOverrideStaysDeveloperGuidanceEvenInAppThatShipsNode() {
        let failure = PickyDaemonTerminalFailure(cause: .nodeUnsupported, message: "Node 20.1 is older than 22.19.")
        let presentation = PickyDaemonHealthPresentation.make(
            state: .failedToStart(failure.message), terminalFailure: failure,
            nodeSource: .override, bundleShipsNodeRuntime: true
        )

        #expect(presentation?.primaryAction == nil)
        #expect(presentation?.technicalDetail == failure.message)
    }

    @Test func portConflictNoticeNamesTheProcessHoldingThePort() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 17631, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"), maxRestartAttempts: 0
        )
        let lookedUpPorts = LockedPorts()
        let store = PickyDaemonHealthStore(launcher: launcher) { port in
            await lookedUpPorts.append(port)
            return PickyPortOwner(pid: 4821, name: "Docker Desktop")
        }

        launcher.start()
        runner.emitStderr("Error: listen EADDRINUSE: address already in use 127.0.0.1:17631\n")
        runner.crash(code: 1)
        try await waitForState(of: launcher) { if case .failedToStart = $0 { true } else { false } }
        for _ in 0..<50 where store.presentation?.detail.contains("Docker Desktop") != true { await Task.yield() }

        #expect(await lookedUpPorts.values == [17631])
        #expect(store.presentation?.detail.contains("Docker Desktop") == true)
        #expect(store.presentation?.detail.contains("4821") == true)
        launcher.stop()
        #expect(store.presentation == nil)
    }

    @Test func portOwnerLookupFindsTheProcessListeningOnAPort() async throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        #expect(fd >= 0)
        defer { close(fd) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        address.sin_port = 0
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        #expect(bound == 0)
        #expect(listen(fd, 1) == 0)
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
        }
        let port = Int(UInt16(bigEndian: address.sin_port))

        let owner = await PickyPortOwnerLookup.listeningProcess(port)

        #expect(owner?.pid == getpid())
        #expect(owner?.name.isEmpty == false)
    }

    private actor LockedPorts {
        var values: [Int] = []
        func append(_ port: Int) { values.append(port) }
    }

    @Test func portConflictNoticeNamesThePortAndOffersRetry() throws {
        let failure = PickyDaemonTerminalFailure(cause: .portInUse, message: "", port: 17631, restartAttempts: 5)
        let presentation = try #require(PickyDaemonHealthPresentation.make(
            state: .failedToStart(""), terminalFailure: failure, nodeSource: .bundled
        ))
        #expect(presentation.title.contains("17631"))
        #expect(presentation.technicalDetail?.contains("17631") == true)
        #expect(presentation.primaryAction == .retry)
    }

    @Test func mainAgentNameUsesDurableSettingsOnEveryLaunch() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-name-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        var configuration = PickyAgentDaemonConfiguration(
            port: 19037, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        configuration.baseEnvironment = ["PICKY_MAIN_AGENT_DISPLAY_NAME": "stale shell name"]
        #expect(configuration.environment["PICKY_MAIN_AGENT_DISPLAY_NAME"] == "Picky")

        let store = PickySettingsStore(appSupportRoot: temp)
        var settings = store.load()
        settings.mainAgentDisplayName = "루미"
        try store.save(settings)
        #expect(configuration.environment["PICKY_MAIN_AGENT_DISPLAY_NAME"] == "루미")

        settings.mainAgentDisplayName = "Café"
        try store.save(settings)
        #expect(configuration.environment["PICKY_MAIN_AGENT_DISPLAY_NAME"] == "Café")
    }

    @Test func archivedPickleAutoDeleteEnvironmentFollowsTheCurrentSettingOnEveryLaunch() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let configuration = PickyAgentDaemonConfiguration(
            port: 19036, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        #expect(configuration.environment["PICKY_ARCHIVED_PICKLE_AUTO_DELETE"] == "1", "enabled by default")

        let store = PickySettingsStore(appSupportRoot: temp)
        var settings = store.load()
        settings.archivedPickleAutoDeleteEnabled = false
        try store.save(settings)

        // The same configuration value must not reuse a stale snapshot after the user turns it off.
        #expect(configuration.environment["PICKY_ARCHIVED_PICKLE_AUTO_DELETE"] == "0")
    }

    @Test func portConflictOnEveryAttemptIsReportedAsPortInUse() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 17631, token: "token-123", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: temp, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["pnpm", "dev"]
        )
        let scheduler = ManualRestartDelayScheduler()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            maxRestartAttempts: 1,
            restartSleep: { await scheduler.sleep(for: $0) }
        )
        let conflict = "Error: listen EADDRINUSE: address already in use 127.0.0.1:17631\n"

        launcher.start()
        runner.emitStderr(conflict)
        runner.crash(code: 1)
        try await waitForState(of: launcher, matching: isRestarting)
        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }
        runner.emitStderr(conflict)
        runner.crash(code: 1)
        try await waitForState(of: launcher) { if case .failedToStart = $0 { true } else { false } }

        #expect(launcher.terminalFailure?.cause == .portInUse)
        #expect(launcher.terminalFailure?.port == 17631)
        launcher.stop()
        scheduler.resumeAll()
    }

    @Test func explicitRestartResetsCrashBackoffAttempts() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19033,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let scheduler = ManualRestartDelayScheduler()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            restartSleep: { await scheduler.sleep(for: $0) }
        )

        launcher.start()
        runner.crash(code: 9)
        try await waitForState(of: launcher, matching: isRestarting)
        #expect(launcher.state == .restarting(attempt: 1, delay: 1))

        launcher.stop()
        launcher.start()
        runner.crash(code: 9)
        try await waitForState(of: launcher, matching: isRestarting)

        #expect(launcher.state == .restarting(attempt: 1, delay: 1))
        launcher.stop()
        scheduler.resumeAll()
    }

    @Test func delayedTerminationFromStoppedLaunchDoesNotAffectNewLaunch() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19034,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs")
        )

        launcher.start()
        launcher.stop()
        launcher.start()
        runner.terminateLaunch(at: 0, code: 15)
        await drainMainActorHops()

        #expect(launcher.state == .running)
        #expect(runner.launchCount == 2)
    }

    @Test func stalePreflightFailureDoesNotRestartAfterExplicitRelaunch() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19035,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs")
        )

        launcher.start()
        launcher.stop()
        // The replacement launch fails preflight (package removed), so it must
        // still invalidate the previous launch's pending termination callback.
        try FileManager.default.removeItem(at: temp.appendingPathComponent("package.json"))
        launcher.start()
        runner.terminateLaunch(at: 0, code: 15)
        await drainMainActorHops()

        #expect({ if case .failedToStart = launcher.state { return true }; return false }())
    }

    @Test func stopTerminatesWithoutRestart() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd, source: true)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration.development(
            port: 19004,
            token: "token",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: nil
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs")
        )

        launcher.start()
        launcher.stop()
        runner.crash(code: 15)

        #expect(runner.didTerminate)
        #expect(launcher.state == .stopped)
    }

    @Test func externalSourceOverrideUsesPnpmExecForDevelopment() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd, source: true, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: nil
        )

        #expect(configuration.workingDirectory == agentd)
        #expect(configuration.arguments == ["pnpm", "--dir", agentd.path, "exec", "tsx", "src/host/index.ts"])
        #expect(configuration.nodeSource == .absent)
        #expect(configuration.requiredExecutableName == "pnpm")
        #expect(configuration.requiredAgentdEntryPoint == "src/index.ts")
        #expect(configuration.requiredHostEntryPoint == "src/host/index.ts")
    }

    @Test func externalCompiledOverrideUsesNodeRuntime() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd-runtime", isDirectory: true)
        try makeAgentdPackage(at: agentd, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: nil
        )

        #expect(configuration.workingDirectory == agentd)
        #expect(configuration.arguments == ["node", agentd.appendingPathComponent("dist/host/index.js").path])
        #expect(configuration.requiredExecutableName == "node")
        #expect(configuration.requiredAgentdEntryPoint == "dist/index.js")
        #expect(configuration.requiredHostEntryPoint == "dist/host/index.js")
    }

    @Test func resolveNodeExecutableWithPickyNodePathOverrideReturnsAbsolute() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let node = temp.appendingPathComponent("override-node")
        try makeExecutableFile(at: node)

        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: nil,
            environment: ["PICKY_NODE_PATH": node.path]
        )

        #expect(resolved == .absolute(node, source: .override))
    }

    @Test func resolveNodeExecutableWithBundledNodeReturnsAbsolute() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let node = resources.appendingPathComponent("agentd-runtime/bin/node")
        try makeExecutableFile(at: node)

        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: resources,
            environment: [:]
        )

        #expect(resolved == .absolute(node, source: .bundled))
    }

    @Test func resolveNodeExecutableOverrideWinsOverBundle() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let bundledNode = resources.appendingPathComponent("agentd-runtime/bin/node")
        let overrideNode = temp.appendingPathComponent("override-node")
        try makeExecutableFile(at: bundledNode)
        try makeExecutableFile(at: overrideNode)

        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: resources,
            environment: ["PICKY_NODE_PATH": overrideNode.path]
        )

        #expect(resolved == .absolute(overrideNode, source: .override))
    }

    @Test func resolveNodeExecutableInvalidOverrideFallsBack() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let bundledNode = resources.appendingPathComponent("agentd-runtime/bin/node")
        try makeExecutableFile(at: bundledNode)

        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: resources,
            environment: ["PICKY_NODE_PATH": temp.appendingPathComponent("missing-node").path]
        )

        #expect(resolved == .absolute(bundledNode, source: .bundled))
    }

    @Test func resolveNodeExecutableNoBundleNoOverrideReturnsViaEnv() {
        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: nil,
            environment: [:]
        )

        #expect(resolved == .viaEnv)
    }

    @Test func resolveNodeExecutableRejectsDirectoryOverride() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temp) }

        // A bare directory is searchable/executable per POSIX, so FileManager.isExecutableFile
        // would otherwise accept it. We must reject it so we don't try to spawn a directory.
        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: nil,
            environment: ["PICKY_NODE_PATH": temp.path]
        )

        #expect(resolved == .viaEnv)
    }

    @Test func resolveNodeExecutableRejectsBundledDirectory() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let bundledNodeDir = resources.appendingPathComponent("agentd-runtime/bin/node", isDirectory: true)
        try FileManager.default.createDirectory(at: bundledNodeDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temp) }

        let resolved = PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: resources,
            environment: [:]
        )

        #expect(resolved == .viaEnv)
    }

    @Test func configurationExternalCompiledWithBundledNodeUsesAbsolutePath() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let bundledNode = resources.appendingPathComponent("agentd-runtime/bin/node")
        let agentd = temp.appendingPathComponent("agentd-runtime", isDirectory: true)
        try makeExecutableFile(at: bundledNode)
        try makeAgentdPackage(at: agentd, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: resources
        )

        #expect(configuration.executableURL == bundledNode)
        #expect(configuration.arguments == [agentd.appendingPathComponent("dist/host/index.js").path])
        #expect(configuration.requiredExecutableName == nil)
    }

    @Test func configurationExternalCompiledWithBundledNodeSetsNodeSourceBundled() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let bundledNode = resources.appendingPathComponent("agentd-runtime/bin/node")
        let agentd = temp.appendingPathComponent("agentd-runtime", isDirectory: true)
        try makeExecutableFile(at: bundledNode)
        try makeAgentdPackage(at: agentd, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: resources
        )

        #expect(configuration.nodeSource == .bundled)
    }

    @Test func configurationExternalCompiledWithOverrideSetsNodeSourceOverride() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let overrideNode = temp.appendingPathComponent("override-node")
        let agentd = temp.appendingPathComponent("agentd-runtime", isDirectory: true)
        try makeExecutableFile(at: overrideNode)
        try makeAgentdPackage(at: agentd, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: [
                "PICKY_AGENTD_ROOT": agentd.path,
                "PICKY_NODE_PATH": overrideNode.path
            ],
            bundleResourceURL: nil
        )

        #expect(configuration.nodeSource == .override)
    }

    @Test func configurationExternalCompiledWithoutBundledNodeUsesEnvNode() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd-runtime", isDirectory: true)
        try makeAgentdPackage(at: agentd, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: nil
        )

        #expect(configuration.executableURL == URL(fileURLWithPath: "/usr/bin/env"))
        #expect(configuration.arguments == ["node", agentd.appendingPathComponent("dist/host/index.js").path])
        #expect(configuration.nodeSource == .external)
        #expect(configuration.requiredExecutableName == "node")
    }

    @Test func bundledCompiledAgentdUsesNodeWithoutPnpm() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let bundled = resources.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: bundled, compiled: true)

        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: [:],
            bundleResourceURL: resources
        )

        #expect(configuration.workingDirectory == bundled)
        #expect(configuration.arguments == ["node", bundled.appendingPathComponent("dist/host/index.js").path])
        #expect(configuration.requiredExecutableName == "node")
        #expect(configuration.requiredAgentdEntryPoint == "dist/index.js")
        #expect(configuration.requiredHostEntryPoint == "dist/host/index.js")
    }

    @Test func invalidOverrideDoesNotFallbackToBundledAgentd() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        try makeAgentdPackage(at: resources.appendingPathComponent("agentd", isDirectory: true), compiled: true)
        let invalidOverride = temp.appendingPathComponent("invalid-agentd", isDirectory: true)
        try FileManager.default.createDirectory(at: invalidOverride, withIntermediateDirectories: true)

        let location = PickyAgentdRootResolver.resolveRuntimeLocation(
            environment: ["PICKY_AGENTD_ROOT": invalidOverride.path],
            bundleResourceURL: resources
        )

        #expect(location == .missingExternal(invalidOverride))
    }

    @Test func missingBundledAgentdFailsFriendlyWithoutSourceTreeFallback() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let resources = temp.appendingPathComponent("Resources", isDirectory: true)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: [:],
            bundleResourceURL: resources
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message.contains("Bundled picky-agentd was not found"))
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func missingAgentdPackageFailsFriendlyWithoutRestartLoop() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19005,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp.appendingPathComponent("missing-agentd"),
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "dev"]
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message.contains("picky-agentd was not found"))
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func missingAgentdEntryPointFailsFriendlyWithoutRestartLoop() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19007,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", agentd.appendingPathComponent("dist/index.js").path],
            requiredExecutableName: "node",
            requiredAgentdEntryPoint: "dist/index.js"
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message.contains("entry point was not found"))
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func packagedLauncherRunsTheHostEntryAndDevelopmentRunsItThroughTsx() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let packaged = temp.appendingPathComponent("packaged", isDirectory: true)
        let source = temp.appendingPathComponent("source", isDirectory: true)
        try makeAgentdPackage(at: packaged, compiled: true)
        try makeAgentdPackage(at: source, source: true)

        for (root, expectedArguments) in [
            (packaged, ["node", packaged.appendingPathComponent("dist/host/index.js").path]),
            (source, ["pnpm", "--dir", source.path, "exec", "tsx", "src/host/index.ts"]),
        ] {
            let runner = FakeProcessRunner()
            let configuration = PickyAgentDaemonConfiguration.development(
                appSupportRoot: temp,
                environment: ["PICKY_AGENTD_ROOT": root.path],
                bundleResourceURL: nil
            )
            let launcher = PickyAgentDaemonLauncher(
                configuration: configuration, runner: runner,
                logDirectory: temp.appendingPathComponent("Logs"),
                executableChecker: FakeExecutableChecker(exists: true, version: "v22.19.0")
            )
            launcher.start()
            #expect(launcher.state == .running)
            #expect(runner.launchedConfiguration?.arguments.suffix(expectedArguments.count) == expectedArguments[...])
            // The Host gets the primary's environment unchanged, the way the app builds it.
            #expect(runner.launchedConfiguration?.environment["PICKY_AGENTD_MODE"] == "primary")
            launcher.stop()
        }
    }

    @Test func preflightRequiresTheHostEntryEvenWhenTheDaemonEntryExists() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd, compiled: true, hostEntry: false)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration.development(
            appSupportRoot: temp,
            environment: ["PICKY_AGENTD_ROOT": agentd.path],
            bundleResourceURL: nil
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration, runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, version: "v22.19.0")
        )

        launcher.start()

        guard case .failedToStart(let message) = launcher.state else {
            Issue.record("Expected a failed start, got \(launcher.state)")
            return
        }
        #expect(message.contains(agentd.appendingPathComponent("dist/host/index.js").path))
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func hostReadyLineParsesOnlyTheHostsOwnLine() {
        #expect(PickyHostEndpoint.parse(line: "picky-host listening on 127.0.0.1:51234") == PickyHostEndpoint(port: 51234))
        #expect(PickyHostEndpoint.parse(line: "  picky-host listening on 127.0.0.1:1\r\n") == PickyHostEndpoint(port: 1))
        // The primary's readiness line is a different line and a different port.
        #expect(PickyHostEndpoint.parse(line: "picky-agentd listening on 127.0.0.1:17631") == nil)
        #expect(PickyHostEndpoint.parse(line: "picky-host listening on 127.0.0.1:abc") == nil)
        #expect(PickyHostEndpoint.parse(line: "picky-host listening on 127.0.0.1:0") == nil)
        #expect(PickyHostEndpoint.parse(line: "picky-host listening on 127.0.0.1:70000") == nil)
        #expect(PickyHostEndpoint.parse(line: "picky-host listening on 127.0.0.1") == nil)
    }

    @Test func publishesTheHostEndpointAndResetsItOnEveryLaunchAndExit() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let scheduler = ManualRestartDelayScheduler()
        var observedLines: [String] = []
        let configuration = PickyAgentDaemonConfiguration(
            port: 19300, token: "tok", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: agentd, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["node", "dist/host/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration, runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            stdoutLineObserver: { observedLines.append($0) },
            restartSleep: { await scheduler.sleep(for: $0) }
        )

        launcher.start()
        #expect(launcher.hostEndpoint == nil)
        // The primary being ready says nothing about where the Host listens.
        runner.emitStdout("picky-agentd listening on 127.0.0.1:19300\n")
        #expect(launcher.hostEndpoint == nil)
        runner.emitStdout("picky-host listening on 127.0.0.1:51234\n")
        #expect(launcher.hostEndpoint == PickyHostEndpoint(port: 51234))
        // Lines still reach the observer: the same line also tells the integration test the Host is up.
        #expect(observedLines == ["picky-agentd listening on 127.0.0.1:19300", "picky-host listening on 127.0.0.1:51234"])

        // The Host dies: nobody should connect to its port any more, and the next one reports its own.
        runner.crash(code: 1)
        try await waitForState(of: launcher, matching: isRestarting)
        #expect(launcher.hostEndpoint == nil)
        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }
        #expect(runner.launchCount == 2)
        #expect(launcher.hostEndpoint == nil)
        runner.emitStdout("picky-host listening on 127.0.0.1:51300\n")
        #expect(launcher.hostEndpoint == PickyHostEndpoint(port: 51300))

        launcher.stop()
        #expect(launcher.hostEndpoint == nil)
    }

    @Test func hostEndpointWorksWithoutALineObserver() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19301, token: "tok", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: agentd, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["node", "dist/host/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()
        // A line split across chunks still parses once its newline arrives.
        runner.emitStdout("picky-host listening ")
        #expect(launcher.hostEndpoint == nil)
        runner.emitStdout("on 127.0.0.1:51400\n")
        #expect(launcher.hostEndpoint == PickyHostEndpoint(port: 51400))
    }

    /// Launches twice (the first Host crashed and the launcher restarted it), leaving the first
    /// launch's pipes open the way an adopted daemon keeps them.
    private func relaunchedLauncher(
        observed: @escaping (String) -> Void = { _ in },
        clipboard: PickyClipboardWriting = FakeDaemonClipboardWriter()
    ) async throws -> (launcher: PickyAgentDaemonLauncher, runner: FakeProcessRunner, logs: URL, cleanup: () -> Void) {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let scheduler = ManualRestartDelayScheduler()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19310, token: "tok", appSupportRoot: temp, defaultCwd: "/tmp", runtime: nil,
            workingDirectory: agentd, executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["node", "dist/host/index.js"]
        )
        let logs = temp.appendingPathComponent("Logs")
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration, runner: runner, logDirectory: logs,
            clipboardWriter: clipboard,
            stdoutLineObserver: observed,
            restartSleep: { await scheduler.sleep(for: $0) }
        )
        launcher.start()
        runner.crash(code: 1)
        try await waitForState(of: launcher, matching: isRestarting)
        scheduler.resumeNext()
        try await waitForState(of: launcher) { $0 == .running }
        #expect(runner.launchCount == 2)
        return (launcher, runner, logs, { launcher.stop(); scheduler.resumeAll(); try? FileManager.default.removeItem(at: temp) })
    }

    @Test func anEarlierLaunchsPartialLineCannotCorruptTheCurrentHostEndpointLine() async throws {
        var observed: [String] = []
        let (launcher, runner, logs, cleanup) = try await relaunchedLauncher(observed: { observed.append($0) })
        defer { cleanup() }

        // An adopted daemon from the first launch writes half a line, no newline yet.
        runner.emitStdout("2026-10-21 old daemon is writing a long li", launch: 0)
        runner.emitStdout("picky-host listening on 127.0.0.1:51500\n", launch: 1)

        #expect(launcher.hostEndpoint == PickyHostEndpoint(port: 51500))
        #expect(observed == ["picky-host listening on 127.0.0.1:51500"])
        // The old output is not lost: it is in the log, ahead of the current line.
        let log = try String(contentsOf: logs.appendingPathComponent("agentd.stdout.log"))
        #expect(log.contains("old daemon is writing a long li"))
        #expect(log.contains("picky-host listening on 127.0.0.1:51500\n"))
    }

    @Test func anEarlierLaunchsCompleteLinesAreLoggedButNeverObservedOrPublished() async throws {
        var observed: [String] = []
        let clipboard = FakeDaemonClipboardWriter()
        let (launcher, runner, logs, cleanup) = try await relaunchedLauncher(observed: { observed.append($0) }, clipboard: clipboard)
        defer { cleanup() }

        let payload = Data("stale".utf8).base64EncodedString()
        runner.emitStdout("picky-host listening on 127.0.0.1:51400\nplain old line\n\u{001B}]52;c;\(payload)\u{0007}\n", launch: 0)

        #expect(launcher.hostEndpoint == nil)
        #expect(observed.isEmpty)
        #expect(clipboard.copiedTexts.isEmpty)
        let log = try String(contentsOf: logs.appendingPathComponent("agentd.stdout.log"))
        #expect(log.contains("plain old line"))
        #expect(!log.contains(payload))
    }

    @Test func anEarlierLaunchsStderrIsLoggedButNeverClassifiesTheCurrentLaunch() async throws {
        let (launcher, runner, logs, cleanup) = try await relaunchedLauncher()
        defer { cleanup() }

        runner.emitStderr("Error: listen EADDRINUSE: address already in use 127.0.0.1:17631\nPICKY_UNSUPPORTED_NODE:v18.0.0:required=22.19.0\n", launch: 0)

        #expect(launcher.state == .running)
        #expect(launcher.terminalFailure == nil)
        let status = try JSONDecoder().decode(PickyDaemonStatusSnapshot.self, from: Data(contentsOf: logs.appendingPathComponent("agentd.status.json")))
        #expect(status.lastFailureKind == nil)
        let log = try String(contentsOf: logs.appendingPathComponent("agentd.stderr.log"))
        #expect(log.contains("EADDRINUSE"))

        // The current launch's own stderr still classifies.
        runner.emitStderr("PICKY_UNSUPPORTED_NODE:v18.0.0:required=22.19.0\n", launch: 1)
        guard case .failedToStart = launcher.state else {
            Issue.record("Expected the current launch's unsupported Node to fail the start, got \(launcher.state)")
            return
        }
        #expect(launcher.terminalFailure?.cause == .nodeUnsupported)
    }

    @Test func primaryConfigurationScrubsLeakedChildEnv() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd, compiled: true)
        // development() leaves baseEnvironment nil so production launchers re-read the process
        // environment on every launch; inject the same dictionary to prove the scrub independently.
        let injectedEnv: [String: String] = [
            "PICKY_AGENTD_MODE": "child",
            "PICKY_AGENTD_SESSION_ID": "leaked",
            "PICKY_AGENTD_SESSION_CWD": "/leaked",
            "PICKY_AGENTD_PRIMARY_URL": "ws://leaked",
            "PICKY_AGENTD_ROOT": agentd.path,
            "PATH": "/usr/bin",
        ]
        var config = PickyAgentDaemonConfiguration.development(
            port: 17631, token: "tok", appSupportRoot: temp, defaultCwd: "/Users/test",
            environment: injectedEnv, bundleResourceURL: nil
        )
        config.baseEnvironment = injectedEnv
        let env = config.environment
        // The Host passes this environment to the primary unchanged and derives every child's from it.
        #expect(env["PICKY_AGENTD_MODE"] == "primary")
        #expect(env["PICKY_AGENTD_SESSION_ID"] == nil)
        #expect(env["PICKY_AGENTD_SESSION_CWD"] == nil)
        #expect(env["PICKY_AGENTD_PRIMARY_URL"] == nil)
        #expect(env["PICKY_AGENTD_PORT"] == "17631")
    }

    @Test func daemonEnvironmentAugmentsFinderStylePathForNodeAndPnpm() throws {
        let environment = PickyAgentDaemonConfiguration.augmentedExecutablePATH(from: [
            "HOME": "/Users/example",
            "PATH": "/usr/bin:/bin"
        ])

        let paths = environment.split(separator: ":").map(String.init)
        #expect(paths.contains("/Users/example/Library/pnpm"))
        #expect(paths.contains("/opt/homebrew/bin"))
        #expect(paths.contains("/usr/local/bin"))
        #expect(paths.filter { $0 == "/usr/bin" }.count == 1)
    }

    @Test func daemonEnvironmentPassesResolvedExecutablePiPathToAgentd() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-pi-\(UUID().uuidString)", isDirectory: true)
        let pi = temp.appendingPathComponent("custom-pi")
        try makeExecutableFile(at: pi)
        defer { try? FileManager.default.removeItem(at: temp) }
        var configuration = PickyAgentDaemonConfiguration(
            port: 19040,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            piBinaryPath: pi.path,
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        configuration.baseEnvironment = ["PATH": "/usr/bin"]

        #expect(configuration.environment["PICKY_PI_BINARY_PATH"] == pi.path)
    }

    @Test func daemonEnvironmentOmitsNonExecutablePiPath() {
        var configuration = PickyAgentDaemonConfiguration(
            port: 19041,
            token: "token-123",
            appSupportRoot: URL(fileURLWithPath: "/tmp/picky-support"),
            defaultCwd: "/tmp",
            piBinaryPath: "/tmp/missing-pi",
            runtime: nil,
            workingDirectory: URL(fileURLWithPath: "/tmp/agentd"),
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        configuration.baseEnvironment = [
            "PATH": "/usr/bin",
            "PICKY_PI_BINARY_PATH": "/tmp/stale-pi"
        ]

        #expect(configuration.environment["PICKY_PI_BINARY_PATH"] == nil)
    }

    @Test func primaryEnvironmentTrimsMainAgentModelAndKeepsPickleOverrides() throws {
        var configuration = PickyAgentDaemonConfiguration(
            port: 19017,
            token: "token-123",
            appSupportRoot: URL(fileURLWithPath: "/tmp/picky-support"),
            defaultCwd: "/Users/test/project",
            mainAgentCwd: "/Users/test/main",
            mainAgentModelPattern: "  anthropic/claude-sonnet  ",
            pickleAgentThinkingLevel: .high,
            pickleAgentModelPattern: "  openai/gpt-test  ",
            runtime: nil,
            workingDirectory: URL(fileURLWithPath: "/tmp/agentd"),
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        configuration.baseEnvironment = ["PATH": "/usr/bin"]

        let env = configuration.environment

        #expect(env["PICKY_AGENTD_MODE"] == "primary")
        #expect(env["PICKY_MAIN_AGENT_MODEL"] == "anthropic/claude-sonnet")
        #expect(env["PICKY_PICKLE_THINKING_LEVEL"] == "high")
        #expect(env["PICKY_PICKLE_MODEL"] == "openai/gpt-test")
    }

    @Test func missingOverrideNodeExecutableFailsWithActionableMessage() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let missingNode = temp.appendingPathComponent("missing-node")
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19026,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: missingNode,
            arguments: ["dist/index.js"],
            nodeSource: .override
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message == "PICKY_NODE_PATH=\(missingNode.path) is not executable. Unset the variable or point it to a Node 22.x binary.")
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func missingBundledNodeExecutableFailsWithActionableMessage() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let missingNode = temp.appendingPathComponent("agentd-runtime/bin/node")
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19027,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: missingNode,
            arguments: ["dist/index.js"],
            nodeSource: .bundled
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: temp.appendingPathComponent("Logs"))

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message == "Bundled Node at \(missingNode.path) is missing or not executable. Reinstall Picky.")
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func missingRequiredExecutableFailsFriendlyWithoutRestartLoop() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19006,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: false)
        )

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message.contains("node not found"))
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func nodeVersionValidationIsDeferredToAgentdStartup() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        var configuration = PickyAgentDaemonConfiguration(
            port: 19018,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        configuration.nodeSource = .external
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, version: "v22.11.0")
        )

        launcher.start()

        #expect(launcher.state == .running)
        #expect(runner.launchedConfiguration != nil)
        let snapshot = try decodeNodePreflight(at: temp.appendingPathComponent("Logs/agentd.node-preflight.json"))
        #expect(snapshot.status == "deferredToAgentd")
        #expect(snapshot.nodeSource == "external")
        #expect(snapshot.executablePath == "/usr/bin/env")
        #expect(snapshot.failureReason?.contains("process.versions.node") == true)
    }

    @Test func statusSnapshotRecordsRuntimeAndPortConflictClassification() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        var configuration = PickyAgentDaemonConfiguration(
            port: 17631,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: "mock",
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        configuration.nodeSource = .external
        let logs = temp.appendingPathComponent("Logs")
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: logs)

        launcher.start()
        runner.emitStderr("Error: listen EADDRINUSE: address already in use 127.0.0.1:17631\n")

        let snapshot = try decodeStatus(at: logs.appendingPathComponent("agentd.status.json"))
        #expect(snapshot.state == "running")
        #expect(snapshot.agentdRuntimeOverride == "mock")
        #expect(snapshot.nodeSource == "external")
        #expect(snapshot.executablePath == "/usr/bin/env")
        #expect(snapshot.workingDirectory == agentd.path)
        #expect(snapshot.lastFailureKind == "portConflict")
        #expect(snapshot.lastFailurePort == 17631)
        #expect(snapshot.lastFailureAt != nil)
    }

    @Test func unsupportedNodeDiagnosticStopsRestartLoopWithActionableState() async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19025,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, version: "v18.12.1")
        )

        launcher.start()
        runner.emitStderr("PICKY_UNSUPPORTED_NODE:18.12.1:required=22.19.0\n")
        runner.crash(code: 2)
        await drainMainActorHops()

        if case .failedToStart(let message) = launcher.state {
            #expect(message.contains("Node 18.12.1 is too old"))
            #expect(message.contains("22.19.0"))
        } else {
            Issue.record("Expected unsupported Node to become a terminal failedToStart state")
        }
    }

    @Test func supportedNodeVersionPassesPreflight() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19019,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, version: "v22.19.0")
        )

        launcher.start()

        #expect(launcher.state == .running)
        #expect(runner.launchedConfiguration != nil)
    }

    @Test func nodeVersionHelperProbeIsNotRequiredForDaemonWorkingDirectory() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd, compiled: true)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19022,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", agentd.appendingPathComponent("dist/index.js").path],
            requiredExecutableName: "node",
            requiredAgentdEntryPoint: "dist/index.js"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, probeResult: .timedOut(seconds: 5), requiredVersionWorkingDirectory: agentd)
        )

        launcher.start()

        #expect(launcher.state == .running)
        #expect(runner.launchedConfiguration != nil)
    }

    @Test func unknownNodeVersionDoesNotBlockLauncherPreflight() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19020,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, version: nil)
        )

        launcher.start()

        #expect(launcher.state == .running)
        #expect(runner.launchedConfiguration != nil)
    }

    @Test func timedOutNodeVersionHelperDoesNotBlockLauncherPreflight() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19023,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, probeResult: .timedOut(seconds: 5))
        )

        launcher.start()

        #expect(launcher.state == .running)
        let snapshot = try decodeNodePreflight(at: temp.appendingPathComponent("Logs/agentd.node-preflight.json"))
        #expect(snapshot.status == "deferredToAgentd")
        #expect(snapshot.nodePath == "/fake/bin/node")
        #expect(runner.launchedConfiguration != nil)
    }

    @Test func failedNodeVersionHelperDoesNotBlockLauncherPreflight() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        try makeAgentdPackage(at: temp)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19024,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"],
            requiredExecutableName: "node"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, probeResult: .failed(exitCode: 42, output: "shim failed"))
        )

        launcher.start()

        #expect(launcher.state == .running)
        let snapshot = try decodeNodePreflight(at: temp.appendingPathComponent("Logs/agentd.node-preflight.json"))
        #expect(snapshot.status == "deferredToAgentd")
        #expect(snapshot.version == nil)
        #expect(snapshot.outputPreview == nil)
        #expect(runner.launchedConfiguration != nil)
    }

    @Test func sourceModeStillRequiresNodeExecutable() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd, source: true)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19021,
            token: "token-123",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["pnpm", "--dir", agentd.path, "exec", "tsx", "src/index.ts"],
            requiredExecutableName: "pnpm",
            requiredAgentdEntryPoint: "src/index.ts"
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            executableChecker: FakeExecutableChecker(exists: true, version: nil, missingExecutables: ["node"])
        )

        launcher.start()

        if case .failedToStart(let message) = launcher.state {
            #expect(message.contains("node not found"))
        } else {
            Issue.record("Expected friendly failedToStart state")
        }
        #expect(runner.launchedConfiguration == nil)
    }

    @Test func stdoutLineObserverDeliversReadyLineEvenWhenChunkSplitsMidCodepoint() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        var observedLines: [String] = []
        let configuration = PickyAgentDaemonConfiguration(
            port: 19099,
            token: "tok",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: nil,
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            stdoutLineObserver: { observedLines.append($0) }
        )
        launcher.start()

        // Stream chunk 1: a complete ready line followed by a prefix that ends with the first
        // two bytes of a Korean codepoint ("\u{B300}" is 0xEB 0x8C 0x80 in UTF-8). Decoding the
        // chunk as a whole would fail; the line observer must still emit the ready line.
        let kor = "\u{B300}\u{AE30}".data(using: .utf8)!
        let chunk1 = Data("picky-agentd listening on 127.0.0.1:55555\nthinking ".utf8) + kor.prefix(2)
        runner.emitStdoutBytes(chunk1)
        #expect(observedLines == ["picky-agentd listening on 127.0.0.1:55555"])

        // Stream chunk 2: the rest of the multibyte codepoint + the second codepoint + LF. The
        // buffered prefix should now close into a complete UTF-8 line containing the Korean.
        let chunk2 = kor.suffix(from: 2) + Data(" complete\n".utf8)
        runner.emitStdoutBytes(chunk2)
        #expect(observedLines.last == "thinking \u{B300}\u{AE30} complete")
    }

    @Test func stdoutLineObserverIgnoresCarriageReturnsBeforeLF() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        var observedLines: [String] = []
        let configuration = PickyAgentDaemonConfiguration(
            port: 19100, token: "tok", appSupportRoot: temp, defaultCwd: "/tmp",
            runtime: nil, workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration, runner: runner,
            logDirectory: temp.appendingPathComponent("Logs"),
            stdoutLineObserver: { observedLines.append($0) }
        )
        launcher.start()
        runner.emitStdout("picky-agentd listening on 127.0.0.1:65535\r\n")
        #expect(observedLines == ["picky-agentd listening on 127.0.0.1:65535"])
    }

    @Test func writesStatusSnapshotOnEveryLifecycleTransition() async throws {
        let temp = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19200, token: "tok", appSupportRoot: temp, defaultCwd: "/tmp",
            runtime: nil, workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["node", "dist/index.js"]
        )
        let logsDir = temp.appendingPathComponent("Logs")
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration, runner: runner,
            logDirectory: logsDir
        )
        let statusURL = logsDir.appendingPathComponent("agentd.status.json")
        let primaryStatusURL = logsDir.appendingPathComponent("agentd.status.primary.json")

        launcher.start()
        #expect(FileManager.default.fileExists(atPath: primaryStatusURL.path))
        let runningSnapshot = try decodeStatus(at: statusURL)
        #expect(runningSnapshot.state == "running")
        #expect(runningSnapshot.role == "primary")
        #expect(runningSnapshot.port == 19200)
        #expect(runningSnapshot.lastRunningAt != nil)
        let roleSpecificRunningSnapshot = try decodeStatus(at: primaryStatusURL)
        #expect(roleSpecificRunningSnapshot == runningSnapshot)

        runner.crash(code: 137)
        // The launcher's termination handler hops to the MainActor via
        // `Task { @MainActor ... }`, so the status file is rewritten
        // asynchronously. Under the full parallel suite, a fixed number of
        // yields can still race with other MainActor-heavy tests, so poll until
        // the lifecycle snapshot advances.
        let crashedSnapshot = try await waitForStatus(at: statusURL) { snapshot in
            snapshot.state == "restarting" || snapshot.state == "crashed"
        }
        #expect(crashedSnapshot.state == "restarting" || crashedSnapshot.state == "crashed")

        launcher.stop()
        let stoppedSnapshot = try decodeStatus(at: statusURL)
        #expect(stoppedSnapshot.state == "stopped")
    }

    private func decodeStatus(at url: URL) throws -> PickyDaemonStatusSnapshot {
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(PickyDaemonStatusSnapshot.self, from: data)
    }

    private func decodeNodePreflight(at url: URL) throws -> PickyNodePreflightSnapshot {
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(PickyNodePreflightSnapshot.self, from: data)
    }

    private func isRestarting(_ state: PickyDaemonLifecycleState) -> Bool {
        if case .restarting = state { return true }
        return false
    }

    private func waitForState(
        of launcher: PickyAgentDaemonLauncher,
        timeout: TimeInterval = 10,
        matching predicate: (PickyDaemonLifecycleState) -> Bool
    ) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if predicate(launcher.state) { return }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        Issue.record("Timed out waiting for launcher state; last=\(launcher.state)")
    }

    /// The launcher's termination handler hops to the MainActor via `Task`.
    /// Yielding re-enqueues this test task behind hops that were already
    /// queued, so "state did not change" assertions can run after the hop
    /// without a fixed real-time sleep.
    private func drainMainActorHops() async {
        for _ in 0..<20 { await Task.yield() }
    }

    private func waitForStatus(
        at url: URL,
        timeout: TimeInterval = 10,
        matching predicate: (PickyDaemonStatusSnapshot) -> Bool
    ) async throws -> PickyDaemonStatusSnapshot {
        let deadline = Date().addingTimeInterval(timeout)
        var latest = try decodeStatus(at: url)
        while Date() < deadline {
            latest = try decodeStatus(at: url)
            if predicate(latest) { return latest }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        Issue.record("Timed out waiting for daemon status snapshot")
        return latest
    }

    @Test func stdoutLogRotatesWhenSizeExceedsThreshold() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let logs = temp.appendingPathComponent("Logs")
        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19030,
            token: "token-rotate",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: "mock",
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            runner: runner,
            logDirectory: logs,
            maxLogFileSize: 1024,
            maxLogRotations: 2
        )

        launcher.start()
        let chunk = String(repeating: "X", count: 600) + "\n"
        runner.emitStdout(chunk) // ~600B, under threshold
        runner.emitStdout(chunk) // ~1.2KB total, the third write triggers rotation
        runner.emitStdout("AFTER_FIRST_ROTATION\n")
        runner.emitStdout(String(repeating: "Y", count: 600) + "\n")
        runner.emitStdout(String(repeating: "Z", count: 600) + "\n")
        runner.emitStdout("AFTER_SECOND_ROTATION\n")

        let stdout = logs.appendingPathComponent("agentd.stdout.log")
        let backup1 = logs.appendingPathComponent("agentd.stdout.log.1")
        let backup2 = logs.appendingPathComponent("agentd.stdout.log.2")
        let backup3 = logs.appendingPathComponent("agentd.stdout.log.3")

        #expect(FileManager.default.fileExists(atPath: backup1.path))
        #expect(FileManager.default.fileExists(atPath: backup2.path))
        #expect(!FileManager.default.fileExists(atPath: backup3.path), "maxLogRotations=2 must cap at .2")

        let live = try String(contentsOf: stdout)
        #expect(live.contains("AFTER_SECOND_ROTATION"))
        let liveSize = (try FileManager.default.attributesOfItem(atPath: stdout.path)[.size] as? NSNumber)?.int64Value ?? 0
        #expect(liveSize <= 1024 + Int64(600 + 1))
    }

    @Test func startPurgesStaleChildSessionStatusFilesOlderThan24Hours() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launcher-\(UUID().uuidString)", isDirectory: true)
        let agentd = temp.appendingPathComponent("agentd", isDirectory: true)
        try makeAgentdPackage(at: agentd)
        let logs = temp.appendingPathComponent("Logs")
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)

        let stalePath = logs.appendingPathComponent("agentd.status.child-session-AAA.json")
        let freshPath = logs.appendingPathComponent("agentd.status.child-session-BBB.json")
        let unrelatedPath = logs.appendingPathComponent("agentd.status.primary.json")
        try "{}".write(to: stalePath, atomically: true, encoding: .utf8)
        try "{}".write(to: freshPath, atomically: true, encoding: .utf8)
        try "{}".write(to: unrelatedPath, atomically: true, encoding: .utf8)
        let twoDaysAgo = Date(timeIntervalSinceNow: -2 * 24 * 60 * 60)
        try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: stalePath.path)
        try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: unrelatedPath.path)

        let runner = FakeProcessRunner()
        let configuration = PickyAgentDaemonConfiguration(
            port: 19031,
            token: "token-purge",
            appSupportRoot: temp,
            defaultCwd: "/tmp",
            runtime: "mock",
            workingDirectory: agentd,
            executableURL: URL(fileURLWithPath: "/usr/bin/env"),
            arguments: ["node", "dist/index.js"]
        )
        let launcher = PickyAgentDaemonLauncher(configuration: configuration, runner: runner, logDirectory: logs)

        launcher.start()

        #expect(!FileManager.default.fileExists(atPath: stalePath.path))
        #expect(FileManager.default.fileExists(atPath: freshPath.path), "recent child-session status must be preserved")
        #expect(FileManager.default.fileExists(atPath: unrelatedPath.path), "non-child-session status files must be preserved even when stale")
    }
}

private func makeExecutableFile(at url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "#!/bin/sh\n".write(to: url, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
}

/// `hostEntry: false` leaves out the Host entry (`src/host/index.ts`, `dist/host/index.js`) the app
/// launches, to model a package built before the Host existed.
private func makeAgentdPackage(at url: URL, source: Bool = false, compiled: Bool = false, hostEntry: Bool = true) throws {
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    try "{}".write(to: url.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)

    if source {
        let src = url.appendingPathComponent("src", isDirectory: true)
        try FileManager.default.createDirectory(at: src, withIntermediateDirectories: true)
        try "console.log('source');\n".write(to: src.appendingPathComponent("index.ts"), atomically: true, encoding: .utf8)
        if hostEntry {
            try FileManager.default.createDirectory(at: src.appendingPathComponent("host", isDirectory: true), withIntermediateDirectories: true)
            try "console.log('host');\n".write(to: src.appendingPathComponent("host/index.ts"), atomically: true, encoding: .utf8)
        }
    }

    if compiled {
        let dist = url.appendingPathComponent("dist", isDirectory: true)
        try FileManager.default.createDirectory(at: dist, withIntermediateDirectories: true)
        try "console.log('compiled');\n".write(to: dist.appendingPathComponent("index.js"), atomically: true, encoding: .utf8)
        if hostEntry {
            try FileManager.default.createDirectory(at: dist.appendingPathComponent("host", isDirectory: true), withIntermediateDirectories: true)
            try "console.log('host');\n".write(to: dist.appendingPathComponent("host/index.js"), atomically: true, encoding: .utf8)
        }
    }
}

/// Real-process contract for daemon shutdown. Archiving a Pickle stops its
/// child daemon on the main actor; a Node process that ignores SIGTERM used to
/// freeze the whole app for the 2-second grace period.
struct PickyProcessRunnerTerminationTests {
    private func launchTermIgnoringProcess() throws -> (FoundationPickyProcessRunner, pid_t) {
        let temp = FileManager.default.temporaryDirectory
        let configuration = PickyAgentDaemonConfiguration(
            port: 0,
            token: "token",
            appSupportRoot: temp,
            defaultCwd: temp.path,
            workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/bin/sh"),
            arguments: ["-c", "trap '' TERM; while :; do sleep 0.1; done"]
        )
        let runner = FoundationPickyProcessRunner()
        try runner.launch(configuration: configuration, stdout: { _ in }, stderr: { _ in })
        let pid = try #require(runner.processIdentifier)
        // Give the shell time to install its trap before we signal it.
        Thread.sleep(forTimeInterval: 0.2)
        return (runner, pid)
    }

    private func isAlive(_ pid: pid_t) -> Bool { kill(pid, 0) == 0 }

    @Test func terminateReturnsImmediatelyAndStillKillsStubbornProcess() throws {
        let (runner, pid) = try launchTermIgnoringProcess()

        let started = Date()
        runner.terminate()
        #expect(Date().timeIntervalSince(started) < 0.5)
        #expect(isAlive(pid))

        let deadline = Date().addingTimeInterval(5)
        while isAlive(pid) && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
        #expect(!isAlive(pid))
    }

    @Test func terminateAndWaitForExitReturnsOnlyAfterProcessIsGone() throws {
        let (runner, pid) = try launchTermIgnoringProcess()

        runner.terminateAndWaitForExit()

        #expect(!isAlive(pid))
    }
}

/// Real-process contract for pipe handling. The Host's daemons keep writing to the pipes of the
/// process that launched them, and a Host that is restarted adopts them, so output that arrives
/// after the launching process exited (and after a relaunch replaced its pipes) must still be read.
struct PickyProcessRunnerPipeTests {
    private final class Collector: @unchecked Sendable {
        private let lock = NSLock()
        private var data = Data()
        private var emptyDeliveries = 0

        func receive(_ chunk: Data) {
            lock.lock(); defer { lock.unlock() }
            if chunk.isEmpty { emptyDeliveries += 1 } else { data.append(chunk) }
        }

        var text: String { lock.lock(); defer { lock.unlock() }; return String(decoding: data, as: UTF8.self) }
        var emptyChunkCount: Int { lock.lock(); defer { lock.unlock() }; return emptyDeliveries }
    }

    private final class ExitBox: @unchecked Sendable {
        private let lock = NSLock()
        private var code: Int32?
        func record(_ value: Int32) { lock.lock(); code = value; lock.unlock() }
        var value: Int32? { lock.lock(); defer { lock.unlock() }; return code }
    }

    private func configuration(script: String) -> PickyAgentDaemonConfiguration {
        let temp = FileManager.default.temporaryDirectory
        return PickyAgentDaemonConfiguration(
            port: 0, token: "token", appSupportRoot: temp, defaultCwd: temp.path, workingDirectory: temp,
            executableURL: URL(fileURLWithPath: "/bin/sh"), arguments: ["-c", script]
        )
    }

    private func wait(timeout: TimeInterval = 5, until predicate: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !predicate() && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
    }

    @Test func outputAfterTheProcessExitedAndAfterARelaunchIsStillRead() async throws {
        // The shell exits at once with 3; a background subshell it started keeps both pipes open and
        // writes a line 0.4 s later, the way a daemon the Host started outlives it.
        let runner = FoundationPickyProcessRunner()
        let exit = ExitBox()
        runner.terminationHandler = { exit.record($0) }
        let firstOut = Collector(), firstErr = Collector()
        try runner.launch(
            configuration: configuration(script: "(sleep 0.4; echo late; echo late-err >&2) & echo first; exit 3"),
            stdout: firstOut.receive, stderr: firstErr.receive
        )
        try await wait { exit.value != nil }
        #expect(exit.value == 3)

        // A relaunch replaces the runner's pipes while the first process's output is still pending.
        runner.terminationHandler = { _ in }
        let secondOut = Collector(), secondErr = Collector()
        try runner.launch(configuration: configuration(script: "echo second"), stdout: secondOut.receive, stderr: secondErr.receive)

        try await wait { firstOut.text.contains("late") && firstErr.text.contains("late-err") && secondOut.text.contains("second") }
        #expect(firstOut.text == "first\nlate\n")
        #expect(firstErr.text == "late-err\n")
        #expect(secondOut.text == "second\n")
    }

    private final class RunCounter: @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        func increment() { lock.lock(); count += 1; lock.unlock() }
        var value: Int { lock.lock(); defer { lock.unlock() }; return count }
    }

    @Test func aDrainedPipeRemovesItsHandlerAtEndOfFileInsteadOfSpinning() async throws {
        let pipe = Pipe()
        let out = Collector()
        let runs = RunCounter()
        FoundationPickyProcessRunner.drain(pipe, handlerDidRun: { runs.increment() }, into: out.receive)

        pipe.fileHandleForWriting.write(Data("hello\n".utf8))
        try await wait { out.text == "hello\n" }
        // End of file: the write end closes. The handler sees empty data once, then must be gone.
        try pipe.fileHandleForWriting.close()
        try await wait { pipe.fileHandleForReading.readabilityHandler == nil }
        #expect(pipe.fileHandleForReading.readabilityHandler == nil)

        // A handler left in place would keep firing on the closed pipe; the count must stand still.
        let runsAtEndOfFile = runs.value
        try await Task.sleep(nanoseconds: 300_000_000)
        #expect(runs.value == runsAtEndOfFile)
        #expect(runsAtEndOfFile >= 2, "one run for the data and one for end of file")
        #expect(out.text == "hello\n")
        #expect(out.emptyChunkCount == 0, "end of file is not delivered as data")
    }

    @Test func anExplicitTerminateStillDetachesImmediately() async throws {
        let runner = FoundationPickyProcessRunner()
        let out = Collector(), err = Collector()
        try runner.launch(configuration: configuration(script: "trap '' TERM; echo up; sleep 0.6; echo after-terminate"), stdout: out.receive, stderr: err.receive)
        try await wait { out.text == "up\n" }
        runner.terminateAndWaitForExit()
        try await Task.sleep(nanoseconds: 300_000_000)
        #expect(!out.text.contains("after-terminate"))
    }
}
