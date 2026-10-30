//
//  PickyCuaDriverProcess.swift
//  Picky
//
//  Owns the embedded Cua Driver child process (docs/device-control-design.md 8.5 and
//  docs/device-control-plan.md 7, items 8 and 2.6). It starts on the first request, never through
//  LaunchServices, always with telemetry and update checks off and every file the engine writes
//  under Picky's own support folder. It stops after five idle minutes and when the app ends.
//

import Foundation
import OSLog

/// Everything the child needs to start; split out so the spawn arguments are testable.
struct PickyCuaDriverLaunchPlan: Equatable {
    let executableURL: URL
    let arguments: [String]
    let environment: [String: String]
    let telemetryHome: URL
    let socketPath: String

    /// A Unix socket path must fit `sun_path`; the support folder can be long on a customized volume.
    static let maxSocketPathBytes = 104

    static func socketPath(in directory: URL, userID: uid_t = getuid()) -> String {
        let preferred = directory.appendingPathComponent("cua.sock").path
        if preferred.utf8.count < maxSocketPathBytes { return preferred }
        return "/tmp/picky-cua-\(userID).sock"
    }

    init(
        executableURL: URL,
        supportRoot: URL,
        hostBundleID: String,
        baseEnvironment: [String: String] = ProcessInfo.processInfo.environment,
        userID: uid_t = getuid()
    ) {
        self.executableURL = executableURL
        let home = supportRoot.appendingPathComponent("cua", isDirectory: true)
        telemetryHome = home
        socketPath = Self.socketPath(in: home, userID: userID)
        arguments = [
            "serve", "--embedded", "--socket", socketPath, "--no-overlay", "--no-permissions-gate",
            "--host-bundle-id", hostBundleID,
            // Picky is the trusted launcher: the executor asks the user before it attaches to a signed-in
            // Chromium window (plan decision 11), so the engine may attach to an existing profile.
            "--grant", "existing-profile",
            // The daemon reads its stdin and exits on EOF, so it ends with Picky even if Picky crashes.
            "--parent-liveness-stdio",
        ]
        // Start from the caller's environment so PATH and locale survive, then pin the privacy switches.
        var environment = baseEnvironment
        environment["CUA_DRIVER_EMBEDDED"] = "1"
        environment["DO_NOT_TRACK"] = "1"
        environment["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "false"
        environment["CUA_DRIVER_RS_UPDATE_CHECK"] = "false"
        environment["CUA_DRIVER_TELEMETRY_HOME"] = home.path
        // The flag alone is undocumented, and an engine that does not know a flag ignores it; the variable is the documented switch.
        environment["CUA_DRIVER_PARENT_LIVENESS_STDIN"] = "1"
        self.environment = environment
    }

    /// The pids of browsers the engine launched, kept next to its other files (`PickyCuaBrowserOrphanReaper`).
    static let browserRecordFileName = "browser-pids.json"

    /// Written before every start so a fresh machine never reports even its install once.
    static let telemetryConfig = Data(#"{"telemetry_enabled":false}"#.utf8)
}

@MainActor
final class PickyCuaDriverProcess: PickyCuaDriverCalling {
    nonisolated static let defaultIdleTimeout: TimeInterval = 5 * 60
    /// While the engine holds a connection to the user's own browser it stays this long, the time Cua keeps that
    /// connection idle. Chrome asks the user again for every new connection, and a new child is a new connection.
    nonisolated static let userBrowserIdleTimeout: TimeInterval = 30 * 60
    private static let startupTimeout: TimeInterval = 8
    private static let startupPollInterval: Duration = .milliseconds(100)

    private let locate: () -> URL?
    private let supportRoot: URL
    private let hostBundleID: String
    private let idleTimeout: TimeInterval
    private let userBrowserIdleTimeout: TimeInterval
    private let logger = PickyLog.logger(.agentClient)

    private var process: Process?
    /// Write end of the child's stdin. Held open for as long as the child should live; the system
    /// closes it when Picky exits for any reason, and the engine takes that EOF as "parent gone".
    private var livenessPipe: Pipe?
    private var plan: PickyCuaDriverLaunchPlan?
    private var idleTask: Task<Void, Never>?
    private var startTask: Task<PickyCuaDriverLaunchPlan, Error>?
    private var inFlightCalls = 0
    /// The running child attached to the user's own browser (`browser_prepare` with a strategy).
    private var holdsUserBrowser = false
    /// Counts child starts. A new child has none of the old one's sessions, windows, or snapshots, so a
    /// run that sees this change knows everything it learned from the engine is gone.
    private(set) var engineGeneration = 0

    init(
        locate: @escaping () -> URL? = { PickyCuaDriverLocator.locate() },
        supportRoot: URL = PickyAppSupport.defaultRoot(),
        hostBundleID: String = Bundle.main.bundleIdentifier ?? "com.jonghakseo.picky",
        idleTimeout: TimeInterval = PickyCuaDriverProcess.defaultIdleTimeout,
        userBrowserIdleTimeout: TimeInterval = PickyCuaDriverProcess.userBrowserIdleTimeout
    ) {
        self.locate = locate
        self.supportRoot = supportRoot
        self.hostBundleID = hostBundleID
        self.idleTimeout = idleTimeout
        self.userBrowserIdleTimeout = userBrowserIdleTimeout
    }

    var isEngineAvailable: Bool { locate() != nil }
    var isRunning: Bool { process?.isRunning == true }
    /// For diagnostics and the live smoke check; nil while no child runs.
    var processIdentifier: Int32? { process?.isRunning == true ? process?.processIdentifier : nil }
    var socketPath: String? { plan?.socketPath }

    // MARK: - PickyCuaDriverCalling

    nonisolated func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
        try await callOnMain(tool, arguments: arguments, timeout: timeout)
    }

    private func callOnMain(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
        inFlightCalls += 1
        idleTask?.cancel()
        defer {
            inFlightCalls -= 1
            if inFlightCalls == 0 { scheduleIdleStop() }
        }
        let plan = try await ensureRunning()
        let result: PickyCuaToolResult
        do {
            result = try await PickyCuaDriverClient(socketPath: plan.socketPath).call(tool, arguments: arguments, timeout: timeout)
        } catch PickyCuaDriverError.connectFailed(let detail) where !isRunning {
            // The child died between calls: the connection never opened, so nothing was sent and the
            // call may be repeated. A failure after the request was written is never replayed here.
            logger.error("Cua driver was not running at call time (\(detail, privacy: .public)); restarting once")
            let restarted = try await ensureRunning()
            result = try await PickyCuaDriverClient(socketPath: restarted.socketPath).call(tool, arguments: arguments, timeout: timeout)
            noteBrowser(from: result, tool: tool, arguments: arguments, plan: restarted)
            return result
        }
        noteBrowser(from: result, tool: tool, arguments: arguments, plan: plan)
        return result
    }

    /// A browser the engine launched outlives a killed engine, so its pid is kept until it is known gone.
    /// An attachment to the user's own browser (`strategy`) launched nothing, and its pid is the user's browser.
    private func noteBrowser(from result: PickyCuaToolResult, tool: String, arguments: [String: JSONValue], plan: PickyCuaDriverLaunchPlan) {
        if tool == "browser_prepare", arguments["strategy"] != nil, !result.isError { holdsUserBrowser = true }
        guard tool == "browser_prepare", arguments["strategy"] == nil, !result.isError, let pid = result.int("prepared_pid") else { return }
        orphanReaper(for: plan).record(pid: pid)
    }

    private func orphanReaper(for plan: PickyCuaDriverLaunchPlan) -> PickyCuaBrowserOrphanReaper {
        PickyCuaBrowserOrphanReaper(recordURL: plan.telemetryHome.appendingPathComponent(PickyCuaDriverLaunchPlan.browserRecordFileName))
    }

    // MARK: - Lifecycle

    private func ensureRunning() async throws -> PickyCuaDriverLaunchPlan {
        if let plan, isRunning { return plan }
        if let startTask { return try await startTask.value }
        let task = Task { @MainActor [weak self] () -> PickyCuaDriverLaunchPlan in
            guard let self else { throw PickyCuaDriverError.engineUnavailable("the app is shutting down") }
            return try await self.start()
        }
        startTask = task
        defer { startTask = nil }
        return try await task.value
    }

    private func start() async throws -> PickyCuaDriverLaunchPlan {
        guard let executable = locate() else {
            throw PickyCuaDriverError.engineUnavailable("no cua-driver binary (set \(PickyCuaDriverLocator.environmentKey) or bundle Contents/Helpers/cua-driver)")
        }
        let plan = PickyCuaDriverLaunchPlan(executableURL: executable, supportRoot: supportRoot, hostBundleID: hostBundleID)
        let fileManager = FileManager.default
        do {
            try fileManager.createDirectory(at: plan.telemetryHome, withIntermediateDirectories: true)
            try PickyCuaDriverLaunchPlan.telemetryConfig.write(to: plan.telemetryHome.appendingPathComponent("config.json"), options: .atomic)
            // A leftover socket from a crashed child would make the new daemon fail to bind.
            try? fileManager.removeItem(atPath: plan.socketPath)
        } catch {
            throw PickyCuaDriverError.engineUnavailable("could not prepare \(plan.telemetryHome.path): \(error.localizedDescription)")
        }

        // Any browser still alive from an earlier engine has no owner now.
        orphanReaper(for: plan).reap()

        let child = Process()
        child.executableURL = plan.executableURL
        child.arguments = plan.arguments
        child.environment = plan.environment
        let liveness = Pipe()
        child.standardInput = liveness
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        do {
            try child.run()
        } catch {
            throw PickyCuaDriverError.engineUnavailable("could not start cua-driver: \(error.localizedDescription)")
        }
        // The child owns the read end now; keep only the write end.
        try? liveness.fileHandleForReading.close()
        livenessPipe = liveness
        process = child
        engineGeneration += 1
        self.plan = plan
        logger.notice("Cua driver started pid=\(child.processIdentifier, privacy: .public)")

        let deadline = Date().addingTimeInterval(Self.startupTimeout)
        while Date() < deadline {
            if !child.isRunning {
                process = nil
                // Nothing reads this pipe any more; do not keep its write end open.
                try? livenessPipe?.fileHandleForWriting.close()
                livenessPipe = nil
                throw PickyCuaDriverError.engineUnavailable("cua-driver exited during startup (status \(child.terminationStatus))")
            }
            if PickyCuaDriverClient.canConnect(path: plan.socketPath) { return plan }
            try await Task.sleep(for: Self.startupPollInterval)
        }
        stop()
        throw PickyCuaDriverError.engineUnavailable("cua-driver did not open its socket in \(Int(Self.startupTimeout)) seconds")
    }

    private func scheduleIdleStop() {
        idleTask?.cancel()
        guard isRunning else { return }
        let timeout = holdsUserBrowser ? max(idleTimeout, userBrowserIdleTimeout) : idleTimeout
        idleTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(timeout))
            guard !Task.isCancelled, let self, self.inFlightCalls == 0 else { return }
            self.logger.notice("Cua driver idle for \(Int(timeout), privacy: .public)s; stopping")
            self.stop()
        }
    }

    /// How long the child gets to exit after SIGTERM before it is killed.
    nonisolated static let terminationGrace: TimeInterval = 1.5

    /// Stops the child and removes its socket. Safe to call when nothing runs. A child that ignores
    /// SIGTERM is killed after the grace period, without blocking the caller.
    func stop() {
        guard let child = detachChild() else { return }
        let pid = child.processIdentifier
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(Self.terminationGrace))
            // `isRunning` also guards against a recycled pid: it is false once this child was reaped.
            if child.isRunning { kill(pid, SIGKILL) }
        }
    }

    /// For app termination, where there is no run loop left to wait on: ends the child before returning.
    func stopForTermination(grace: TimeInterval = PickyCuaDriverProcess.terminationGrace) {
        guard let child = detachChild() else { return }
        let deadline = Date().addingTimeInterval(grace)
        while child.isRunning, Date() < deadline { usleep(20_000) }
        if child.isRunning { kill(child.processIdentifier, SIGKILL) }
        // The engine is gone; a browser it launched may not have followed it.
        if let plan { orphanReaper(for: plan).reap() }
    }

    /// Asks the child to end and forgets it. The caller decides how long to wait before killing.
    private func detachChild() -> Process? {
        idleTask?.cancel()
        idleTask = nil
        guard let child = process else { return nil }
        process = nil
        holdsUserBrowser = false
        // Closing the pipe is the engine's own "parent gone" signal; SIGTERM covers a build that predates it.
        try? livenessPipe?.fileHandleForWriting.close()
        livenessPipe = nil
        if child.isRunning { child.terminate() }
        if let plan { try? FileManager.default.removeItem(atPath: plan.socketPath) }
        return child
    }
}
