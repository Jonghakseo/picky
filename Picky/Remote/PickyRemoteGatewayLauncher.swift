//
//  PickyRemoteGatewayLauncher.swift
//  Picky
//
//  Owns the remote gateway child process (`agentd/dist/gateway/main.js`).
//  Deliberately separate from the Pickle daemons: the gateway is not a
//  daemon role, it is the single process that accepts input from outside the
//  Mac and it must be startable and stoppable on its own.
//

import Darwin
import Foundation
import Security

/// Where the gateway entry point was found, and how to run it.
struct PickyRemoteGatewayCommand: Equatable {
    var executableURL: URL
    var arguments: [String]
    var workingDirectory: URL
    /// Executable that must be resolvable through PATH (`/usr/bin/env` form).
    var requiredExecutableName: String?
}

enum PickyRemoteGatewayLaunchError: LocalizedError, Equatable {
    case gatewayNotBuilt(String)
    case runtimeNotFound(String)
    case missingExecutable(String)

    var errorDescription: String? {
        switch self {
        case .gatewayNotBuilt:
            L10n.t("settings.remote.error.notBuilt")
        case .runtimeNotFound(let path):
            L10n.t("settings.remote.error.runtimeMissing", path)
        case .missingExecutable(let name):
            L10n.t("settings.remote.error.missingExecutable", name)
        }
    }
}

enum PickyRemoteGatewayCommandResolver {
    /// Mirrors `PickyAgentDaemonConfiguration`'s runtime resolution so the
    /// gateway always runs out of the same agentd tree as the daemons.
    static func resolve(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        fileManager: FileManager = .default
    ) throws -> PickyRemoteGatewayCommand {
        let location = PickyAgentdRootResolver.resolveRuntimeLocation(
            environment: environment,
            bundleResourceURL: bundleResourceURL,
            fileManager: fileManager
        )
        switch location {
        case .externalSource(let root):
            // Development tree: dist/ may be stale or absent, so prefer the
            // compiled entry when it exists and fall back to tsx otherwise.
            let compiled = root.appendingPathComponent("dist/gateway/main.js")
            if fileManager.fileExists(atPath: compiled.path) {
                return nodeCommand(
                    entryPoint: compiled,
                    root: root,
                    environment: environment,
                    bundleResourceURL: bundleResourceURL,
                    fileManager: fileManager
                )
            }
            let source = root.appendingPathComponent("src/gateway/main.ts")
            guard fileManager.fileExists(atPath: source.path) else {
                throw PickyRemoteGatewayLaunchError.gatewayNotBuilt(compiled.path)
            }
            return PickyRemoteGatewayCommand(
                executableURL: URL(fileURLWithPath: "/usr/bin/env"),
                arguments: ["pnpm", "--dir", root.path, "exec", "tsx", "src/gateway/main.ts"],
                workingDirectory: root,
                requiredExecutableName: "pnpm"
            )
        case .externalCompiled(let root), .bundled(let root):
            let compiled = root.appendingPathComponent("dist/gateway/main.js")
            guard fileManager.fileExists(atPath: compiled.path) else {
                throw PickyRemoteGatewayLaunchError.gatewayNotBuilt(compiled.path)
            }
            return nodeCommand(
                entryPoint: compiled,
                root: root,
                environment: environment,
                bundleResourceURL: bundleResourceURL,
                fileManager: fileManager
            )
        case .missingExternal(let root), .missingBundled(let root):
            throw PickyRemoteGatewayLaunchError.runtimeNotFound(root.path)
        }
    }

