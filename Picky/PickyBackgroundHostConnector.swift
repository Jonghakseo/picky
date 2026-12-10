//
//  PickyBackgroundHostConnector.swift
//  Picky
//
//  The app's side of a background Host (docs/host-background-mode.md, U2): finds the Host that is already running through
//  `agentd-connection.json`, its process, and `hostStatus`; attaches to it when it runs this app's build; when it runs another,
//  has it retire once its work is done (docs/host-version-handover.md, release builds) or replaces it (development builds); and
//  starts one apart from the app when none runs. While attached it watches the Host's process, so the launcher can decide again
//  once the Host is gone. The launcher keeps the restart backoff and the failure classification it has for a Host it starts as
//  its child.
//

import Darwin
import Foundation

/// A running Host the app attached to.
struct PickyBackgroundHostAttachment: Equatable {
    var record: PickyHostConnectionRecord
    var status: PickyHostStatusEvent

    var endpoint: PickyHostEndpoint { record.endpoint }
}

enum PickyBackgroundHostError: Error, Equatable {
    /// The agentd package or Node is not where the launcher expects it; nothing was started.
    case preflight(PickyDaemonLaunchPreflightError)
    /// The process could not be started at all.
    case spawnFailed(String)
    /// The Host the app started ended before it wrote its connection file.
    case exitedBeforeReady(exitCode: Int32)
    /// No usable Host answered within the bound after one was started.
    case notReady(seconds: TimeInterval)
    /// The Host the app started reports another build: starting it again would not help.
    case buildMismatchAfterLaunch(hostBuildId: String)
    /// The Host the app started found the port taken by something that is no Host (it exits 0 and leaves only a log line).
    case portInUse(port: Int)
    /// A Host that does not hold this app's token runs here: another Picky's (a development build's own child Host, for
    /// example). The app never stops it by itself; the user decides.
    case otherHostRunning(PickyHostConnectionRecord)
    /// launchd did not run the Host: the agent needs the user's approval, `launchctl kickstart` failed, or no Host showed up
    /// in time. The launcher runs a Host of its own for the rest of this run.
    case launchAgentUnavailable(String)
    /// A Host of another build runs, and this build's runtime copy is in place (docs/host-version-handover.md): the launcher asks
    /// it to retire once its work is done and attaches to the Host launchd starts from the copy after it.
    case handoverNeeded(PickyHostConnectionRecord, PickyHostStatusEvent)

    var diagnosticsKind: String {
        switch self {
        case .preflight(let error): error.diagnosticsKind
        case .spawnFailed: "launchError"
        case .exitedBeforeReady: "hostExitedBeforeReady"
        case .notReady: "hostNotReady"
        case .buildMismatchAfterLaunch: "hostBuildMismatch"
        case .otherHostRunning: "otherHostRunning"
        case .portInUse: "portConflict"
        case .launchAgentUnavailable: "launchAgentUnavailable"
        case .handoverNeeded: "hostHandover"
        }
    }
}

/// What the app should do about the Host the connection file names. Pure, so the rules are tested without processes.
enum PickyBackgroundHostDecision: Equatable {
    case attach
    /// A Host runs but this app may not attach to it: stop it, then start this app's own.
    case replace(Reason)
    /// A Host that does not hold this app's token runs: another Picky's. Leave it alone and tell the user.
    case otherPickysHost
    /// No Host runs (no file, an unreadable file, or a process that is gone or no Host): start one.
    case launch

    enum Reason: Equatable {
        case otherBuild(String)
        /// A Host the app started as its child, or one of a lifetime this app does not know.
        case notBackground
    }

    static func decide(
        record: PickyHostConnectionRecord?,
        processAlive: Bool,
        appToken: String,
        status: PickyHostStatusEvent?,
        appBuildId: String
    ) -> PickyBackgroundHostDecision {
        guard let record, processAlive else { return .launch }
        guard record.token == appToken else { return .otherPickysHost }
        // A Host process holding this app's token that does not answer (still adopting its daemons, or stuck). A Host started
        // now either binds the port or finds that one and leaves it; the readiness wait then attaches once it answers, and a
        // Host that never does ends in the launcher's hostNotReady failure. It is not stopped: its build is unknown.
        guard let status else { return .launch }
        guard status.lifetime == .background else { return .replace(.notBackground) }
        guard PickyHostBuildIdentity.matches(appBuildId: appBuildId, hostBuildId: status.buildId) else {
            return .replace(.otherBuild(status.buildId))
        }
        return .attach
    }
}

