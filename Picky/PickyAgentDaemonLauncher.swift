//
//  PickyAgentDaemonLauncher.swift
//  Picky
//
//  Child-process supervisor for local picky-agentd.
//

import Combine
import Darwin
import Foundation

struct PickyAgentDaemonConfiguration: Equatable {
    var port: Int
    var token: String
    var appSupportRoot: URL
    var defaultCwd: String
    var mainAgentCwd: String = FileManager.default.homeDirectoryForCurrentUser.path
    var mainAgentThinkingLevel: PickyMainAgentThinkingLevel = .medium
    var mainAgentModelPattern: String = ""
    var pickleAgentThinkingLevel: PickyPickleAgentThinkingLevel = .automatic
    var pickleAgentModelPattern: String = ""
    var piBinaryPath: String = ""
    var piCodingAgentDir: String = ""
    var runtime: String?
    var workingDirectory: URL
    var executableURL: URL
    var arguments: [String]
    var nodeSource: PickyNodeSource = .absent
    /// The app bundle ships its own Node runtime (`agentd-runtime`), so a launch
    /// that fell back to PATH node means the shipped runtime is broken, not that
    /// this is a developer setup. Packages built with `PICKY_SKIP_NODE_BUNDLE=1`
    /// carry no such directory.
    var bundleShipsNodeRuntime = false
    var requiredExecutableName: String? = nil
    var requiredAgentdEntryPoint: String? = nil
    /// The app launches the Host, and the Host starts the daemon entry, so a package missing
    /// either one cannot run.
    var requiredHostEntryPoint: String? = nil
    var missingAgentdPackageMessage: String? = nil
    var missingAgentdEntryPointMessage: String? = nil
    /// Optional override for the host process env used as the base of `environment`. Tests
    /// inject a deterministic dictionary so they can prove that scrub logic (removing
    /// `PICKY_AGENTD_SESSION_*` from the primary's environment, etc.) actually drops keys that
    /// exist in the source env. Production callers leave this nil so the `environment` getter
    /// re-reads `ProcessInfo.processInfo.environment` on every launch (a launcher restart picks
    /// up env changes).
    var baseEnvironment: [String: String]? = nil
    /// Whether the Host ends with the app or runs on its own (docs/host-background-mode.md). `development` leaves it at
    /// `appChild`; the app sets it from `PickyHostLifetimeMode.resolve` together with the background Host's own token.
    var hostLifetime: PickyHostLifetimeMode = .appChild
    /// The build id a running background Host must report for the app to attach to it (`PickyHostBuildIdentity`).
    var expectedHostBuildId: String = PickyHostBuildIdentity.developmentPrefix

    /// Made once per app launch, not per Host launch: a Host the launcher restarts during this run gets the same
    /// value, a later app run (even one that reuses this pid) gets another. The Host uses it to tell which
    /// sessions its children were started for in this run, so only those get a child again.
    static let appRunID = UUID().uuidString

    static func development(
        port: Int = 17631,
        token: String = UUID().uuidString,
        appSupportRoot: URL = PickyAppSupport.defaultRoot(),
        defaultCwd: String = FileManager.default.homeDirectoryForCurrentUser.path,
        mainAgentCwd: String = FileManager.default.homeDirectoryForCurrentUser.path,
        mainAgentThinkingLevel: PickyMainAgentThinkingLevel = .medium,
        mainAgentModelPattern: String = "",
        pickleAgentThinkingLevel: PickyPickleAgentThinkingLevel = .automatic,
        pickleAgentModelPattern: String = "",
        piBinaryPath: String = "",
        piCodingAgentDir: String = "",
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        fileManager: FileManager = .default
    ) -> PickyAgentDaemonConfiguration {
        let location = PickyAgentdRootResolver.resolveRuntimeLocation(
            environment: environment,
            bundleResourceURL: bundleResourceURL,
            fileManager: fileManager
        )
        return Self.configuration(
            for: location,
            port: port,
            token: token,
            appSupportRoot: appSupportRoot,
            defaultCwd: defaultCwd,
            mainAgentCwd: mainAgentCwd,
            mainAgentThinkingLevel: mainAgentThinkingLevel,
            mainAgentModelPattern: mainAgentModelPattern,
            pickleAgentThinkingLevel: pickleAgentThinkingLevel,
            pickleAgentModelPattern: pickleAgentModelPattern,
            piBinaryPath: piBinaryPath,
            piCodingAgentDir: piCodingAgentDir,
            runtime: environment["PICKY_AGENTD_RUNTIME"],
            environment: environment,
            bundleResourceURL: bundleResourceURL,
            fileManager: fileManager
        )
        // Intentionally do not stash `environment` as baseEnvironment: the lazy
        // daemonConfiguration in PickyApp.swift is built once at app launch, and capturing the
        // env dictionary here would freeze the launcher's environment view to the app-start
        // snapshot. Leave baseEnvironment nil so the getter keeps reading
        // ProcessInfo.processInfo.environment on every launch. Tests that need a deterministic
        // env can set baseEnvironment directly on the returned configuration before reading
        // `environment`.
    }

    private static func configuration(
        for location: PickyAgentdRuntimeLocation,
        port: Int,
        token: String,
        appSupportRoot: URL,
        defaultCwd: String,
        mainAgentCwd: String,
        mainAgentThinkingLevel: PickyMainAgentThinkingLevel,
        mainAgentModelPattern: String,
        pickleAgentThinkingLevel: PickyPickleAgentThinkingLevel,
        pickleAgentModelPattern: String,
        piBinaryPath: String,
        piCodingAgentDir: String,
        runtime: String?,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        bundleResourceURL: URL? = Bundle.main.resourceURL,
        fileManager: FileManager = .default,
        baseEnvironment: [String: String]? = nil
    ) -> PickyAgentDaemonConfiguration {
        func nodeCommand(entryPoint: String) -> (URL, [String], String?, PickyNodeSource) {
            let resolvedNode = resolveNodeExecutable(
                bundleResourceURL: bundleResourceURL,
                environment: environment,
                fileManager: fileManager
            )
            switch resolvedNode {
            case .absolute(let nodeURL, let source):
                return (nodeURL, [entryPoint], nil, nodeSource(for: source))
            case .viaEnv:
                return (URL(fileURLWithPath: "/usr/bin/env"), ["node", entryPoint], "node", .external)
            }
        }

        switch location {
        case .externalSource(let root):
            var config = PickyAgentDaemonConfiguration(
                port: port,
                token: token,
                appSupportRoot: appSupportRoot,
                defaultCwd: defaultCwd,
                mainAgentCwd: mainAgentCwd,
                mainAgentThinkingLevel: mainAgentThinkingLevel,
                mainAgentModelPattern: mainAgentModelPattern,
                pickleAgentThinkingLevel: pickleAgentThinkingLevel,
                pickleAgentModelPattern: pickleAgentModelPattern,
                piBinaryPath: piBinaryPath,
                piCodingAgentDir: piCodingAgentDir,
                runtime: runtime,
                workingDirectory: root,
                executableURL: URL(fileURLWithPath: "/usr/bin/env"),
                arguments: ["pnpm", "--dir", root.path, "exec", "tsx", "src/host/index.ts"],
                requiredExecutableName: "pnpm",
                requiredAgentdEntryPoint: "src/index.ts",
                requiredHostEntryPoint: "src/host/index.ts"
            )
            config.baseEnvironment = baseEnvironment
            return config
        case .externalCompiled(let root), .bundled(let root):
            let entryPoint = root.appendingPathComponent("dist/host/index.js").path
            let command = nodeCommand(entryPoint: entryPoint)
            var config = PickyAgentDaemonConfiguration(
                port: port,
                token: token,
                appSupportRoot: appSupportRoot,
                defaultCwd: defaultCwd,
                mainAgentCwd: mainAgentCwd,
                mainAgentThinkingLevel: mainAgentThinkingLevel,
                mainAgentModelPattern: mainAgentModelPattern,
                pickleAgentThinkingLevel: pickleAgentThinkingLevel,
                pickleAgentModelPattern: pickleAgentModelPattern,
                piBinaryPath: piBinaryPath,
                piCodingAgentDir: piCodingAgentDir,
                runtime: runtime,
                workingDirectory: root,
                executableURL: command.0,
                arguments: command.1,
                nodeSource: command.3,
                bundleShipsNodeRuntime: shipsNodeRuntime(bundleResourceURL: bundleResourceURL, fileManager: fileManager),
                requiredExecutableName: command.2,
                requiredAgentdEntryPoint: "dist/index.js",
                requiredHostEntryPoint: "dist/host/index.js"
            )
            config.baseEnvironment = baseEnvironment
            return config
        case .missingExternal(let root):
            let message = "PICKY_AGENTD_ROOT does not contain a runnable picky-agentd package at \(root.path). Expected src/index.ts for development or dist/index.js for a compiled runtime."
            let command = nodeCommand(entryPoint: root.appendingPathComponent("dist/host/index.js").path)
            var config = PickyAgentDaemonConfiguration(
                port: port,
                token: token,
                appSupportRoot: appSupportRoot,
                defaultCwd: defaultCwd,
                mainAgentCwd: mainAgentCwd,
                mainAgentThinkingLevel: mainAgentThinkingLevel,
                mainAgentModelPattern: mainAgentModelPattern,
                pickleAgentThinkingLevel: pickleAgentThinkingLevel,
                pickleAgentModelPattern: pickleAgentModelPattern,
                piBinaryPath: piBinaryPath,
                piCodingAgentDir: piCodingAgentDir,
                runtime: runtime,
                workingDirectory: root,
                executableURL: command.0,
                arguments: command.1,
                nodeSource: command.3,
                requiredExecutableName: command.2,
                requiredAgentdEntryPoint: "dist/index.js",
                requiredHostEntryPoint: "dist/host/index.js",
                missingAgentdPackageMessage: message,
                missingAgentdEntryPointMessage: message
            )
            config.baseEnvironment = baseEnvironment
            return config
        case .missingBundled(let root):
            let message = "Bundled picky-agentd was not found in app resources at \(root.path). Package Picky with scripts/package-signed-app.sh or set PICKY_AGENTD_ROOT to a local agentd directory."
            let command = nodeCommand(entryPoint: root.appendingPathComponent("dist/host/index.js").path)
            var config = PickyAgentDaemonConfiguration(
                port: port,
                token: token,
                appSupportRoot: appSupportRoot,
                defaultCwd: defaultCwd,
                mainAgentCwd: mainAgentCwd,
                mainAgentThinkingLevel: mainAgentThinkingLevel,
                mainAgentModelPattern: mainAgentModelPattern,
                pickleAgentThinkingLevel: pickleAgentThinkingLevel,
                pickleAgentModelPattern: pickleAgentModelPattern,
                piBinaryPath: piBinaryPath,
                piCodingAgentDir: piCodingAgentDir,
                runtime: runtime,
                workingDirectory: root,
                executableURL: command.0,
                arguments: command.1,
                nodeSource: command.3,
                requiredExecutableName: command.2,
                requiredAgentdEntryPoint: "dist/index.js",
                requiredHostEntryPoint: "dist/host/index.js",
                missingAgentdPackageMessage: message,
                missingAgentdEntryPointMessage: message
            )
            config.baseEnvironment = baseEnvironment
            return config
        }
    }