    private static func nodeCommand(
        entryPoint: URL,
        root: URL,
        environment: [String: String],
        bundleResourceURL: URL?,
        fileManager: FileManager
    ) -> PickyRemoteGatewayCommand {
        switch PickyAgentDaemonConfiguration.resolveNodeExecutable(
            bundleResourceURL: bundleResourceURL,
            environment: environment,
            fileManager: fileManager
        ) {
        case .absolute(let nodeURL, _):
            return PickyRemoteGatewayCommand(
                executableURL: nodeURL,
                arguments: [entryPoint.path],
                workingDirectory: root,
                requiredExecutableName: nil
            )
        case .viaEnv:
            return PickyRemoteGatewayCommand(
                executableURL: URL(fileURLWithPath: "/usr/bin/env"),
                arguments: ["node", entryPoint.path],
                workingDirectory: root,
                requiredExecutableName: "node"
            )
        }
    }

    /// Environment handed to the gateway. The hub token never touches disk or
    /// the command line; it exists only here and in the hub client.
    /// `webEnabled` false closes every web route; the gateway then serves only the
    /// hub socket for the messenger channels (docs/remote-messenger-plan.md decision 4).
    /// The messenger bot token is never here: it goes over the hub socket.
    static func environment(
        port: Int,
        hubToken: String,
        appSupportRoot: URL,
        webEnabled: Bool = true,
        base: [String: String] = ProcessInfo.processInfo.environment
    ) -> [String: String] {
        var env = base
        env["PICKY_GATEWAY_PORT"] = String(port)
        env["PICKY_GATEWAY_WEB"] = webEnabled ? "1" : "0"
        env["PICKY_GATEWAY_HUB_TOKEN"] = hubToken
        env["PICKY_APP_SUPPORT_DIR"] = appSupportRoot.path
        env["PICKY_AGENTD_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        env["PATH"] = PickyAgentDaemonConfiguration.augmentedExecutablePATH(from: base)
        return env
    }

    /// 32 random bytes, base64url without padding so it survives any env/header
    /// round trip unescaped.
    nonisolated static func randomHubToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        if SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) != errSecSuccess {
            bytes = (0..<32).map { _ in UInt8.random(in: UInt8.min...UInt8.max) }
        }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Lifecycle states the settings UI renders.
enum PickyRemoteGatewayState: Equatable {
    case stopped
    case starting
    case running(port: Int)
    case failed(String)

    var isActive: Bool {
        switch self {
        case .starting, .running: true
        case .stopped, .failed: false
        }
    }
}

/// What the launcher does when the gateway process exits. Pulled out of the
/// launcher so the "a busy port stops the restart loop" rule can be read and
/// tested without a process.
enum PickyRemoteGatewayExitDecision: Equatable {
    /// Nobody asked for a gateway anymore.
    case stopped
    /// The port is taken; retrying on a schedule would only repeat the failure.
    case portInUse(port: Int)
    case restart(status: Int32)

    static func resolve(status: Int32, desiredPort: Int?, reportedPortConflict: Int?) -> Self {
        guard let desiredPort else { return .stopped }
        if let reportedPortConflict { return .portInUse(port: reportedPortConflict) }
        if status == PickyRemoteGatewayLauncher.portInUseExitStatus { return .portInUse(port: desiredPort) }
        return .restart(status: status)
    }
}

/// Waiting for a SIGTERM'd gateway to go away. Separate from the launcher so
/// the escalation can be exercised without spawning Node.
enum PickyRemoteGatewayTermination {
    nonisolated static let gracePeriod: TimeInterval = 2.0
    nonisolated static let pollInterval: TimeInterval = 0.05

    /// Polls `isRunning` until the grace period runs out. Returns `true` when
    /// the process is still alive and therefore needs SIGKILL.
    nonisolated static func needsKillAfterGracePeriod(
        isRunning: () -> Bool,
        now: () -> Date = Date.init,
        sleep: (TimeInterval) -> Void = { Thread.sleep(forTimeInterval: $0) }
    ) -> Bool {
        let deadline = now().addingTimeInterval(gracePeriod)
        while isRunning() && now() < deadline {
            sleep(pollInterval)
        }
        return isRunning()
    }
}

@MainActor
final class PickyRemoteGatewayLauncher {
    /// `picky-gateway listening on 127.0.0.1:<port>` marks readiness.
    static let readyLinePrefix = "picky-gateway listening on 127.0.0.1:"
    /// Printed by the gateway on its own stderr line when the port is taken.
    static let portInUseLinePrefix = "PICKY_GATEWAY_PORT_IN_USE:"
    /// The exit code that goes with it, for the case where stderr was lost.
    nonisolated static let portInUseExitStatus: Int32 = 3
    private static let maxLogFileSize: Int64 = 5 * 1024 * 1024
    private static let maxLogRotations = 3
    private static let restartBackoffSeconds: [TimeInterval] = [1, 2, 5, 10, 30]