/// Asks a Host for its status or to stop, over its `/host` endpoint. A seam for tests.
protocol PickyHostLifecycleQuerying {
    func status(endpoint: PickyHostEndpoint, token: String) async throws -> PickyHostStatusEvent
    /// `runId` is the run the caller means (the connection file's `hostRunId`): a Host that restarted meanwhile refuses it.
    func stop(endpoint: PickyHostEndpoint, token: String, runId: String?) async throws
}

/// Opens a short-lived `PickyHostClient` per question.
struct PickyHostClientLifecycleQuerier: PickyHostLifecycleQuerying {
    var connectionWait: TimeInterval = 3

    func status(endpoint: PickyHostEndpoint, token: String) async throws -> PickyHostStatusEvent {
        let client = makeClient(token: token)
        client.setEndpoint(endpoint)
        defer { client.stop() }
        return try await client.hostStatus()
    }

    func stop(endpoint: PickyHostEndpoint, token: String, runId: String?) async throws {
        let client = makeClient(token: token)
        client.setEndpoint(endpoint)
        defer { client.stop() }
        try await client.stopHost(runId: runId)
    }

    private func makeClient(token: String) -> PickyHostClient {
        var configuration = PickyHostClient.Configuration(token: token)
        configuration.connectionWait = connectionWait
        return PickyHostClient(configuration: configuration)
    }
}

final class PickyBackgroundHostConnector {
    struct Timing {
        /// How long a Host the app started has to write its connection file and answer `hostStatus`. Generous: a source
        /// run through pnpm and tsx compiles first.
        var readinessTimeout: TimeInterval = 45
        var readinessPollInterval: TimeInterval = 0.25
        /// How long a Host that was asked to stop has before it is signalled, and then killed.
        var stopGrace: TimeInterval = 5
        var killGrace: TimeInterval = 2
        var exitPollInterval: TimeInterval = 0.1
        /// How often an attached Host's process is checked.
        var watchInterval: TimeInterval = 1
        /// How long after the started Host exited 0 a Host it left the folder to must show itself (its pid file or its
        /// connection file) before the port is taken to be held by something else.
        var holderGrace: TimeInterval = 3
        /// The same for a Host launchd starts, whose exit the app does not see: from the wake on.
        var launchAgentHolderGrace: TimeInterval = 10
        /// How long a stop waits for a Host launchd may start again: its throttle after an unsuccessful exit is 10 s.
        var launchAgentRespawnWait: TimeInterval = 11
    }

    let appSupportRoot: URL
    let token: String
    let appBuildId: String
    private let fileManager: FileManager
    private let querier: PickyHostLifecycleQuerying
    private let spawner: PickyDetachedHostSpawning
    private let processes: PickyProcessProbing
    private let timing: Timing
    private let sleep: (TimeInterval) async -> Void
    private var watchTask: Task<Void, Never>?
    /// The process this connector started and is still waiting for: its process group holds the Host before the Host has
    /// written its connection file, so an update that comes meanwhile stops that group too.
    private var startingProcessGroup: Int32?
    let hostPort: Int
    private let portIsInUse: (Int) -> Bool
    /// Release builds (docs/host-background-mode.md, U3): launchd starts the Host from the registered LaunchAgent, and this
    /// wakes it. Without it the connector starts the Host itself, detached (development builds).
    var wakeLaunchAgent: (() async -> PickyBackgroundHostWakeResult)?
    /// Release builds (docs/host-version-handover.md): puts this build's runtime copy in place and points `Runtime/current` at it, so
    /// launchd starts the Host from outside the bundle. True when the copy of this build is in place. Without it (development builds)
    /// a Host of another build is stopped and replaced, as before the version handover.
    var prepareRuntime: (() async -> Bool)?