    var environment: [String: String] {
        var env = baseLaunchEnvironment()
        applyPrimaryEnvironment(to: &env)
        if let runtime { env["PICKY_AGENTD_RUNTIME"] = runtime }
        applyPersistedSettingsEnvironment(to: &env)
        return env
    }

    /// This configuration outlives individual daemon processes. Read settings at launch
    /// so a restart neither restores an old name nor re-enables irreversible deletion.
    private func applyPersistedSettingsEnvironment(to env: inout [String: String]) {
        let settings = PickySettingsStore(appSupportRoot: appSupportRoot).load()
        env["PICKY_ARCHIVED_PICKLE_AUTO_DELETE"] = settings.archivedPickleAutoDeleteEnabled ? "1" : "0"
        env["PICKY_MAIN_AGENT_DISPLAY_NAME"] = PickyMainAgentNamePolicy.displayName(settings.mainAgentDisplayName)
    }

    private func baseLaunchEnvironment() -> [String: String] {
        var env = baseEnvironment ?? ProcessInfo.processInfo.environment
        env["PATH"] = Self.augmentedExecutablePATH(from: env)
        env["PICKY_AGENTD_TOKEN"] = token
        env["PICKY_HOST_LIFETIME"] = hostLifetime.hostLifetimeValue
        switch hostLifetime {
        case .appChild:
            env["PICKY_AGENTD_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        case .background:
            // A background Host must not end with this app.
            env.removeValue(forKey: "PICKY_AGENTD_PARENT_PID")
        }
        env["PICKY_APP_RUN_ID"] = Self.appRunID
        // The Host writes it into agentd-connection.json as `appVersion`, which `picky status` shows.
        env["PICKY_APP_VERSION"] = AppBundleConfiguration.stringValue(forKey: "CFBundleShortVersionString")
        env["PICKY_APP_SUPPORT_DIR"] = appSupportRoot.path
        let resolvedPi = PickyPiInstallation.resolve(
            preferences: PickyPiInstallationPreferences(binaryPath: piBinaryPath, codingAgentDir: piCodingAgentDir),
            environment: env
        )
        let piAgentDir = resolvedPi.codingAgentDirURL
        env[PickyPiInstallation.environmentAgentDirKey] = piAgentDir.path
        env.removeValue(forKey: "PICKY_PI_BINARY_PATH")
        if let binaryURL = resolvedPi.binaryURL,
           Self.isExecutableRegularFile(atPath: binaryURL.path) {
            env["PICKY_PI_BINARY_PATH"] = binaryURL.path
        }
        let piBinPath = piAgentDir.appendingPathComponent("bin", isDirectory: true).path
        if !(env["PATH"] ?? "").split(separator: ":").contains(Substring(piBinPath)) {
            env["PATH"] = "\(piBinPath):\(env["PATH"] ?? "")"
        }
        return env
    }

    private func applyPrimaryEnvironment(to env: inout [String: String]) {
        // PICKY_AGENTD_MODE is set first so the bootstrap's mode parser sees a deterministic
        // value regardless of any leaked env from the host shell (the primary must scrub
        // child-mode env to avoid accidentally booting in the wrong role). The Host derives each
        // Pickle child's environment from this one.
        env["PICKY_AGENTD_MODE"] = "primary"
        env["PICKY_AGENTD_PORT"] = String(port)
        env["PICKY_DEFAULT_CWD"] = defaultCwd
        env["PICKY_MAIN_AGENT_CWD"] = mainAgentCwd
        env["PICKY_MAIN_AGENT_THINKING_LEVEL"] = mainAgentThinkingLevel.rawValue
        applyMainAgentModelEnvironment(to: &env)
        applyPickleAgentEnvironment(to: &env)
        // Scrub any leaked child-only env so a primary never falls into child mode by
        // accident if the user's shell happened to export them.
        env.removeValue(forKey: "PICKY_AGENTD_SESSION_ID")
        env.removeValue(forKey: "PICKY_AGENTD_SESSION_CWD")
        env.removeValue(forKey: "PICKY_AGENTD_PRIMARY_URL")
    }

    private func applyMainAgentModelEnvironment(to env: inout [String: String]) {
        let trimmedMainAgentModel = mainAgentModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedMainAgentModel.isEmpty {
            env["PICKY_MAIN_AGENT_MODEL"] = trimmedMainAgentModel
        } else {
            env.removeValue(forKey: "PICKY_MAIN_AGENT_MODEL")
        }
    }

    private func applyPickleAgentEnvironment(to env: inout [String: String]) {
        let trimmedPickleModel = pickleAgentModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedPickleModel.isEmpty {
            env["PICKY_PICKLE_MODEL"] = trimmedPickleModel
        } else {
            env.removeValue(forKey: "PICKY_PICKLE_MODEL")
        }
        if let thinkingLevel = pickleAgentThinkingLevel.agentdValue {
            env["PICKY_PICKLE_THINKING_LEVEL"] = thinkingLevel
        } else {
            env.removeValue(forKey: "PICKY_PICKLE_THINKING_LEVEL")
        }
    }

    private static func nodeSource(for resolvedSource: PickyResolvedNodeExecutable.Source) -> PickyNodeSource {
        switch resolvedSource {
        case .override:
            return .override
        case .bundled:
            return .bundled
        }
    }

    /// The packaging script creates `Resources/agentd-runtime` only when it bundles Node.
    static func shipsNodeRuntime(bundleResourceURL: URL?, fileManager: FileManager = .default) -> Bool {
        guard let bundleResourceURL else { return false }
        var isDirectory: ObjCBool = false
        return fileManager.fileExists(
            atPath: bundleResourceURL.appendingPathComponent("agentd-runtime").path, isDirectory: &isDirectory
        ) && isDirectory.boolValue
    }

    static func resolveNodeExecutable(
        bundleResourceURL: URL?,
        environment: [String: String],
        fileManager: FileManager = .default
    ) -> PickyResolvedNodeExecutable {
        if let raw = environment["PICKY_NODE_PATH"], !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let url = URL(fileURLWithPath: NSString(string: raw).expandingTildeInPath)
            if isExecutableRegularFile(atPath: url.path, fileManager: fileManager) {
                return .absolute(url, source: .override)
            }
            pickyDaemonLog("PICKY_NODE_PATH=\(raw) is not an executable file; falling back to bundled/PATH lookup.")
        }

        if let resources = bundleResourceURL {
            let bundled = resources
                .appendingPathComponent("agentd-runtime")
                .appendingPathComponent("bin")
                .appendingPathComponent("node")
            if isExecutableRegularFile(atPath: bundled.path, fileManager: fileManager) {
                return .absolute(bundled, source: .bundled)
            }
        }

        return .viaEnv
    }