    private(set) var state: PickyRemoteGatewayState = .stopped {
        didSet { if state != oldValue { onStateChange?(state) } }
    }
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?

    private let logDirectory: URL
    private let fileManager: FileManager
    /// How the gateway entry point is found. Injectable so a test can run the
    /// real process out of a known agentd tree; production keeps the resolver.
    private let resolveCommand: () throws -> PickyRemoteGatewayCommand
    private var process: Process?
    private var restartTask: Task<Void, Never>?
    private var consecutiveFailures = 0
    private var stdoutBuffer: [UInt8] = []
    private var stderrBuffer: [UInt8] = []
    /// One open writer per log file for the launcher's lifetime; the size cap is judged from
    /// the file itself (see `PickyRotatingLogFile`).
    private var logFiles: [String: PickyRotatingLogFile] = [:]
    private var launchGeneration = 0
    private var desiredPort: Int?
    private var desiredToken: String?
    private var desiredAppSupportRoot: URL?
    private var desiredWebEnabled = true
    private var stdoutPipe: Pipe?
    private var stderrPipe: Pipe?
    /// Set from the gateway's own stderr marker. Cleared on every `start`, so a
    /// settings change is what lets the launcher try again.
    private var reportedPortConflict: Int?
    /// A process told to stop that has not exited yet. It still holds the port,
    /// so a new launch waits for it instead of failing with "port in use".
    private var exitingProcess: Process?
    /// Set while a launch waits for `exitingProcess`; it launches anyway once the
    /// SIGTERM grace period and the SIGKILL that follows it should be over.
    private var exitWaitTask: Task<Void, Never>?

    init(
        appSupportRoot: URL = PickyAppSupport.defaultRoot(),
        fileManager: FileManager = .default,
        resolveCommand: @escaping () throws -> PickyRemoteGatewayCommand = {
            try PickyRemoteGatewayCommandResolver.resolve()
        }
    ) {
        self.logDirectory = appSupportRoot.appendingPathComponent("Logs", isDirectory: true)
        self.fileManager = fileManager
        self.resolveCommand = resolveCommand
    }

    var isRunning: Bool { process?.isRunning == true }

    var hubToken: String? { desiredToken }

    func start(port: Int, hubToken: String, appSupportRoot: URL, webEnabled: Bool) {
        desiredWebEnabled = webEnabled
        desiredPort = port
        desiredToken = hubToken
        desiredAppSupportRoot = appSupportRoot
        consecutiveFailures = 0
        reportedPortConflict = nil
        launch()
    }

    func stop() {
        shutdown(waitForExit: false)
    }

    /// Called on app termination. Same as `stop()` but waits for the gateway's
    /// own cleanup, with SIGKILL as the deadline so quitting can never hang on
    /// a gateway stuck in its SIGTERM handler.
    func stopAndWaitForExit() {
        shutdown(waitForExit: true)
    }

    private func shutdown(waitForExit: Bool) {
        desiredPort = nil
        desiredToken = nil
        desiredAppSupportRoot = nil
        restartTask?.cancel()
        restartTask = nil
        exitWaitTask?.cancel()
        exitWaitTask = nil
        launchGeneration &+= 1
        terminateProcess(waitForExit: waitForExit)
        if waitForExit, let exiting = exitingProcess {
            exitingProcess = nil
            if exiting.isRunning { Self.escalateTermination(of: exiting) }
        }
        state = .stopped
    }