    init(
        appSupportRoot: URL,
        token: String,
        appBuildId: String,
        hostPort: Int = 17631,
        portIsInUse: @escaping (Int) -> Bool = PickyLoopbackPort.acceptsConnections,
        fileManager: FileManager = .default,
        querier: PickyHostLifecycleQuerying = PickyHostClientLifecycleQuerier(),
        spawner: PickyDetachedHostSpawning = PickyPosixDetachedHostSpawner(),
        processes: PickyProcessProbing = PickyDarwinProcessProbe(),
        timing: Timing = Timing(),
        sleep: @escaping (TimeInterval) async -> Void = { delay in
            try? await Task.sleep(nanoseconds: UInt64(max(delay, 0) * 1_000_000_000))
        }
    ) {
        self.appSupportRoot = appSupportRoot
        self.token = token
        self.appBuildId = appBuildId
        self.hostPort = hostPort
        self.portIsInUse = portIsInUse
        self.fileManager = fileManager
        self.querier = querier
        self.spawner = spawner
        self.processes = processes
        self.timing = timing
        self.sleep = sleep
    }

    /// Attaches to the running Host, or replaces or starts one first. `preflight` runs only before a start; `launch` gives
    /// what to start. Cancelling the task stops waiting; a Host already started keeps running.
    func establish(
        preflight: () throws -> Void,
        launch: () -> (executableURL: URL, arguments: [String], environment: [String: String], workingDirectory: URL)
    ) async -> Result<PickyBackgroundHostAttachment, PickyBackgroundHostError> {
        // Before any Host starts: launchd runs whatever `Runtime/current` names.
        let runtimeReady = await prepareRuntime?() ?? false
        let record = readRecord()
        let alive = record.map { processes.isRunningHost(pid: $0.pid) } ?? false
        var status: PickyHostStatusEvent?
        if let record, alive, record.token == token {
            status = try? await querier.status(endpoint: record.endpoint, token: token)
            // A Host still adopting its daemons does not know their work yet: nothing is decided about it until it does.
            let deadline = Date().addingTimeInterval(timing.readinessTimeout)
            while status?.adopting == true, Date() < deadline, !Task.isCancelled {
                await sleep(timing.readinessPollInterval)
                status = try? await querier.status(endpoint: record.endpoint, token: token)
            }
        }
        let decision = PickyBackgroundHostDecision.decide(record: record, processAlive: alive, appToken: token, status: status, appBuildId: appBuildId)
        pickyBackgroundHostLog("decision=\(decision) pid=\(record.map { String($0.pid) } ?? "none") hostBuild=\(status?.buildId ?? "unknown") appBuild=\(appBuildId)")
        if decision == .attach {
            guard let record, let status else { return .failure(.notReady(seconds: 0)) }
            return .success(PickyBackgroundHostAttachment(record: record, status: status))
        }
        var replacedPid: Int32?
        switch decision {
        case .attach:
            break
        case .replace(let reason):
            guard let record else { break }
            // A Host of another build finishes its work first, then launchd starts this build's copy in its place.
            if case .otherBuild = reason, runtimeReady, let status { return .failure(.handoverNeeded(record, status)) }
            await stopper.stop(record)
            // Its file may stay until the new Host writes its own; only the new Host's counts.
            replacedPid = record.pid
        case .otherPickysHost:
            guard let record else { break }
            return .failure(.otherHostRunning(record))
        case .launch:
            break
        }
        guard !Task.isCancelled else { return .failure(.notReady(seconds: 0)) }
        return await startHost(preflight: preflight, launch: launch, replacedPid: replacedPid)
    }