    /// `FileManager.isExecutableFile(atPath:)` returns true for searchable directories on macOS,
    /// so any directory at the candidate path would be mistakenly accepted as a Node binary.
    /// Require a regular file in addition to the executable bit.
    static func isExecutableRegularFile(atPath path: String, fileManager: FileManager = .default) -> Bool {
        var isDirectory: ObjCBool = false
        guard fileManager.fileExists(atPath: path, isDirectory: &isDirectory), !isDirectory.boolValue else {
            return false
        }
        return fileManager.isExecutableFile(atPath: path)
    }

    static func augmentedExecutablePATH(from environment: [String: String]) -> String {
        let home = environment["HOME"] ?? FileManager.default.homeDirectoryForCurrentUser.path
        var paths = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
        let fallbackPaths = [
            "\(home)/Library/pnpm",
            environment["PNPM_HOME"],
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin"
        ].compactMap { $0 }

        for path in fallbackPaths where !paths.contains(path) {
            paths.append(path)
        }
        return paths.joined(separator: ":")
    }
}

@MainActor
final class PickyAgentDaemonLauncher: ObservableObject {
    @Published private(set) var state: PickyDaemonLifecycleState = .stopped
    /// Why the launcher stopped trying, once `state` has become a final `.failedToStart`
    /// (node missing or too old, port taken, restart limit reached). `nil` while the daemon
    /// is starting, running, or still being restarted; `start()` and `stop()` clear it. It is
    /// set before `state` changes, so an observer of `state` always sees the matching cause.
    @Published private(set) var terminalFailure: PickyDaemonTerminalFailure?
    /// Where the Host currently listens, once it has printed its `picky-host listening` line.
    /// Cleared at every launch and when the process goes away, so an observer never connects to
    /// the port of a Host that is gone. The primary's own readiness line is separate.
    @Published private(set) var hostEndpoint: PickyHostEndpoint?
    /// Set while a Host of the previous build finishes its work after an update (docs/host-version-handover.md); the HUD notice and
    /// the Hub card show it with "Switch now".
    @Published private(set) var hostHandover: PickyHostHandoverPhase?

    /// Background mode becomes `appChild` for the rest of the run when the LaunchAgent cannot run the Host (`continueAsAppChild`).
    private(set) var configuration: PickyAgentDaemonConfiguration
    private let runner: PickyProcessRunning
    private let logDirectory: URL
    private let fileManager: FileManager
    private let executableChecker: PickyExecutableChecking
    private let clipboardWriter: PickyClipboardWriting
    /// Filters the current launch's stdout. Replaced at every launch so an unfinished escape
    /// sequence of one launch never leaks into the next.
    private var stdoutInterceptor: PickyTerminalOutputInterceptor
    /// Filters stdout of earlier launches that is still draining. It never writes to the clipboard:
    /// only the current launch's daemon may ask for that.
    private var staleStdoutInterceptor = PickyTerminalOutputInterceptor(clipboardWriter: PickyDiscardingClipboardWriter())
    private let stdoutLineObserver: ((String) -> Void)?
    // Byte-level buffer so chunks that split mid-UTF-8-codepoint or mid-line do not drop a
    // ready-announce line. We only decode bytes once a full newline-terminated slice arrives.
    private var stdoutLineBufferBytes: [UInt8] = []
    // A pathological child that never emits a newline must not be able to grow the line
    // buffer without bound. Past this many buffered bytes we drop everything currently
    // buffered and synthesize a single `<dropped N bytes>` marker so callers (and the line
    // observer) can see that something went wrong. The cap is generous enough to never
    // affect normal usage (Pi log lines are well under 4 KB).
    private static let stdoutLineBufferLimit = 1_048_576
    /// Size threshold (bytes) at which `agentd.stdout.log` / `agentd.stderr.log`
    /// rotate. Files at or above this size are renamed to `<file>.1` (and the
    /// existing rotated backups shift one step) before the next write. With
    /// the default of 50 MiB and 3 backups, total on-disk cap per stream is
    /// roughly 200 MiB. Override via the init parameter for tests.
    static let defaultMaxLogFileSize: Int64 = 50 * 1024 * 1024
    /// Number of rotated backups to keep alongside the live log file. Set to
    /// 0 to truncate without keeping history.
    static let defaultMaxLogRotations = 3
    /// Files older than this are pruned from `logDirectory` on launcher
    /// start. Targets stale `agentd.status.child-session-*.json` snapshots
    /// that Pickle daemons leave behind when they exit.
    private static let staleStatusFileAge: TimeInterval = 24 * 60 * 60
    private let maxLogFileSize: Int64
    private let maxLogRotations: Int
    /// Log writers keep their file open for the launcher's lifetime and judge the size cap from
    /// the file itself, so launchers that share `Logs/` still keep each file under the cap.
    private var logFiles: [String: PickyRotatingLogFile] = [:]
    /// Consecutive restarts allowed before the launcher gives up. The counter resets after a
    /// run that stayed up for `restartBackoffResetUptime`, so only a crash loop reaches it.
    /// With the 1s doubling backoff, five restarts span about 31 seconds.
    nonisolated static let defaultMaxRestartAttempts = 5
    private let maxRestartAttempts: Int
    private var restartTask: Task<Void, Never>?
    private var attempts = 0
    private var intentionallyStopped = false
    private var terminalLaunchFailureMessage: String?
    private var stderrDiagnosticBuffer = ""
    /// Wallclock instant of the most recent `.running` transition. Persisted
    /// into the on-disk status snapshot so diagnostics can spot a daemon that
    /// started successfully but stalled before the handshake.
    private var lastRunningAt: Date?
    private var lastFailureKind: String?
    private var lastFailurePort: Int?
    private var lastFailureAt: Date?
    /// On-disk path of the status snapshot JSON used by the diagnostics
    /// bundle. Lives alongside `agentd.stderr.log` / `agentd.stdout.log` so
    /// users do not have to opt into anything extra to surface it.
    private static let legacyStatusSnapshotFileName = "agentd.status.json"
    private static let nodePreflightSnapshotFileName = "agentd.node-preflight.json"
    private static let minimumSupportedNodeVersion = "22.19.0"
    private static let unsupportedNodeToken = "PICKY_UNSUPPORTED_NODE"
    private static let stderrDiagnosticBufferLimit = 8_192
    private static let restartBackoffResetUptime: TimeInterval = 30
    private let now: () -> Date
    /// Injection seam for the restart backoff wait so tests can fire a
    /// scheduled restart without waiting wall-clock time. Defaults to
    /// `Task.sleep` in production.
    private let restartSleep: (TimeInterval) async -> Void
    /// Monotonic tag for each launch so a delayed termination callback from a
    /// previously stopped/replaced process cannot mutate the current launch's
    /// state (e.g. mark a freshly started daemon as crashed).
    private var launchGeneration = 0
    /// Generation of the process that has actually started and not yet reported
    /// termination. `state` cannot answer this: `stop()` reports `.stopped`
    /// immediately while Node is still shutting down, and a Pickle daemon keeps
    /// writing its session file until the process is really gone.
    private var liveProcessGeneration: Int?
    /// Set in background mode (`configuration.hostLifetime`): the Host is not this launcher's child, and the connector finds,
    /// starts, and watches it instead of the process runner.
    private var backgroundConnector: PickyBackgroundHostConnector?
    /// Called when this run gives up on the background Host and runs its own (`continueAsAppChild`).
    var onContinueAsAppChild: (() -> Void)?
    /// Release builds wake the LaunchAgent's Host instead of starting one detached (`PickyBackgroundHostConnector`).
    func useLaunchAgent(_ wake: @escaping () async -> PickyBackgroundHostWakeResult) {
        backgroundConnector?.wakeLaunchAgent = wake
    }
    /// Release builds put this build's runtime copy in place before a Host starts (`PickyHostRuntimeMaintenance`), which also lets
    /// a Host of another build finish its work instead of being stopped.
    func useRuntimeCopy(_ prepare: @escaping () async -> Bool) {
        backgroundConnector?.prepareRuntime = prepare
    }
    private var backgroundTask: Task<Void, Never>?
    private var handoverCoordinator: PickyHostHandoverCoordinator?
    private var handoverClient: PickyHostHandoverControlling?
    /// The `/host` connection to a Host of another build (`PickyHostClient`); tests stand in for it.
    private let makeHandoverHost: (PickyHostConnectionRecord, String) -> PickyHostHandoverControlling
    /// The background Host this launcher is attached to, for the status snapshot.
    private var backgroundAttachment: PickyBackgroundHostAttachment?
    /// App-child mode: finds another Picky's background Host and stops it once the user confirmed it.
    private let processProbe: PickyProcessProbing
    private let otherHostStopper: PickyRunningHostStopper
    private var otherHostStopTask: Task<Void, Never>?
    /// How long a Host that holds the folder and is not known to be a background Host may take to go away by itself before
    /// the launcher reports it: an app-mode Host of this app's previous run (a crash, Xcode's relaunch) holds the folder for a
    /// moment while it notices its app is gone and stops its daemons.
    private let otherHostSettle: TimeInterval
    private var otherHostSettleTask: Task<Void, Never>?
    /// The Host's exit codes for a requested end (agentd `host/main.ts`): 0 for `stopHost` and a signal, 75 for `retireHost now`.
    nonisolated static let hostStoppedExitCode: Int32 = 0
    nonisolated static let hostRetiredExitCode: Int32 = 75
    /// A Host that keeps retiring right after it starts goes through the ordinary backoff after this many immediate restarts.
    private static let maxConsecutiveRetireRestarts = 3
    private var consecutiveRetireRestarts = 0
    private var retireCountResetTask: Task<Void, Never>?