    private func terminateProcess(waitForExit: Bool = false) {
        // Detach the pipes first: a handler left attached keeps firing into the
        // next launch's generation check and holds the file handles open.
        stdoutPipe?.fileHandleForReading.readabilityHandler = nil
        stderrPipe?.fileHandleForReading.readabilityHandler = nil
        stdoutPipe = nil
        stderrPipe = nil
        let running = process
        self.process = nil
        guard let running, running.isRunning else { return }
        if waitForExit {
            running.terminationHandler = nil
            running.terminate()
            Self.escalateTermination(of: running)
            return
        }
        let id = ObjectIdentifier(running)
        running.terminationHandler = { _ in
            Task { @MainActor [weak self] in self?.exitingProcessDidExit(id) }
        }
        exitingProcess = running
        running.terminate()
        DispatchQueue.global(qos: .utility).async { Self.escalateTermination(of: running) }
    }

    private func exitingProcessDidExit(_ id: ObjectIdentifier) {
        guard let exitingProcess, ObjectIdentifier(exitingProcess) == id else { return }
        self.exitingProcess = nil
        guard let exitWaitTask else { return }
        exitWaitTask.cancel()
        self.exitWaitTask = nil
        launch()
    }

    /// True when the launch has to wait for the previous process to let go of the port.
    /// The wait is bounded: the escalation kills that process after the grace period,
    /// and a launch after the bound is no worse than one without the wait.
    private func deferLaunchUntilPreviousExit() -> Bool {
        guard let exiting = exitingProcess else { return false }
        guard exiting.isRunning else {
            exitingProcess = nil
            return false
        }
        guard exitWaitTask == nil else { return true }
        let bound = PickyRemoteGatewayTermination.gracePeriod + 1
        exitWaitTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(bound * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            self.exitWaitTask = nil
            self.exitingProcess = nil
            self.launch()
        }
        return true
    }

    /// Blocks the calling thread, so the non-waiting path runs it off-main.
    nonisolated private static func escalateTermination(of process: Process) {
        guard PickyRemoteGatewayTermination.needsKillAfterGracePeriod(isRunning: { process.isRunning }) else { return }
        Darwin.kill(process.processIdentifier, SIGKILL)
        process.waitUntilExit()
    }

    private func launch() {
        guard let port = desiredPort, let token = desiredToken, let appSupportRoot = desiredAppSupportRoot else { return }
        terminateProcess()
        state = .starting
        if deferLaunchUntilPreviousExit() { return }
        stdoutBuffer.removeAll(keepingCapacity: true)
        stderrBuffer.removeAll(keepingCapacity: true)

        let command: PickyRemoteGatewayCommand
        do {
            command = try resolveCommand()
        } catch {
            state = .failed(error.localizedDescription)
            return
        }

        try? fileManager.createDirectory(at: logDirectory, withIntermediateDirectories: true)

        let process = Process()
        process.executableURL = command.executableURL
        process.arguments = command.arguments
        process.currentDirectoryURL = command.workingDirectory
        process.environment = PickyRemoteGatewayCommandResolver.environment(
            port: port,
            hubToken: token,
            appSupportRoot: appSupportRoot,
            webEnabled: desiredWebEnabled
        )

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe
        launchGeneration &+= 1
        let generation = launchGeneration
        // Readability handlers run on a background queue; the relay batches their output onto
        // the main actor instead of creating one Task per chunk.
        let stdoutRelay = PickyDaemonOutputRelay { [weak self] data in
            self?.handleStdout(data, generation: generation)
        }
        let stderrRelay = PickyDaemonOutputRelay { [weak self] data in
            self?.handleStderr(data, generation: generation)
        }
        stdoutPipe.fileHandleForReading.readabilityHandler = { @Sendable handle in
            stdoutRelay.receive(handle.availableData)
        }
        stderrPipe.fileHandleForReading.readabilityHandler = { @Sendable handle in
            stderrRelay.receive(handle.availableData)
        }
        self.stdoutPipe = stdoutPipe
        self.stderrPipe = stderrPipe
        process.terminationHandler = { [weak self] finished in
            let status = finished.terminationStatus
            Task { @MainActor [weak self] in self?.handleExit(status: status, generation: generation) }
        }

        do {
            try process.run()
            self.process = process
        } catch {
            self.process = nil
            state = .failed(error.localizedDescription)
            scheduleRestart()
        }
    }