    private func startHost(
        preflight: () throws -> Void,
        launch: () -> (executableURL: URL, arguments: [String], environment: [String: String], workingDirectory: URL),
        replacedPid: Int32?
    ) async -> Result<PickyBackgroundHostAttachment, PickyBackgroundHostError> {
        do {
            try preflight()
        } catch let error as PickyDaemonLaunchPreflightError {
            return .failure(.preflight(error))
        } catch {
            return .failure(.spawnFailed(error.localizedDescription))
        }
        if let wakeLaunchAgent { return await startThroughLaunchAgent(wakeLaunchAgent, replacedPid: replacedPid) }
        let command = launch()
        let exit = PickySpawnedHostExit()
        let pid: Int32
        do {
            pid = try spawner.spawn(
                executableURL: command.executableURL,
                arguments: command.arguments,
                environment: command.environment,
                workingDirectory: command.workingDirectory,
                standardOutput: logURL("agentd.stdout.log"),
                standardError: logURL("agentd.stderr.log"),
                onExit: { code in exit.record(code) }
            )
        } catch {
            return .failure(.spawnFailed(error.localizedDescription))
        }
        pickyBackgroundHostLog("started detached host pid=\(pid)")
        // `setsid` made the started process the leader of its own group, which the Host joins.
        startingProcessGroup = pid
        defer { startingProcessGroup = nil }
        let deadline = Date().addingTimeInterval(timing.readinessTimeout)
        var exitedAt: Date?
        while Date() < deadline, !Task.isCancelled {
            if let ready = await startedHost(replacedPid: replacedPid) { return ready }
            // Code 0 is a second Host that found one running and left it: keep looking for that one's file, unless that one is
            // another Picky's (another token), which this app does not wait for.
            if let code = exit.code, code != 0 {
                return .failure(.exitedBeforeReady(exitCode: code))
            }
            if exit.code == 0, let record = folderHost().anotherPickys(token: token) {
                return .failure(.otherHostRunning(record))
            }
            if exit.code == 0 {
                // A background Host exits 0 beside one that holds the folder, and also when something that is no Host holds the
                // port (agentd host/main.ts). Wait for a starting Host only while its pid file names one.
                let since = exitedAt ?? Date()
                exitedAt = since
                if Date().timeIntervalSince(since) >= timing.holderGrace, folderHost().pidFileHost == nil {
                    if portIsInUse(hostPort) { return .failure(.portInUse(port: hostPort)) }
                    return .failure(.notReady(seconds: Date().timeIntervalSince(since)))
                }
            }
            await sleep(timing.readinessPollInterval)
        }
        return .failure(.notReady(seconds: timing.readinessTimeout))
    }

    /// The Host this connector started (or woke), once it wrote its connection file and answered.
    private func startedHost(replacedPid: Int32?) async -> Result<PickyBackgroundHostAttachment, PickyBackgroundHostError>? {
        guard let record = folderHost().ours(token: token), record.pid != replacedPid,
              let status = try? await querier.status(endpoint: record.endpoint, token: token) else { return nil }
        guard status.lifetime == .background, PickyHostBuildIdentity.matches(appBuildId: appBuildId, hostBuildId: status.buildId) else {
            return .failure(.buildMismatchAfterLaunch(hostBuildId: status.buildId))
        }
        return .success(PickyBackgroundHostAttachment(record: record, status: status))
    }

    /// Wakes the LaunchAgent's Host and waits for it like a Host this connector started. launchd's Host exits 0 beside
    /// something that is no Host holding the port, which the app cannot see: a port still taken once the grace is over with no
    /// Host in the pid file is that case.
    private func startThroughLaunchAgent(
        _ wake: () async -> PickyBackgroundHostWakeResult,
        replacedPid: Int32?
    ) async -> Result<PickyBackgroundHostAttachment, PickyBackgroundHostError> {
        switch await wake() {
        case .starting: break
        case .unavailable(let status): return .failure(.launchAgentUnavailable("agent \(status)"))
        case .failed(let message): return .failure(.launchAgentUnavailable(message))
        }
        pickyBackgroundHostLog("woke the launch agent's host")
        let since = Date()
        while Date().timeIntervalSince(since) < timing.readinessTimeout, !Task.isCancelled {
            if let ready = await startedHost(replacedPid: replacedPid) { return ready }
            if let record = folderHost().anotherPickys(token: token) {
                return .failure(.otherHostRunning(record))
            }
            if Date().timeIntervalSince(since) >= timing.launchAgentHolderGrace, folderHost().pidFileHost == nil, portIsInUse(hostPort) {
                return .failure(.portInUse(port: hostPort))
            }
            await sleep(timing.readinessPollInterval)
        }
        return .failure(.launchAgentUnavailable("no Host within \(Int(timing.readinessTimeout)) s"))
    }