    var hostLifetime: PickyHostLifetimeMode { configuration.hostLifetime }

    init(
        configuration: PickyAgentDaemonConfiguration,
        runner: PickyProcessRunning = FoundationPickyProcessRunner(),
        logDirectory: URL? = nil,
        fileManager: FileManager = .default,
        executableChecker: PickyExecutableChecking = PATHPickyExecutableChecker(),
        clipboardWriter: PickyClipboardWriting = PickyPasteboardClipboardWriter(),
        stdoutLineObserver: ((String) -> Void)? = nil,
        maxLogFileSize: Int64 = PickyAgentDaemonLauncher.defaultMaxLogFileSize,
        maxLogRotations: Int = PickyAgentDaemonLauncher.defaultMaxLogRotations,
        maxRestartAttempts: Int = PickyAgentDaemonLauncher.defaultMaxRestartAttempts,
        now: @escaping () -> Date = Date.init,
        restartSleep: @escaping (TimeInterval) async -> Void = { delay in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
        },
        backgroundConnector: PickyBackgroundHostConnector? = nil,
        processProbe: PickyProcessProbing = PickyDarwinProcessProbe(),
        hostLifecycleQuerier: PickyHostLifecycleQuerying = PickyHostClientLifecycleQuerier(),
        hostStopTiming: PickyBackgroundHostConnector.Timing = PickyBackgroundHostConnector.Timing(),
        otherHostSettle: TimeInterval = 5,
        handoverHost: ((PickyHostConnectionRecord, String) -> PickyHostHandoverControlling)? = nil
    ) {
        self.makeHandoverHost = handoverHost ?? { record, token in
            let client = PickyHostClient(configuration: PickyHostClient.Configuration(token: token))
            client.setEndpoint(record.endpoint)
            return client
        }
        self.configuration = configuration
        self.runner = runner
        self.logDirectory = logDirectory ?? configuration.appSupportRoot.appendingPathComponent("Logs", isDirectory: true)
        self.fileManager = fileManager
        self.executableChecker = executableChecker
        self.clipboardWriter = clipboardWriter
        self.stdoutInterceptor = PickyTerminalOutputInterceptor(clipboardWriter: clipboardWriter)
        self.stdoutLineObserver = stdoutLineObserver
        self.maxLogFileSize = maxLogFileSize
        self.maxLogRotations = maxLogRotations
        self.maxRestartAttempts = maxRestartAttempts
        self.now = now
        self.restartSleep = restartSleep
        self.processProbe = processProbe
        self.otherHostSettle = otherHostSettle
        self.otherHostStopper = PickyRunningHostStopper(
            querier: hostLifecycleQuerier, processes: processProbe, timing: hostStopTiming,
            sleep: { delay in try? await Task.sleep(nanoseconds: UInt64(max(delay, 0) * 1_000_000_000)) }
        )
        self.backgroundConnector = configuration.hostLifetime == .background
            ? backgroundConnector ?? PickyBackgroundHostConnector(
                appSupportRoot: configuration.appSupportRoot,
                token: configuration.token,
                appBuildId: configuration.expectedHostBuildId,
                hostPort: configuration.port,
                fileManager: fileManager
            )
            : nil
    }

    func start() {
        guard state == .stopped else { return }
        pickyDaemonLog("start requested port=\(configuration.port) cwd=\(configuration.defaultCwd)")
        attempts = 0
        intentionallyStopped = false
        terminalLaunchFailureMessage = nil
        terminalFailure = nil
        stderrDiagnosticBuffer = ""
        clearLastFailureClassification()
        purgeStaleChildSessionStatusFiles()
        launch()
    }

    /// User-requested recovery after the launcher gave up (port taken, restart
    /// limit, launch error). Begins a fresh run with the restart counter reset.
    /// Does nothing while the daemon is still running or restarting on its own.
    func retryAfterFailure() {
        guard case .failedToStart = state else { return }
        pickyDaemonLog("retry requested after terminal failure")
        stop()
        start()
    }

    /// Stops without waiting for Node to exit, so callers on the main actor
    /// stay responsive. Use `stopAndWaitForExit()` when the process must be gone
    /// before the caller continues (app quit, bundle replacement).
    /// In background mode this only lets go of the Host: it keeps running.
    func stop() {
        pickyDaemonLog("stop requested")
        prepareForIntentionalStop()
        hostEndpoint = nil
        if backgroundConnector == nil { runner.terminate() }
        updateState(.stopped)
    }

    /// For app quit. In background mode the Host keeps running and nothing is waited for.
    func stopAndWaitForExit() {
        pickyDaemonLog("stop requested wait=1")
        prepareForIntentionalStop()
        hostEndpoint = nil
        if backgroundConnector == nil { runner.terminateAndWaitForExit() }
        // The runner only returns once the process is reaped, so exit is
        // confirmed here even if the termination callback has not run yet.
        liveProcessGeneration = nil
        updateState(.stopped)
    }

    /// For the moment before the app's bundle is replaced: the Host stops, and this returns once its process is gone. A background
    /// Host that runs from the runtime copy outside the bundle stays (docs/host-version-handover.md): the update does not touch it,
    /// and the updated app has it retire once its work is done. One on the bundle (no copy could be made, a development build) stops.
    func stopHostAndWaitForExit(bundlePath: String = Bundle.main.bundlePath) {
        guard let backgroundConnector else {
            stopAndWaitForExit()
            return
        }
        if backgroundConnector.attachedHostRunsOutside(bundlePath: bundlePath) {
            pickyDaemonLog("host runs from its runtime copy; leaving it running for the update")
            stopAndWaitForExit()
            return
        }
        pickyDaemonLog("stop host requested wait=1")
        prepareForIntentionalStop()
        hostEndpoint = nil
        backgroundConnector.stopHostSynchronously()
        backgroundAttachment = nil
        updateState(.stopped)
    }

    /// Lets go of the background Host first (the watch would start it again), then asks it to stop and waits until it is gone.
    /// True when no Host of this app is left running.
    func stopBackgroundHost() async -> Bool {
        guard let backgroundConnector else { return true }
        stop()
        return await backgroundConnector.stopRunningHost()
    }

    /// For the rest of this run the Host is the app's child: the LaunchAgent cannot run it, or the user turned it off.
    func continueAsAppChild() {
        guard backgroundConnector != nil else { return }
        pickyDaemonLog("continuing with an app-child host")
        stop()
        configuration.hostLifetime = .appChild
        backgroundConnector = nil
        onContinueAsAppChild?()
        start()
    }

    /// The user confirmed stopping another Picky's background Host that kept this app's Host from starting: stop it (its
    /// running Pickles stop with it), then start. Does nothing unless the launcher ended in that failure. Another app's own
    /// Host is never stopped from here: that app would start it again, and quitting that app is the way out.
    func stopOtherHostAndStart() {
        guard case .failedToStart = state, terminalFailure?.cause == .otherHostRunning,
              terminalFailure?.otherHost?.isBackground == true, otherHostStopTask == nil else { return }
        let record = runningHost().flatMap { PickyHostHolder($0).isBackground ? $0 : nil }
        pickyDaemonLog("stopping another background host pid=\(record.map { String($0.pid) } ?? "none")")
        terminalFailure = nil
        updateState(.starting)
        let stopper = otherHostStopper
        otherHostStopTask = Task { [weak self] in
            if let record { await stopper.stop(record) }
            guard let self, !Task.isCancelled else { return }
            self.otherHostStopTask = nil
            self.updateState(.stopped)
            self.start()
        }
    }

