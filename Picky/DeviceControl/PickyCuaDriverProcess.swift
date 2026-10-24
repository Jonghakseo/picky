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
        ]
        // Start from the caller's environment so PATH and locale survive, then pin the privacy switches.
        var environment = baseEnvironment
        environment["CUA_DRIVER_EMBEDDED"] = "1"
        environment["DO_NOT_TRACK"] = "1"
        environment["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "false"
        environment["CUA_DRIVER_RS_UPDATE_CHECK"] = "false"
        environment["CUA_DRIVER_TELEMETRY_HOME"] = home.path
        self.environment = environment
    }

    /// Written before every start so a fresh machine never reports even its install once.
    static let telemetryConfig = Data(#"{"telemetry_enabled":false}"#.utf8)
}

@MainActor
final class PickyCuaDriverProcess: PickyCuaDriverCalling {
    nonisolated static let defaultIdleTimeout: TimeInterval = 5 * 60
    private static let startupTimeout: TimeInterval = 8
    private static let startupPollInterval: Duration = .milliseconds(100)

    private let locate: () -> URL?
    private let supportRoot: URL
    private let hostBundleID: String
    private let idleTimeout: TimeInterval
    private let logger = PickyLog.logger(.agentClient)

    private var process: Process?
    private var plan: PickyCuaDriverLaunchPlan?
    private var idleTask: Task<Void, Never>?
    private var startTask: Task<PickyCuaDriverLaunchPlan, Error>?
    private var inFlightCalls = 0

    init(
        locate: @escaping () -> URL? = { PickyCuaDriverLocator.locate() },
        supportRoot: URL = PickyAppSupport.defaultRoot(),
        hostBundleID: String = Bundle.main.bundleIdentifier ?? "com.jonghakseo.picky",
        idleTimeout: TimeInterval = PickyCuaDriverProcess.defaultIdleTimeout
    ) {
        self.locate = locate
        self.supportRoot = supportRoot
        self.hostBundleID = hostBundleID
        self.idleTimeout = idleTimeout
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
        do {
            return try await PickyCuaDriverClient(socketPath: plan.socketPath).call(tool, arguments: arguments, timeout: timeout)
        } catch PickyCuaDriverError.connectionFailed(let detail) where !isRunning {
            // The child died between calls (not during this one: nothing was sent). Start it once more.
            logger.error("Cua driver was not running at call time (\(detail, privacy: .public)); restarting once")
            let restarted = try await ensureRunning()
            return try await PickyCuaDriverClient(socketPath: restarted.socketPath).call(tool, arguments: arguments, timeout: timeout)
        }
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

        let child = Process()
        child.executableURL = plan.executableURL
        child.arguments = plan.arguments
        child.environment = plan.environment
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        do {
            try child.run()
        } catch {
            throw PickyCuaDriverError.engineUnavailable("could not start cua-driver: \(error.localizedDescription)")
        }
        process = child
        self.plan = plan
        logger.notice("Cua driver started pid=\(child.processIdentifier, privacy: .public)")

        let deadline = Date().addingTimeInterval(Self.startupTimeout)
        while Date() < deadline {
            if !child.isRunning {
                process = nil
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
        let timeout = idleTimeout
        idleTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(timeout))
            guard !Task.isCancelled, let self, self.inFlightCalls == 0 else { return }
            self.logger.notice("Cua driver idle for \(Int(timeout), privacy: .public)s; stopping")
            self.stop()
        }
    }

    /// Stops the child and removes its socket. Safe to call when nothing runs.
    func stop() {
        idleTask?.cancel()
        idleTask = nil
        guard let child = process else { return }
        process = nil
        if child.isRunning { child.terminate() }
        if let plan { try? FileManager.default.removeItem(atPath: plan.socketPath) }
    }

    /// For app termination, where there is no run loop left to wait on: ends the child before returning.
    func stopForTermination(grace: TimeInterval = 1.5) {
        guard let child = process else { return }
        stop()
        let deadline = Date().addingTimeInterval(grace)
        while child.isRunning, Date() < deadline { usleep(20_000) }
        if child.isRunning { kill(child.processIdentifier, SIGKILL) }
    }
}