    /// Lets go of the attached Host and stops it: `stopHost` with its run id, then signals after the grace. True when this
    /// app's Host is gone (or none ran).
    ///
    /// A Host launchd runs may not have written its connection file yet (just woken), or may be about to come back (it
    /// crashed, and KeepAlive starts it again after its 10 s throttle). With the LaunchAgent, a Host only in `host.pid` is
    /// signalled (SIGTERM is the Host's `stopHost`: exit 0, which launchd leaves stopped), and when none runs the stop waits
    /// out the throttle for one to show.
    func stopRunningHost() async -> Bool {
        stopWatching()
        let deadline = Date().addingTimeInterval(wakeLaunchAgent == nil ? 0 : timing.launchAgentRespawnWait)
        repeat {
            let folder = folderHost()
            if let record = folder.ours(token: token) {
                await stopper.stop(record)
                return !processes.isAlive(pid: record.pid)
            }
            // Not another Picky's Host that holds the folder (a development build's own, with another token in its file).
            if wakeLaunchAgent != nil, let pid = folder.unannouncedHost(token: token) {
                return await stopper.signal(pid: pid)
            }
            guard Date() < deadline, !Task.isCancelled else { return true }
            await sleep(timing.readinessPollInterval)
        } while true
    }

    /// Whether the attached Host runs outside `bundlePath` (from the runtime copy), so replacing the bundle does not touch it.
    /// False when it cannot be told: the caller then stops the Host before the bundle goes.
    func attachedHostRunsOutside(bundlePath: String) -> Bool {
        guard let record = folderHost().ours(token: token),
              let executable = processes.executablePath(pid: record.pid) else { return false }
        let bundle = URL(fileURLWithPath: bundlePath).resolvingSymlinksInPath().path
        return !URL(fileURLWithPath: executable).resolvingSymlinksInPath().path.hasPrefix(bundle + "/")
    }

    /// How the run the app was attached to ended, when it ended on request (agentd `host/last-exit.ts`); nil after a crash.
    func lastExitCode(ofRun runId: String) -> Int32? {
        struct LastExit: Decodable { var runId: String; var exitCode: Int32 }
        let url = appSupportRoot.appendingPathComponent("Host/last-exit.json")
        guard let data = fileManager.contents(atPath: url.path),
              let exit = try? JSONDecoder().decode(LastExit.self, from: data), exit.runId == runId else { return nil }
        return exit.exitCode
    }

    /// Calls `onLost` once, when the attached Host's process is gone. Replaces an earlier watch.
    func watch(_ attachment: PickyBackgroundHostAttachment, onLost: @escaping () -> Void) {
        stopWatching()
        let pid = attachment.record.pid
        let processes = processes
        let interval = timing.watchInterval
        let sleep = sleep
        watchTask = Task {
            while !Task.isCancelled {
                if !processes.isAlive(pid: pid) {
                    pickyBackgroundHostLog("attached host is gone pid=\(pid)")
                    onLost()
                    return
                }
                await sleep(interval)
            }
        }
    }

    func stopWatching() {
        watchTask?.cancel()
        watchTask = nil
    }

    /// For the moment before the app's bundle is replaced, where the caller cannot wait on the main actor for an answer:
    /// signals the Host, which runs the same stop as `stopHost` (every daemon signalled, killed after 1.5 s, exit 0), and
    /// blocks until its process is gone, killing it after the grace.
    func stopHostSynchronously() {
        stopWatching()
        // A Host still starting has no connection file yet: its whole group is stopped.
        if let group = startingProcessGroup {
            pickyBackgroundHostLog("stopping a starting host before relaunch group=\(group)")
            processes.signal(processGroup: group, SIGTERM)
            if !waitSynchronously(whileAlive: group, seconds: timing.stopGrace) { processes.signal(processGroup: group, SIGKILL) }
            startingProcessGroup = nil
        }
        // A Host launchd started that has not written its connection file yet.
        if readRecord() == nil, wakeLaunchAgent != nil, let pid = folderHost().pidFileHost {
            processes.signal(pid: pid, SIGTERM)
            if !waitSynchronously(whileAlive: pid, seconds: timing.stopGrace) { processes.signal(pid: pid, SIGKILL) }
            return
        }
        // Only this app's Host: another Picky's (another token) and a pid that is no Host now are left alone.
        guard let record = folderHost().ours(token: token) else { return }
        pickyBackgroundHostLog("stopping host before relaunch pid=\(record.pid)")
        processes.signal(pid: record.pid, SIGTERM)
        if waitSynchronously(whileAlive: record.pid, seconds: timing.stopGrace) { return }
        processes.signal(pid: record.pid, SIGKILL)
        _ = waitSynchronously(whileAlive: record.pid, seconds: timing.killGrace)
    }