    /// Who holds the support folder after this app's Host exited with 73: the Host's marker line, completed from the connection
    /// file when the line lacks the lifetime (the holder had not written its file yet when the line was written).
    private func currentFolderHolder() -> PickyHostHolder? {
        let marker = PickyAppChildHostGuard.holder(fromStderr: stderrDiagnosticBuffer)
        let file = runningHost().map(PickyHostHolder.init)
        guard let marker else { return file }
        guard marker.lifetime == nil, let file, marker.pid == nil || marker.pid == file.pid else { return marker }
        return file
    }

    /// A run that stays up as long as the backoff reset counts as stable: a later `retireHost now` restarts at once again.
    private func scheduleRetireCountReset() {
        retireCountResetTask?.cancel()
        let generation = launchGeneration
        retireCountResetTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.restartBackoffResetUptime * 1_000_000_000))
            guard !Task.isCancelled, let self, self.launchGeneration == generation, self.state == .running else { return }
            self.consecutiveRetireRestarts = 0
        }
    }

    private func runningHost() -> PickyHostConnectionRecord? {
        PickyAppChildHostGuard.runningHost(appSupportRoot: configuration.appSupportRoot, fileManager: fileManager, processes: processProbe)
    }

    /// Another Host holds the folder. A background Host stays, so that is reported at once; any other Host is given
    /// `otherHostSettle` to go away first (it may be this app's previous run going down), and the launch is tried again then.
    private func handleAnotherHost(_ holder: PickyHostHolder?, exitCode: Int32?) {
        if holder?.isBackground == true || otherHostSettle <= 0 {
            failBecauseAnotherHostRuns(holder)
            return
        }
        // A holder already gone is tried again now. One not known yet (the exit came before the Host's marker line, or the
        // marker names only a pid) is waited for like a live one: the line follows within moments.
        if let pid = holder?.pid, !processProbe.isAlive(pid: pid) {
            scheduleRestart(afterExitCode: exitCode ?? -1)
            return
        }
        pickyDaemonLog("another host holds the support folder pid=\(holder?.pid.map { String($0) } ?? "unknown"); waiting for it to go away")
        if let exitCode { updateState(.crashed(exitCode: exitCode)) }
        let generation = launchGeneration
        let deadline = now().addingTimeInterval(otherHostSettle)
        otherHostSettleTask?.cancel()
        otherHostSettleTask = Task { [weak self] in
            while let self, !Task.isCancelled, generation == self.launchGeneration, !self.intentionallyStopped {
                let current = self.currentFolderHolder() ?? holder
                if current?.isBackground == true {
                    self.failBecauseAnotherHostRuns(current)
                    return
                }
                if let pid = current?.pid, !self.processProbe.isAlive(pid: pid) {
                    pickyDaemonLog("the other host went away; starting again")
                    self.scheduleRestart(afterExitCode: exitCode ?? -1)
                    return
                }
                if self.now() >= deadline {
                    self.failBecauseAnotherHostRuns(current)
                    return
                }
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
    }

    private func failBecauseAnotherHostRuns(_ holder: PickyHostHolder?) {
        recordLastFailure(kind: "otherHostRunning")
        pickyDaemonLog("another host holds the support folder pid=\(holder?.pid.map { String($0) } ?? "unknown") lifetime=\(holder?.lifetime ?? "unknown")")
        failTerminally(.otherHostRunning(holder))
    }

    /// The attached background Host runs from its copy outside the bundle, so an update's relaunch leaves it running
    /// (`stopHostAndWaitForExit`) and interrupts no Pickle.
    var hostOutlivesAppUpdate: Bool {
        backgroundConnector?.attachedHostRunsOutside(bundlePath: Bundle.main.bundlePath) ?? false
    }

    /// "Switch now" while a Host of the previous build finishes: it stops that work and exits at once.
    func switchHostNow() {
        handoverCoordinator?.switchNow()
    }

    private func prepareForIntentionalStop() {
        endHandover()
        otherHostSettleTask?.cancel()
        otherHostSettleTask = nil
        otherHostStopTask?.cancel()
        otherHostStopTask = nil
        intentionallyStopped = true
        terminalFailure = nil
        restartTask?.cancel()
        restartTask = nil
        backgroundTask?.cancel()
        backgroundTask = nil
        backgroundConnector?.stopWatching()
        backgroundAttachment = nil
    }

    private func launch() {
        if backgroundConnector != nil {
            launchBackground()
            return
        }
        clearLastFailureClassification()
        hostEndpoint = nil
        pickyDaemonLog("launching executable=\(configuration.executableURL.path) args=\(configuration.arguments.joined(separator: " "))")
        updateState(.starting)
        do {
            // Advance the generation before any fallible preflight work so a
            // replacement launch that fails preflight still invalidates a prior
            // launch's pending termination callback.
            launchGeneration += 1
            let generation = launchGeneration
            runner.terminationHandler = { [weak self] code in
                Task { @MainActor in self?.handleProcessExit(exitCode: code, generation: generation) }
            }
            // Bytes of the previous launch that are still queued belong to that launch now.
            stdoutLineBufferBytes.removeAll(keepingCapacity: false)
            stdoutInterceptor = PickyTerminalOutputInterceptor(clipboardWriter: clipboardWriter)
            try fileManager.createDirectory(at: logDirectory, withIntermediateDirectories: true)
            try preflightConfiguration()
            // Never next to another Picky's background Host: stopping it would cut the user's running work.
            if let other = runningHost() {
                handleAnotherHost(PickyHostHolder(other), exitCode: nil)
                return
            }
            // The runner reads pipes on a background queue. The relay is the only thing those
            // closures touch; it moves the bytes onto the main actor in batches.
            let stdoutRelay = PickyDaemonOutputRelay { [weak self] data in self?.appendStdout(data, generation: generation) }
            let stderrRelay = PickyDaemonOutputRelay { [weak self] data in self?.appendStderr(data, generation: generation) }
            try runner.launch(
                configuration: configuration,
                stdout: { @Sendable data in stdoutRelay.receive(data) },
                stderr: { @Sendable data in stderrRelay.receive(data) }
            )
            liveProcessGeneration = generation
            if let terminalLaunchFailureMessage {
                updateState(.failedToStart(terminalLaunchFailureMessage))
                return
            }
            lastRunningAt = now()
            updateState(.running)
            scheduleRetireCountReset()
            pickyDaemonLog("running pid=\(runner.processIdentifier.map(String.init) ?? "unknown") logDir=\(logDirectory.path)")
        } catch let error as PickyDaemonLaunchPreflightError {
            recordLastFailure(kind: error.diagnosticsKind)
            pickyDaemonLog("preflight failed kind=\(error.diagnosticsKind)")
            failTerminally(PickyDaemonTerminalFailure(
                cause: error.failureCause,
                message: error.localizedDescription,
                restartAttempts: attempts
            ))
        } catch {
            recordLastFailure(kind: "launchError")
            pickyDaemonLog("launch failed")
            scheduleRestart(afterExitCode: -1)
        }
    }

    private func preflightConfiguration() throws {
        let packageURL = configuration.workingDirectory.appendingPathComponent("package.json")
        guard fileManager.fileExists(atPath: packageURL.path) else {
            throw PickyDaemonLaunchPreflightError.missingAgentdPackage(
                configuration.missingAgentdPackageMessage
                    ?? "picky-agentd was not found at \(configuration.workingDirectory.path). Set PICKY_AGENTD_ROOT to a local agentd directory or package the bundled daemon."
            )
        }
        if let requiredAgentdEntryPoint = configuration.requiredAgentdEntryPoint {
            let entryPointURL = configuration.workingDirectory.appendingPathComponent(requiredAgentdEntryPoint)
            guard fileManager.fileExists(atPath: entryPointURL.path) else {
                throw PickyDaemonLaunchPreflightError.missingAgentdEntryPoint(
                    configuration.missingAgentdEntryPointMessage
                        ?? "picky-agentd entry point was not found at \(entryPointURL.path)."
                )
            }
        }
        if let requiredHostEntryPoint = configuration.requiredHostEntryPoint {
            let entryPointURL = configuration.workingDirectory.appendingPathComponent(requiredHostEntryPoint)
            guard fileManager.fileExists(atPath: entryPointURL.path) else {
                throw PickyDaemonLaunchPreflightError.missingAgentdEntryPoint(
                    configuration.missingAgentdEntryPointMessage
                        ?? "picky-agentd Host entry point was not found at \(entryPointURL.path)."
                )
            }
        }
        if configuration.executableURL.path != "/usr/bin/env" {
            guard PickyAgentDaemonConfiguration.isExecutableRegularFile(atPath: configuration.executableURL.path, fileManager: fileManager) else {
                throw PickyDaemonLaunchPreflightError.missingExecutableAtPath(missingNodeExecutableMessage())
            }
        } else if let requiredExecutableName = configuration.requiredExecutableName,
                  requiredExecutableName != "node",
                  !executableChecker.executableExists(named: requiredExecutableName, environment: configuration.environment) {
            throw PickyDaemonLaunchPreflightError.missingRequiredExecutable(requiredExecutableName)
        }
        try preflightNodeVersion()
    }

    private func preflightNodeVersion() throws {
        if configuration.executableURL.path != "/usr/bin/env" {
            writeNodePreflightDeferredSnapshot(path: configuration.executableURL.path)
            return
        }

        let env = configuration.environment
        let nodePath = executableChecker.executablePath(named: "node", environment: env)
        guard nodePath != nil || executableChecker.executableExists(named: "node", environment: env) else {
            let message = "node not found in PATH. Install node or launch Picky with a PATH that includes it."
            writeNodePreflightSnapshot(path: nodePath, result: .launchFailed(message))
            throw PickyDaemonLaunchPreflightError.missingRequiredExecutable("node")
        }
        // Do not run a separate `node --version` helper here. On macOS 26 some sandboxed
        // UIElement app contexts can launch short-lived helper processes but fail to observe
        // their exit before the timeout, blocking Pickle child daemon startup. The daemon now
        // validates `process.versions.node` as its first entrypoint step, which is both cheaper
        // and exactly matches the runtime that will execute Pi.
        writeNodePreflightDeferredSnapshot(path: nodePath)
    }

    private func missingNodeExecutableMessage() -> String {
        switch configuration.nodeSource {
        case .override:
            return "PICKY_NODE_PATH=\(configuration.executableURL.path) is not executable. Unset the variable or point it to a Node 22.19.0 or newer binary."
        case .bundled:
            return "Bundled Node at \(configuration.executableURL.path) is missing or not executable. Reinstall Picky."
        case .external, .absent:
            return "Required executable at \(configuration.executableURL.path) is missing or not executable."
        }
    }

    // MARK: - Background Host

    /// Background mode's launch: the connector attaches to the running Host, or replaces or starts one first, and then
    /// watches it. A failure, or a Host that is gone later, goes through the same restart backoff and classification as a
    /// Host this launcher starts as its child; each restart decides again.
    private func launchBackground() {
        guard let backgroundConnector else { return }
        clearLastFailureClassification()
        hostEndpoint = nil
        backgroundAttachment = nil
        updateState(.starting)
        launchGeneration += 1
        let generation = launchGeneration
        // The Host writes its own stderr log; what it adds from here on is this launch's.
        let stderrOffset = logFileSize(named: "agentd.stderr.log")
        let configuration = configuration
        backgroundTask?.cancel()
        backgroundTask = Task { [weak self] in
            let result = await backgroundConnector.establish(
                preflight: { try self?.preflightConfiguration() },
                launch: { (configuration.executableURL, configuration.arguments, configuration.environment, configuration.workingDirectory) }
            )
            guard let self, generation == self.launchGeneration, !self.intentionallyStopped, !Task.isCancelled else { return }
            self.finishBackgroundLaunch(result, generation: generation, stderrOffset: stderrOffset)
        }
    }

    private func finishBackgroundLaunch(_ result: Result<PickyBackgroundHostAttachment, PickyBackgroundHostError>, generation: Int, stderrOffset: UInt64) {
        backgroundTask = nil
        switch result {
        case .success(let attachment):
            backgroundAttachment = attachment
            hostEndpoint = attachment.endpoint
            lastRunningAt = now()
            updateState(.running)
            pickyDaemonLog("attached to background host pid=\(attachment.record.pid) port=\(attachment.record.port) build=\(attachment.status.buildId)")
            backgroundConnector?.watch(attachment) { [weak self] in self?.backgroundHostLost(generation: generation) }
        case .failure(let error):
            recordLastFailure(kind: error.diagnosticsKind)
            pickyDaemonLog("background host unavailable kind=\(error.diagnosticsKind)")
            switch error {
            case .preflight(let preflightError):
                failTerminally(PickyDaemonTerminalFailure(
                    cause: preflightError.failureCause,
                    message: preflightError.localizedDescription,
                    restartAttempts: attempts
                ))
            case .exitedBeforeReady(let exitCode):
                if classifyBackgroundHostStderr(since: stderrOffset) { return }
                updateState(.crashed(exitCode: exitCode))
                scheduleRestart(afterExitCode: exitCode)
            case .otherHostRunning(let record):
                handleAnotherHost(PickyHostHolder(record), exitCode: nil)
            case .portInUse(let port):
                // As in app-child mode: the restart limit ends it in the port-in-use failure, which names the app holding it.
                recordLastFailure(kind: "portConflict", port: port)
                scheduleRestart(afterExitCode: -1)
            case .launchAgentUnavailable:
                continueAsAppChild()
            case .handoverNeeded(let record, let status):
                beginHandover(record: record, status: status, generation: generation)
            case .spawnFailed, .notReady, .buildMismatchAfterLaunch:
                scheduleRestart(afterExitCode: -1)
            }
        }
    }

    /// A Host of another build runs: it is asked to retire once its work is done, and this launcher attaches to the Host launchd
    /// starts from this build's copy after it. Nothing restarts meanwhile; the phase drives what the HUD and the Hub show.
    private func beginHandover(record: PickyHostConnectionRecord, status: PickyHostStatusEvent, generation: Int) {
        endHandover()
        pickyDaemonLog("handing over from host build=\(status.buildId) pid=\(record.pid) to build=\(configuration.expectedHostBuildId)")
        let client = makeHandoverHost(record, configuration.token)
        let processes = processProbe
        let coordinator = PickyHostHandoverCoordinator(
            host: client,
            isHostAlive: { processes.isRunningHost(pid: record.pid) },
            attach: { [weak self] in await self?.attachAfterHandover(generation: generation) }
        )
        coordinator.onPhaseChange = { [weak self] phase in self?.hostHandover = phase }
        handoverClient = client
        handoverCoordinator = coordinator
        coordinator.begin(found: status, appBuildId: configuration.expectedHostBuildId)
    }

    /// The previous build's Host is gone: attach to the next one as at launch, then remove the copy nothing runs any more.
    private func attachAfterHandover(generation: Int) async {
        guard generation == launchGeneration, !intentionallyStopped else { return }
        handoverClient?.stop()
        handoverClient = nil
        attempts = 0
        launch()
        await backgroundTask?.value
        _ = await backgroundConnector?.prepareRuntime?()
    }

    private func endHandover() {
        handoverCoordinator?.cancel()
        handoverCoordinator = nil
        handoverClient?.stop()
        handoverClient = nil
        hostHandover = nil
    }

    /// The attached Host's process is gone (it crashed, or something stopped it): decide again after the backoff. A run that ended
    /// on request with 0 (`stopHost` from the CLI or another app, a signal) is not started again, as an app-child Host that exited 0
    /// is not: the user starts it from the notice.
    private func backgroundHostLost(generation: Int) {
        guard generation == launchGeneration, !intentionallyStopped else { return }
        let lostRun = backgroundAttachment?.status.runId
        hostEndpoint = nil
        backgroundAttachment = nil
        if let lostRun, backgroundConnector?.lastExitCode(ofRun: lostRun) == Self.hostStoppedExitCode {
            pickyDaemonLog("background host was stopped on request; not starting it again")
            recordLastFailure(kind: "hostStopped")
            failTerminally(PickyDaemonTerminalFailure(
                cause: .hostStopped,
                message: "The background Host was asked to stop, so Picky did not start it again.",
                restartAttempts: attempts
            ))
            return
        }
        recordLastFailure(kind: "hostGone")
        updateState(.crashed(exitCode: -1))
        if let lastRunningAt, now().timeIntervalSince(lastRunningAt) >= Self.restartBackoffResetUptime {
            attempts = 0
        }
        scheduleRestart(afterExitCode: -1)
    }

    /// A Host that ended before it was ready said why on its stderr, which it writes to the log itself in background mode.
    /// Returns true when that ended the launcher's tries (a Node too old).
    private func classifyBackgroundHostStderr(since offset: UInt64) -> Bool {
        let url = logDirectory.appendingPathComponent("agentd.stderr.log")
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard (try? handle.seek(toOffset: offset)) != nil,
              let data = try? handle.read(upToCount: Self.stderrDiagnosticBufferLimit * 8),
              let text = String(data: data, encoding: .utf8), !text.isEmpty else { return false }
        if let message = Self.unsupportedNodeFailureMessage(from: text) {
            recordLastFailure(kind: "unsupportedNode")
            failTerminally(PickyDaemonTerminalFailure(cause: .nodeUnsupported, message: message, restartAttempts: attempts))
            return true
        }
        if let port = Self.eaddrinusePort(from: text, fallbackPort: configuration.port) {
            recordLastFailure(kind: "portConflict", port: port)
        }
        return false
    }

    private func logFileSize(named fileName: String) -> UInt64 {
        let path = logDirectory.appendingPathComponent(fileName).path
        return (try? fileManager.attributesOfItem(atPath: path)[.size] as? NSNumber)?.uint64Value ?? 0
    }

    /// Records the real process exit first, then runs the state machine. The
    /// liveness bookkeeping must survive the `intentionallyStopped` early
    /// return below, because a stopped daemon is exactly the case callers ask
    /// about before writing to its files.
    private func handleProcessExit(exitCode: Int32, generation: Int) {
        if liveProcessGeneration == generation { liveProcessGeneration = nil }
        if generation == launchGeneration { hostEndpoint = nil }
        processTerminated(exitCode: exitCode, generation: generation)
    }

    private func processTerminated(exitCode: Int32, generation: Int) {
        guard generation == launchGeneration else { return }
        guard !intentionallyStopped else { return }
        pickyDaemonLog("terminated exitCode=\(exitCode)")
        // Another Host came up between the check before the launch and the Host's own start: restarting finds it again.
        if exitCode == PickyAppChildHostGuard.supportFolderBusyExitCode {
            handleAnotherHost(currentFolderHolder(), exitCode: exitCode)
            return
        }
        if exitCode == Self.hostStoppedExitCode, terminalLaunchFailureMessage == nil {
            // `stopHost` or a signal: something stopped this Host on purpose. Starting it again on our own would fight that
            // (the Picky that stopped it to start its own would find this one holding the folder); the user starts it again.
            recordLastFailure(kind: "hostStopped")
            failTerminally(PickyDaemonTerminalFailure(
                cause: .hostStopped,
                message: "picky-agentd's Host was asked to stop (exit code 0) and was not started again.",
                lastExitCode: exitCode,
                restartAttempts: attempts
            ))
            return
        }
        if exitCode == Self.hostRetiredExitCode, terminalLaunchFailureMessage == nil,
           consecutiveRetireRestarts < Self.maxConsecutiveRetireRestarts {
            // `retireHost now` asks for a new Host right away: not a crash, so no backoff and no count toward the limit.
            consecutiveRetireRestarts += 1
            updateState(.crashed(exitCode: exitCode))
            pickyDaemonLog("host retired; starting it again")
            launch()
            return
        }
        if let terminalLaunchFailureMessage {
            pickyDaemonLog("terminal launch failure detected error=\(terminalLaunchFailureMessage)")
            updateState(.failedToStart(terminalLaunchFailureMessage))
            return
        }
        updateState(.crashed(exitCode: exitCode))
        if let lastRunningAt, now().timeIntervalSince(lastRunningAt) >= Self.restartBackoffResetUptime {
            attempts = 0
        }
        scheduleRestart(afterExitCode: exitCode)
    }

    private func scheduleRestart(afterExitCode exitCode: Int32) {
        guard attempts < maxRestartAttempts else {
            giveUpRestarting(afterExitCode: exitCode)
            return
        }
        attempts += 1
        let delay = min(pow(2.0, Double(attempts - 1)), 30.0)
        updateState(.restarting(attempt: attempts, delay: delay))
        pickyDaemonLog("restart scheduled attempt=\(attempts) delay=\(delay)")
        restartTask?.cancel()
        let restartSleep = restartSleep
        restartTask = Task { [weak self] in
            await restartSleep(delay)
            guard !Task.isCancelled else { return }
            await MainActor.run { self?.launch() }
        }
    }

    /// Ends the restart loop. The daemon is not coming back on its own, so publish the final
    /// failure instead of another `.restarting`; `start()` after `stop()` begins a fresh run.
    private func giveUpRestarting(afterExitCode exitCode: Int32) {
        restartTask?.cancel()
        restartTask = nil
        if !["portConflict", "launchError", "hostNotReady", "hostBuildMismatch"].contains(lastFailureKind ?? "") {
            recordLastFailure(kind: "repeatedCrash")
        }
        let failure = PickyDaemonTerminalFailure.restartLimitReached(
            attempts: attempts,
            lastExitCode: exitCode == -1 ? nil : exitCode,
            lastFailureKind: lastFailureKind,
            lastFailurePort: lastFailurePort
        )
        pickyDaemonLog("restart limit reached attempts=\(attempts) cause=\(failure.cause.rawValue)")
        failTerminally(failure)
    }

    private func failTerminally(_ failure: PickyDaemonTerminalFailure) {
        terminalFailure = failure
        updateState(.failedToStart(failure.message))
    }

    /// Output of an earlier launch still arrives after a relaunch (daemons the next Host adopted
    /// write to the old pipes). It belongs in the log, but it must not classify the current launch's
    /// failure (port conflict, unsupported Node), so only the current generation is inspected.
    private func appendStderr(_ data: Data, generation: Int) {
        append(data, to: "agentd.stderr.log")
        guard generation == launchGeneration,
              terminalLaunchFailureMessage == nil,
              let text = String(data: data, encoding: .utf8),
              !text.isEmpty else { return }
        stderrDiagnosticBuffer.append(text)
        if stderrDiagnosticBuffer.count > Self.stderrDiagnosticBufferLimit {
            stderrDiagnosticBuffer = String(stderrDiagnosticBuffer.suffix(Self.stderrDiagnosticBufferLimit))
        }
        // The exit and the Host's last stderr reach the main actor in either order: a marker line that arrives after the 73
        // still names the holder.
        if terminalFailure?.cause == .otherHostRunning {
            let holder = currentFolderHolder()
            if let holder, holder != terminalFailure?.otherHost { failTerminally(.otherHostRunning(holder)) }
            return
        }
        if let port = Self.eaddrinusePort(from: stderrDiagnosticBuffer, fallbackPort: configuration.port) {
            recordLastFailure(kind: "portConflict", port: port)
        }
        guard let message = Self.unsupportedNodeFailureMessage(from: stderrDiagnosticBuffer) else { return }
        terminalLaunchFailureMessage = message
        recordLastFailure(kind: "unsupportedNode")
        failTerminally(PickyDaemonTerminalFailure(cause: .nodeUnsupported, message: message, restartAttempts: attempts))
    }

    private static func unsupportedNodeFailureMessage(from stderr: String) -> String? {
        for line in stderr.split(whereSeparator: \.isNewline) {
            guard line.contains(Self.unsupportedNodeToken) else { continue }
            let parts = line.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
            let installed = parts.count > 1 ? String(parts[1]) : "unknown"
            let requiredPart = parts.count > 2 ? String(parts[2]) : "required=\(Self.minimumSupportedNodeVersion)"
            let required = requiredPart.replacingOccurrences(of: "required=", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
            return "Node \(installed) is too old for picky-agentd. Install Node \(required.isEmpty ? Self.minimumSupportedNodeVersion : required) or newer and relaunch Picky."
        }
        return nil
    }

    private static func eaddrinusePort(from stderr: String, fallbackPort: Int) -> Int? {
        guard stderr.range(of: "EADDRINUSE", options: [.caseInsensitive]) != nil else { return nil }
        let patterns = [
            #"address already in use\s+127\.0\.0\.1:(\d+)"#,
            #"port:\s*(\d+)"#
        ]
        for pattern in patterns {
            guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { continue }
            let range = NSRange(stderr.startIndex..<stderr.endIndex, in: stderr)
            guard let match = regex.firstMatch(in: stderr, range: range), match.numberOfRanges > 1,
                  let portRange = Range(match.range(at: 1), in: stderr),
                  let port = Int(stderr[portRange]) else { continue }
            return port
        }
        return fallbackPort > 0 ? fallbackPort : nil
    }

    /// `generation` is the launch the bytes came from. Output of an earlier launch still arrives
    /// after a relaunch (daemons the next Host adopted write to the old pipes). It goes to the log
    /// only: it must not share the current launch's line buffer (a partial line would corrupt the
    /// Host's `picky-host listening` line), reach the clipboard, or publish a stale endpoint.
    private func appendStdout(_ data: Data, generation: Int) {
        guard generation == launchGeneration else {
            append(staleStdoutInterceptor.process(data), to: "agentd.stdout.log")
            return
        }
        let processed = stdoutInterceptor.process(data)
        append(processed, to: "agentd.stdout.log")
        guard !processed.isEmpty else { return }
        // Append raw bytes first so a chunk that ends mid-UTF-8 codepoint does not cause us to
        // drop the buffered prefix. Each line is decoded only once its terminating LF arrives.
        stdoutLineBufferBytes.append(contentsOf: processed)
        if stdoutLineBufferBytes.count > Self.stdoutLineBufferLimit {
            let droppedCount = stdoutLineBufferBytes.count
            stdoutLineBufferBytes.removeAll(keepingCapacity: false)
            stdoutLineObserver?("<picky-agent-daemon: dropped \(droppedCount) buffered stdout bytes; child emitted no newline>")
            return
        }
        while let newlineIndex = stdoutLineBufferBytes.firstIndex(of: 0x0A) {
            let lineBytes = Array(stdoutLineBufferBytes[..<newlineIndex])
            stdoutLineBufferBytes.removeSubrange(0...newlineIndex)
            // Strip a trailing CR so Windows/CRLF style streams (unlikely from Node but cheap to
            // accommodate) do not break ready-line parsing.
            let trimmed = lineBytes.last == 0x0D ? Array(lineBytes.dropLast()) : lineBytes
            guard let line = String(bytes: trimmed, encoding: .utf8) else { continue }
            if let endpoint = PickyHostEndpoint.parse(line: line) {
                hostEndpoint = endpoint
                pickyDaemonLog("host endpoint port=\(endpoint.port)")
            }
            stdoutLineObserver?(line)
        }
    }

    private func append(_ data: Data, to fileName: String) {
        logFile(named: fileName).append(data)
    }

    private func logFile(named fileName: String) -> PickyRotatingLogFile {
        if let existing = logFiles[fileName] { return existing }
        let created = PickyRotatingLogFile(
            url: logDirectory.appendingPathComponent(fileName),
            maxSize: maxLogFileSize,
            maxRotations: maxLogRotations,
            fileManager: fileManager
        )
        logFiles[fileName] = created
        return created
    }

    /// Only cleans up files written by older builds: the Host starts Pickle children now, and no
    /// launcher writes a per-child status snapshot any more (their state is in the Host registry,
    /// `Host/daemons.json`, which the diagnostics bundle includes).
    ///
    /// Delete `agentd.status.child-session-*.json` snapshots whose mtime is
    /// older than `staleStatusFileAge`. Pickle daemons write one of these on
    /// every transition and never remove them on exit, so without cleanup
    /// the logs directory grows monotonically across days. Called on every
    /// `start()`; idempotent if nothing matches.
    private func purgeStaleChildSessionStatusFiles() {
        let cutoff = Date().addingTimeInterval(-Self.staleStatusFileAge)
        guard let entries = try? fileManager.contentsOfDirectory(
            at: logDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        for url in entries where url.lastPathComponent.hasPrefix("agentd.status.child-session-") && url.pathExtension == "json" {
            guard let attrs = try? fileManager.attributesOfItem(atPath: url.path),
                  let mtime = attrs[.modificationDate] as? Date,
                  mtime < cutoff else { continue }
            try? fileManager.removeItem(at: url)
        }
    }

    private func recordLastFailure(kind: String, port: Int? = nil) {
        let previousKind = lastFailureKind
        let previousPort = lastFailurePort
        lastFailureKind = kind
        lastFailurePort = port
        lastFailureAt = Date()
        if previousKind != kind || previousPort != port {
            if let port {
                pickyDaemonLog("failure classified kind=\(kind) port=\(port) role=\(roleLabel)")
            } else {
                pickyDaemonLog("failure classified kind=\(kind) role=\(roleLabel)")
            }
        }
        writeStatusSnapshot()
    }

    private func clearLastFailureClassification() {
        lastFailureKind = nil
        lastFailurePort = nil
        lastFailureAt = nil
    }

    // MARK: - Status snapshot

    /// Updates the in-memory state, publishes it (SwiftUI/Combine observers),
    /// and rewrites the on-disk status snapshot. Centralised so every
    /// transition surfaces in `agentd.status.json` without callers having to
    /// remember.
    private func updateState(_ newState: PickyDaemonLifecycleState) {
        state = newState
        writeStatusSnapshot()
    }

    private func writeStatusSnapshot() {
        let snapshot = PickyDaemonStatusSnapshot(
            state: state.diagnosticsLabel,
            detail: stateDetail(state),
            pid: state == .running ? (backgroundAttachment.map { $0.record.pid } ?? runner.processIdentifier) : nil,
            role: roleLabel,
            port: configuration.port,
            attempts: attempts,
            lastUpdatedAt: Self.iso8601Formatter.string(from: Date()),
            lastRunningAt: lastRunningAt.map(Self.iso8601Formatter.string(from:)),
            agentdRuntimeOverride: configuration.runtime,
            nodeSource: nodeSourceDiagnosticsValue,
            executablePath: configuration.executableURL.path,
            workingDirectory: configuration.workingDirectory.path,
            lastFailureKind: lastFailureKind,
            lastFailurePort: lastFailurePort,
            lastFailureAt: lastFailureAt.map(Self.iso8601Formatter.string(from:))
        )
        let urls = statusSnapshotFileNames().map { logDirectory.appendingPathComponent($0) }
        do {
            try fileManager.createDirectory(at: logDirectory, withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            let data = try encoder.encode(snapshot)
            for url in urls {
                try data.write(to: url, options: .atomic)
            }
        } catch {
            // Status snapshot is best-effort diagnostics — never fail launch
            // because of it. Log the reason instead so the missing snapshot
            // is itself a breadcrumb.
            pickyDaemonLog("failed to write status snapshot error=\(error.localizedDescription)")
        }
    }

    private func statusSnapshotFileNames() -> [String] {
        [Self.legacyStatusSnapshotFileName, "agentd.status.primary.json"]
    }

    private func writeNodePreflightSnapshot(path: String?, result: PickyExecutableVersionProbeResult) {
        let snapshot = PickyNodePreflightSnapshot(
            checkedAt: Self.iso8601Formatter.string(from: Date()),
            command: ["node", "--version"],
            requiredNodeVersion: Self.minimumSupportedNodeVersion,
            nodePath: path,
            nodeSource: nodeSourceDiagnosticsValue,
            agentdRuntimeOverride: configuration.runtime,
            executablePath: configuration.executableURL.path,
            workingDirectory: configuration.workingDirectory.path,
            status: result.diagnosticsStatus,
            version: result.versionString,
            failureReason: result.failureReason,
            exitCode: {
                if case let .failed(exitCode, _) = result { return exitCode }
                return nil
            }(),
            timeoutSeconds: {
                if case let .timedOut(seconds) = result { return seconds }
                return nil
            }(),
            outputPreview: result.outputPreview
        )
        writeNodePreflightSnapshot(snapshot)
    }

    private func writeNodePreflightDeferredSnapshot(path: String?) {
        let snapshot = PickyNodePreflightSnapshot(
            checkedAt: Self.iso8601Formatter.string(from: Date()),
            command: configuration.arguments,
            requiredNodeVersion: Self.minimumSupportedNodeVersion,
            nodePath: path,
            nodeSource: nodeSourceDiagnosticsValue,
            agentdRuntimeOverride: configuration.runtime,
            executablePath: configuration.executableURL.path,
            workingDirectory: configuration.workingDirectory.path,
            status: "deferredToAgentd",
            version: nil,
            failureReason: "Node version is validated by agentd at startup via process.versions.node.",
            exitCode: nil,
            timeoutSeconds: nil,
            outputPreview: nil
        )
        writeNodePreflightSnapshot(snapshot)
    }

    private var nodeSourceDiagnosticsValue: String? {
        configuration.nodeSource == .absent ? nil : configuration.nodeSource.rawValue
    }

    private func writeNodePreflightSnapshot(_ snapshot: PickyNodePreflightSnapshot) {
        let url = logDirectory.appendingPathComponent(Self.nodePreflightSnapshotFileName)
        do {
            try fileManager.createDirectory(at: logDirectory, withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            let data = try encoder.encode(snapshot)
            try data.write(to: url, options: .atomic)
        } catch {
            pickyDaemonLog("failed to write node preflight snapshot error=\(error.localizedDescription)")
        }
    }

    private var roleLabel: String { "primary" }

    private func stateDetail(_ state: PickyDaemonLifecycleState) -> String? {
        switch state {
        case .stopped, .starting, .running:
            return nil
        case let .crashed(exitCode):
            return "exitCode=\(exitCode)"
        case let .restarting(attempt, delay):
            return "attempt=\(attempt) delaySeconds=\(delay)"
        case let .failedToStart(message):
            return message
        }
    }

    private static let iso8601Formatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withTimeZone]
        return formatter
    }()
}

private func pickyDaemonLog(_ message: String) {
    PickyLog.notice(.daemonLauncher, prefix: "🛠️ Picky agentd launcher —", message: message)
}

/// For output of an earlier launch: the clipboard request in it is stripped from the log and
/// otherwise ignored.
private struct PickyDiscardingClipboardWriter: PickyClipboardWriting {
    func copy(_ text: String) {}
}