    private func handleStdout(_ data: Data, generation: Int) {
        guard generation == launchGeneration else { return }
        append(data, to: "gateway.stdout.log")
        stdoutBuffer.append(contentsOf: data)
        while let newlineIndex = stdoutBuffer.firstIndex(of: 0x0A) {
            let lineBytes = Array(stdoutBuffer[..<newlineIndex])
            stdoutBuffer.removeSubrange(0...newlineIndex)
            let trimmed = lineBytes.last == 0x0D ? Array(lineBytes.dropLast()) : lineBytes
            guard let line = String(bytes: trimmed, encoding: .utf8) else { continue }
            if let port = Self.readyPort(from: line) {
                consecutiveFailures = 0
                state = .running(port: port)
            }
        }
    }

    private func handleStderr(_ data: Data, generation: Int) {
        append(data, to: "gateway.stderr.log")
        guard generation == launchGeneration else { return }
        stderrBuffer.append(contentsOf: data)
        while let newlineIndex = stderrBuffer.firstIndex(of: 0x0A) {
            let lineBytes = Array(stderrBuffer[..<newlineIndex])
            stderrBuffer.removeSubrange(0...newlineIndex)
            let trimmed = lineBytes.last == 0x0D ? Array(lineBytes.dropLast()) : lineBytes
            guard let line = String(bytes: trimmed, encoding: .utf8) else { continue }
            if let port = Self.portInUse(from: line) { reportedPortConflict = port }
        }
    }

    static func readyPort(from line: String) -> Int? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix(readyLinePrefix) else { return nil }
        return Int(trimmed.dropFirst(readyLinePrefix.count).prefix(while: \.isNumber))
    }

    static func portInUse(from line: String) -> Int? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix(portInUseLinePrefix) else { return nil }
        return Int(trimmed.dropFirst(portInUseLinePrefix.count).prefix(while: \.isNumber))
    }

    private func handleExit(status: Int32, generation: Int) {
        guard generation == launchGeneration else { return }
        process = nil
        switch PickyRemoteGatewayExitDecision.resolve(
            status: status,
            desiredPort: desiredPort,
            reportedPortConflict: reportedPortConflict
        ) {
        case .stopped:
            state = .stopped
        case .portInUse(let port):
            // Restarting into an occupied port just repeats the message every
            // 30 seconds. The user has to free the port or pick another one.
            state = .failed(L10n.t("settings.remote.error.portInUse", String(port)))
        case .restart(let status):
            state = .failed(L10n.t("settings.remote.error.exited", String(status)))
            scheduleRestart()
        }
    }

    private func scheduleRestart() {
        guard desiredPort != nil else { return }
        let index = min(consecutiveFailures, Self.restartBackoffSeconds.count - 1)
        let delay = Self.restartBackoffSeconds[index]
        consecutiveFailures += 1
        restartTask?.cancel()
        restartTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled, let self, self.desiredPort != nil else { return }
            self.launch()
        }
    }

    // MARK: - Logs

    private func append(_ data: Data, to fileName: String) {
        logFile(named: fileName).append(data)
    }

    private func logFile(named fileName: String) -> PickyRotatingLogFile {
        if let existing = logFiles[fileName] { return existing }
        let created = PickyRotatingLogFile(
            url: logDirectory.appendingPathComponent(fileName),
            maxSize: Self.maxLogFileSize,
            maxRotations: Self.maxLogRotations,
            fileManager: fileManager
        )
        logFiles[fileName] = created
        return created
    }
}