    private func waitSynchronously(whileAlive pid: Int32, seconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while processes.isAlive(pid: pid) {
            if Date() >= deadline { return false }
            Thread.sleep(forTimeInterval: timing.exitPollInterval)
        }
        return true
    }

    private var stopper: PickyRunningHostStopper {
        PickyRunningHostStopper(querier: querier, processes: processes, timing: timing, sleep: sleep)
    }

    private func logURL(_ name: String) -> URL {
        appSupportRoot.appendingPathComponent("Logs", isDirectory: true).appendingPathComponent(name)
    }

    private func folderHost() -> PickySupportFolderHost {
        PickySupportFolderHost.current(appSupportRoot: appSupportRoot, fileManager: fileManager, processes: processes)
    }

    private func readRecord() -> PickyHostConnectionRecord? {
        try? PickyHostConnectionRecordReader.read(appSupportRoot: appSupportRoot, fileManager: fileManager).get()
    }
}

/// Stops a running Host and waits until its process is gone: `stopHost` first, then SIGTERM after the grace, then SIGKILL.
/// Shared by the background mode's replacement and by the user's "stop that work and start" in app-child mode.
struct PickyRunningHostStopper {
    let querier: PickyHostLifecycleQuerying
    let processes: PickyProcessProbing
    let timing: PickyBackgroundHostConnector.Timing
    let sleep: (TimeInterval) async -> Void

    func stop(_ record: PickyHostConnectionRecord) async {
        try? await querier.stop(endpoint: record.endpoint, token: record.token, runId: record.hostRunId)
        await waitForExit(pid: record.pid)
    }

    /// A Host that cannot be asked yet (no connection file): SIGTERM, which the Host handles as `stopHost`. True once it is gone.
    func signal(pid: Int32) async -> Bool {
        processes.signal(pid: pid, SIGTERM)
        await waitForExit(pid: pid)
        return !processes.isAlive(pid: pid)
    }

    /// Escalates only when the Host outlived its grace. A cancelled wait (the app is quitting) just stops waiting: the Host was
    /// asked to stop and finishes its own shutdown, stopping its daemons, instead of being killed in the middle of it.
    private func waitForExit(pid: Int32) async {
        if await waitWhileAlive(pid: pid, seconds: timing.stopGrace) { return }
        guard !Task.isCancelled else { return }
        pickyBackgroundHostLog("host did not stop in time pid=\(pid); signalling")
        processes.signal(pid: pid, SIGTERM)
        if await waitWhileAlive(pid: pid, seconds: timing.killGrace) { return }
        guard !Task.isCancelled else { return }
        processes.signal(pid: pid, SIGKILL)
        _ = await waitWhileAlive(pid: pid, seconds: timing.killGrace)
    }

    /// True once the process is gone, false when it still runs after `seconds`.
    private func waitWhileAlive(pid: Int32, seconds: TimeInterval) async -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while processes.isAlive(pid: pid) {
            if Date() >= deadline || Task.isCancelled { return false }
            await sleep(timing.exitPollInterval)
        }
        return true
    }
}

/// The exit code of the Host the app started, written from the reaper thread.
nonisolated private final class PickySpawnedHostExit: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Int32?

    func record(_ code: Int32) { lock.withLock { value = code } }
    var code: Int32? { lock.withLock { value } }
}

private func pickyBackgroundHostLog(_ message: String) {
    PickyLog.notice(.daemonLauncher, prefix: "🛠️ Picky background host —", message: message)
}

/// Whether something accepts TCP on 127.0.0.1:port now.
enum PickyLoopbackPort {
    nonisolated static func acceptsConnections(_ port: Int) -> Bool {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(port).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        return result == 0
    }
}
