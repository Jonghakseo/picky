//
//  PickyAgentDaemonPool.swift
//  Picky
//
//  Phase 2 of the per-Pickle agentd plan: the primary daemon stays at a fixed
//  endpoint while individual Pickle sessions can spawn their own child daemon
//  bound to the session's workspace cwd. This file owns the app's view of those
//  child daemons (not their websocket clients, see PickyAgentClientRouter). The
//  processes themselves belong to the Host: the pool asks it, through
//  `PickyChildDaemonSpawning`, to spawn and release them, and learns of exits
//  from it.
//

import Combine
import Foundation

/// Endpoint returned by `spawnChild` once the Host reports the child daemon ready on a bound
/// port. The websocket client is constructed by the caller (router) using this endpoint plus the
/// shared token.
struct PickyChildDaemonEndpoint: Equatable {
    let sessionId: String
    let host: String
    let port: Int
    let token: String

    var url: URL {
        var components = URLComponents()
        components.scheme = "ws"
        components.host = host
        components.port = port
        components.path = "/"
        return components.url!
    }
}

/// Errors returned by the pool. All errors are surfaced to the caller so the HUD can decide
/// whether to retry or fall back to the primary code path; the pool itself does not retry.
enum PickyAgentDaemonPoolError: LocalizedError, Equatable {
    case spawnTimedOut(sessionId: String, seconds: TimeInterval)
    case childExitedBeforeReady(sessionId: String, exitCode: Int32)
    case childFailedPreflight(sessionId: String, message: String)
    case duplicateSessionId(String)

    var errorDescription: String? {
        switch self {
        case .spawnTimedOut(let sessionId, let seconds):
            return "Child Pickle daemon \(sessionId) did not become ready within \(Int(seconds))s"
        case .childExitedBeforeReady(let sessionId, let exitCode):
            return "Child Pickle daemon \(sessionId) exited with code \(exitCode) before becoming ready"
        case .childFailedPreflight(let sessionId, let message):
            return "Child Pickle daemon \(sessionId) failed preflight: \(message)"
        case .duplicateSessionId(let sessionId):
            return "Child Pickle daemon \(sessionId) is already running"
        }
    }
}

/// What the Host reports about a child it started.
struct PickyChildDaemonSpawnResult: Equatable {
    var generation: Int
    var port: Int
}

/// A child daemon's exit as the Host reports it. `requested` is true when the Host itself asked for
/// it (a release, its own shutdown, or a spawn it gave up on).
struct PickyChildDaemonExit: Equatable {
    var sessionId: String
    var generation: Int
    var exitCode: Int32?
    var signal: String?
    var requested: Bool
}

/// One child the Host currently has running.
struct PickyChildDaemonListing: Equatable {
    var sessionId: String
    var generation: Int
    var port: Int
}

/// Why a spawn did not produce a ready child.
enum PickyChildDaemonSpawnFailure: Error, Equatable {
    case alreadyRunning
    case timedOut(seconds: TimeInterval)
    case exitedBeforeReady(exitCode: Int32)
    case failed(String)
    /// The Host could not be reached at all.
    case hostUnavailable(String)
}

/// Starts and stops Pickle child daemons. Production asks the Host (`PickyHostChildSpawner`);
/// tests substitute a stub. The pool owns the policy (ids, release approval, what counts as live);
/// this owns only the process side.
@MainActor
protocol PickyChildDaemonSpawning: AnyObject {
    /// Every child exit the Host reports, requested or not.
    var onChildExited: ((PickyChildDaemonExit) -> Void)? { get set }
    /// The connection to the Host came up (first time, or again after a drop or a new Host).
    /// Exits may have been missed in between.
    var onHostConnected: (() -> Void)? { get set }

    /// Resolves when the child has reported ready. Throws `PickyChildDaemonSpawnFailure`.
    func spawnChild(sessionId: String, cwd: String, launch: PickyChildDaemonLaunch) async throws -> PickyChildDaemonSpawnResult
    /// Compare-and-kill by the Host's generation. Returns once the Host has answered: a daemon that
    /// is already gone, or already replaced, counts as answered. Throws only when the Host could
    /// not be asked or did not answer in time.
    func releaseChild(sessionId: String, generation: Int) async throws
    func listChildren() async throws -> [PickyChildDaemonListing]
}

/// The spawner a pool gets when none is injected (tests that never spawn). There is no Host to ask,
/// so every spawn fails at once instead of waiting for one.
@MainActor
private final class UnavailableChildDaemonSpawner: PickyChildDaemonSpawning {
    var onChildExited: ((PickyChildDaemonExit) -> Void)?
    var onHostConnected: (() -> Void)?

    func spawnChild(sessionId: String, cwd: String, launch: PickyChildDaemonLaunch) async throws -> PickyChildDaemonSpawnResult {
        throw PickyChildDaemonSpawnFailure.hostUnavailable("No Host is attached to this pool.")
    }

    func releaseChild(sessionId: String, generation: Int) async throws {}
    func listChildren() async throws -> [PickyChildDaemonListing] { [] }
}

/// Authenticated owner and current local intent supplied by the router.
struct PickyChildReleaseContext: Equatable {
    var requestId: String
    var daemonInstanceId: String
    var runtimeInstanceId: String
    var archiveIntentId: String
    var workRevision: Int
    var controlGeneration: Int

    fileprivate var isComplete: Bool {
        [requestId, daemonInstanceId, runtimeInstanceId, archiveIntentId]
            .allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            && workRevision >= 0 && controlGeneration >= 0
    }
}

/// Opaque local capture made before requesting owner approval. Never PID authority.
struct PickyChildReleaseCapture {
    let sessionId: String
    let childGeneration: Int
    fileprivate let childIdentity: ObjectIdentifier
    /// The Host's generation of the daemon at capture time. Never a pid.
    fileprivate let hostGeneration: Int
    fileprivate let context: PickyChildReleaseContext
}

@MainActor
final class PickyAgentDaemonPool: ObservableObject {
    struct Configuration {
        var token: String
        var appSupportRoot: URL
        var spawnTimeout: TimeInterval = 30
        var environment: [String: String] = ProcessInfo.processInfo.environment
        var bundleResourceURL: URL? = Bundle.main.resourceURL
        var settingsProvider: () -> PickySettings = { PickySettings.defaults() }
        /// How long a spawn waits for an earlier child of the same session to finish exiting. The
        /// Host allows one live daemon per session, so a respawn right after a release has to wait.
        var retiringExitWait: TimeInterval = 15
    }

    private final class Child {
        /// The pool's own generation. The release approval protocol with the daemon uses it.
        let generation: Int
        /// The Host's generation of the daemon, known once the Host reports it ready.
        var hostGeneration: Int?
        var endpoint: PickyChildDaemonEndpoint?
        var continuation: CheckedContinuation<PickyChildDaemonEndpoint, Error>?
        /// Set when this child left the pool before the Host answered the spawn, so the daemon the
        /// Host may still start is released as soon as its generation is known.
        var retiring: RetiringChild?

        init(generation: Int, continuation: CheckedContinuation<PickyChildDaemonEndpoint, Error>) {
            self.generation = generation
            self.continuation = continuation
        }

        /// Resume the spawn continuation exactly once. Subsequent calls are no-ops so the same
        /// child can't double-fail or double-succeed.
        func resolve(_ result: Result<PickyChildDaemonEndpoint, Error>) {
            guard let pending = continuation else { return }
            continuation = nil
            switch result {
            case .success(let endpoint):
                self.endpoint = endpoint
                pending.resume(returning: endpoint)
            case .failure(let error):
                pending.resume(throwing: error)
            }
        }
    }

    /// A child that left the pool but whose daemon the Host has not reported gone yet. Dropping the
    /// `Child` record is not proof of exit: a terminating Pickle daemon keeps writing its session
    /// file until the process is really gone, so anything that rewrites that file waits for this.
    private final class RetiringChild {
        /// Unknown while the spawn it belongs to is still unanswered.
        var hostGeneration: Int?
        var releaseSent = false
        /// The Host reported the exit, or answered the release.
        var isGone = false

        init(hostGeneration: Int?) { self.hostGeneration = hostGeneration }
    }

    private let spawner: PickyChildDaemonSpawning
    private let configuration: Configuration
    private var nextChildGeneration = 0
    private var children: [String: Child] = [:]
    private var retiringChildren: [String: [RetiringChild]] = [:]
    private var spawnTimeoutTasks: [String: Task<Void, Never>] = [:]
    private var reconcileTask: Task<Void, Never>?

    @Published private(set) var activeChildSessionIds: Set<String> = []

    /// Bumped every time a child's endpoint becomes known. `activeChildSessionIds`
    /// changes at spawn start, when `endpoint(for:)` is still nil, so an observer
    /// that needs the address (the remote daemon topology) has nothing to react
    /// to without this.
    @Published private(set) var childEndpointRevision = 0

    /// Closure invoked when an already-ready child daemon exits without the pool having released
    /// it. A post-ready crash invalidates the cached endpoint immediately. The router subscribes to
    /// this hook so it can disconnect the cached websocket client instead of letting
    /// `WebSocketPickyAgentClient.receiveLoop` reconnect forever to a dead random port. `exitCode`
    /// is `nil` when the Host reported no exit status (a daemon it could not wait for).
    var onChildExitAfterReady: ((_ sessionId: String, _ exitCode: Int32?) -> Void)?

    init(
        configuration: Configuration,
        factory: PickyChildDaemonSpawning? = nil
    ) {
        self.configuration = configuration
        self.spawner = factory ?? UnavailableChildDaemonSpawner()
        spawner.onChildExited = { [weak self] exit in self?.handleHostChildExit(exit) }
        spawner.onHostConnected = { [weak self] in self?.reconcileWithHost() }
    }

    /// Asks the Host for a new child daemon for the given Pickle session and waits until it reports
    /// a bound port. The returned endpoint is what the router uses to build a per-child websocket
    /// client.
    func spawnChild(sessionId: String, cwd: String) async throws -> PickyChildDaemonEndpoint {
        if children[sessionId] != nil { throw PickyAgentDaemonPoolError.duplicateSessionId(sessionId) }

        let launch = makeChildLaunch()

        // withTaskCancellationHandler so a `Task { try await pool.spawnChild(...) }` cancelled
        // by the caller still tears down the half-booted child instead of letting it linger
        // until the spawnTimeout fires (and blocking the next spawn with duplicateSessionId).
        return try await withTaskCancellationHandler(
            operation: {
                try await withCheckedThrowingContinuation { [weak self] (continuation: CheckedContinuation<PickyChildDaemonEndpoint, Error>) in
                    guard let self else { continuation.resume(throwing: CancellationError()); return }
                    self.nextChildGeneration += 1
                    let child = Child(generation: self.nextChildGeneration, continuation: continuation)
                    self.children[sessionId] = child
                    self.activeChildSessionIds.insert(sessionId)
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        await self.waitForRetiringChildren(of: sessionId, whileCurrent: child)
                        guard self.children[sessionId] === child else {
                            // Abandoned while waiting: nothing was started.
                            child.retiring?.isGone = true
                            return
                        }
                        // The spawn's own bound starts when the request goes out, not while an earlier
                        // child of this session is still exiting.
                        self.scheduleSpawnTimeout(sessionId: sessionId, timeout: self.configuration.spawnTimeout)
                        let outcome: Result<PickyChildDaemonSpawnResult, PickyChildDaemonSpawnFailure>
                        do {
                            outcome = .success(try await self.spawner.spawnChild(sessionId: sessionId, cwd: cwd, launch: launch))
                        } catch let failure as PickyChildDaemonSpawnFailure {
                            outcome = .failure(failure)
                        } catch {
                            outcome = .failure(.failed(error.localizedDescription))
                        }
                        self.finishSpawn(sessionId: sessionId, child: child, outcome: outcome)
                    }
                }
            },
            onCancel: { [weak self] in
                Task { @MainActor in self?.terminateChild(sessionId: sessionId) }
            }
        )
    }

    func captureRelease(sessionId: String, context: PickyChildReleaseContext) -> PickyChildReleaseCapture? {
        guard context.isComplete, let child = children[sessionId], child.endpoint != nil,
              let hostGeneration = child.hostGeneration else { return nil }
        return PickyChildReleaseCapture(
            sessionId: sessionId, childGeneration: child.generation,
            childIdentity: ObjectIdentifier(child), hostGeneration: hostGeneration, context: context
        )
    }

    /// Router authenticates/correlates the response and supplies current owner,
    /// intent and prepared revisions after the await. Tokens are not self-authenticating.
    /// No suspension or session lookup occurs between final validation and removal; the Host is
    /// asked to release that generation right after.
    @discardableResult
    func terminateChild(
        capture: PickyChildReleaseCapture, result: PickyAsyncTaskCommandResult,
        currentContext: PickyChildReleaseContext
    ) -> Bool {
        guard currentContext.isComplete,
              currentContext.requestId == capture.context.requestId,
              result.type == "asyncTaskCommandResult", result.outcome == .settled,
              result.requestId == capture.context.requestId,
              result.sessionId == capture.sessionId,
              result.daemonInstanceId == currentContext.daemonInstanceId,
              result.runtimeInstanceId == currentContext.runtimeInstanceId,
              result.workRevision == currentContext.workRevision,
              result.controlGeneration == currentContext.controlGeneration,
              !result.operationId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let approval = result.releaseApproval,
              currentContext.daemonInstanceId == capture.context.daemonInstanceId,
              currentContext.runtimeInstanceId == capture.context.runtimeInstanceId,
              currentContext.archiveIntentId == capture.context.archiveIntentId,
              currentContext.workRevision >= capture.context.workRevision,
              currentContext.controlGeneration >= capture.context.controlGeneration,
              approval.operationId == result.operationId,
              !approval.releaseToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              approval.sessionId == capture.sessionId,
              approval.daemonInstanceId == currentContext.daemonInstanceId,
              approval.runtimeInstanceId == currentContext.runtimeInstanceId,
              approval.archiveIntentId == currentContext.archiveIntentId,
              approval.workRevision == currentContext.workRevision,
              approval.controlGeneration == currentContext.controlGeneration,
              approval.childGeneration == capture.childGeneration,
              let child = children[capture.sessionId],
              ObjectIdentifier(child) == capture.childIdentity,
              child.generation == capture.childGeneration,
              child.hostGeneration == capture.hostGeneration else { return false }
        retire(sessionId: capture.sessionId, child: child, releaseFromHost: true)
        return true
    }

    /// Gracefully release a child daemon. Safe to call regardless of whether the child is
    /// currently spawning, running, or already exited; subsequent calls are no-ops. The child
    /// leaves the pool at once; the Host is asked to stop the process.
    func terminateChild(sessionId: String) {
        guard let child = children[sessionId] else { return }
        retire(sessionId: sessionId, child: child, releaseFromHost: true)
    }

    /// Look up a previously resolved endpoint without spawning. Useful for routers that need
    /// to know whether a child exists before forwarding a command.
    func endpoint(for sessionId: String) -> PickyChildDaemonEndpoint? {
        children[sessionId]?.endpoint
    }

    /// True while any daemon for this session may still be alive: the current child, and a child
    /// that was released but whose exit the Host has not reported or answered yet.
    func hasLiveChildProcess(sessionId: String) -> Bool {
        if children[sessionId] != nil { return true }
        return hasLiveRetiringChild(sessionId: sessionId)
    }

    /// Waits up to `timeout` for every released daemon of this session to be reported gone. Returns
    /// false when one is still alive at the deadline, so the caller can refuse to write rather than
    /// assume the daemon is gone.
    func awaitChildProcessExit(sessionId: String, timeout: TimeInterval) async -> Bool {
        let deadline = Date().addingTimeInterval(max(timeout, 0))
        while hasLiveChildProcess(sessionId: sessionId) {
            if Date() >= deadline { return false }
            try? await Task.sleep(nanoseconds: 25_000_000)
        }
        return true
    }

    /// Release every child: each leaves the pool at once and the Host is asked to stop each one.
    func terminateAllChildren() {
        for sessionId in Array(children.keys) {
            terminateChild(sessionId: sessionId)
        }
    }

    /// For app quit and update relaunch only. The pool forgets every child and sends the Host
    /// nothing: stopping the Host is what stops the daemons (it signals them all and kills what is
    /// left after 1.5 s), and the main thread must not wait on a socket round trip to the Host
    /// that is about to go away. Anything that needs a child released while the Host keeps running
    /// uses `terminateChild(sessionId:)` or `terminateAllChildren()`.
    func forgetChildrenForHostShutdown() {
        for sessionId in Array(children.keys) {
            guard let child = children[sessionId] else { continue }
            retire(sessionId: sessionId, child: child, releaseFromHost: false)
        }
    }

    // MARK: - Internal

    /// What the Host needs to start a child, read fresh for every spawn from the settings the same
    /// way the child's launcher environment used to be built: Pi directory and binary as
    /// `PickyPiInstallation` resolves them, the archived-Pickle deletion flag from the settings
    /// file, the Pickle model and thinking level from the settings provider.
    private func makeChildLaunch() -> PickyChildDaemonLaunch {
        let settings = configuration.settingsProvider().normalizedPaths()
        var environment = configuration.environment
        environment["PATH"] = PickyAgentDaemonConfiguration.augmentedExecutablePATH(from: environment)
        let resolved = PickyPiInstallation.resolve(
            preferences: PickyPiInstallationPreferences(binaryPath: settings.piBinaryPath, codingAgentDir: settings.piCodingAgentDir),
            environment: environment
        )
        var piBinaryPath: String?
        if let binaryURL = resolved.binaryURL, PickyAgentDaemonConfiguration.isExecutableRegularFile(atPath: binaryURL.path) {
            piBinaryPath = binaryURL.path
        }
        let model = settings.pickleAgentModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        return PickyChildDaemonLaunch(
            piCodingAgentDir: resolved.codingAgentDirURL.path,
            piBinaryPath: piBinaryPath,
            archivedPickleAutoDelete: PickySettingsStore(appSupportRoot: configuration.appSupportRoot).load().archivedPickleAutoDeleteEnabled,
            pickleModel: model.isEmpty ? nil : model,
            pickleThinkingLevel: settings.pickleAgentThinkingLevel.agentdValue
        )
    }

    /// Removes the child from the pool synchronously. The daemon stays "live" until the Host
    /// reports it gone, and the Host is asked to release it (right now when its generation is
    /// known, when the spawn answers otherwise).
    private func retire(sessionId: String, child: Child, releaseFromHost: Bool) {
        child.resolve(.failure(CancellationError()))
        let retiring = RetiringChild(hostGeneration: child.hostGeneration)
        child.retiring = retiring
        retiringChildren[sessionId, default: []].append(retiring)
        spawnTimeoutTasks[sessionId]?.cancel()
        spawnTimeoutTasks.removeValue(forKey: sessionId)
        children.removeValue(forKey: sessionId)
        activeChildSessionIds.remove(sessionId)
        if releaseFromHost { sendRelease(sessionId: sessionId, retiring: retiring) }
    }

    private func sendRelease(sessionId: String, retiring: RetiringChild) {
        guard let generation = retiring.hostGeneration, !retiring.releaseSent, !retiring.isGone else { return }
        retiring.releaseSent = true
        Task { @MainActor [spawner] in
            do {
                try await spawner.releaseChild(sessionId: sessionId, generation: generation)
                retiring.isGone = true
            } catch {
                // The Host could not answer. Its exit report, or the listing after the connection
                // comes back, settles this child.
            }
        }
    }

    private func hasLiveRetiringChild(sessionId: String) -> Bool {
        guard let retiring = retiringChildren[sessionId] else { return false }
        let stillRunning = retiring.filter { !$0.isGone }
        retiringChildren[sessionId] = stillRunning.isEmpty ? nil : stillRunning
        return !stillRunning.isEmpty
    }

    private func waitForRetiringChildren(of sessionId: String, whileCurrent child: Child) async {
        let deadline = Date().addingTimeInterval(max(configuration.retiringExitWait, 0))
        while children[sessionId] === child, hasLiveRetiringChild(sessionId: sessionId), Date() < deadline {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func finishSpawn(
        sessionId: String, child: Child,
        outcome: Result<PickyChildDaemonSpawnResult, PickyChildDaemonSpawnFailure>
    ) {
        guard children[sessionId] === child else {
            // The child left the pool (cancelled, timed out, released) before the Host answered.
            guard let retiring = child.retiring else { return }
            switch outcome {
            case .success(let result):
                retiring.hostGeneration = result.generation
                sendRelease(sessionId: sessionId, retiring: retiring)
            case .failure:
                retiring.isGone = true
            }
            return
        }
        switch outcome {
        case .success(let result):
            child.hostGeneration = result.generation
            let endpoint = PickyChildDaemonEndpoint(
                sessionId: sessionId,
                host: "127.0.0.1",
                port: result.port,
                token: configuration.token
            )
            spawnTimeoutTasks[sessionId]?.cancel()
            spawnTimeoutTasks.removeValue(forKey: sessionId)
            child.resolve(.success(endpoint))
            childEndpointRevision &+= 1
        case .failure(let failure):
            failPendingSpawn(sessionId: sessionId, error: Self.poolError(for: failure, sessionId: sessionId), hostAnswered: true)
        }
    }

    private static func poolError(for failure: PickyChildDaemonSpawnFailure, sessionId: String) -> PickyAgentDaemonPoolError {
        switch failure {
        case .alreadyRunning: .duplicateSessionId(sessionId)
        case .timedOut(let seconds): .spawnTimedOut(sessionId: sessionId, seconds: seconds)
        case .exitedBeforeReady(let exitCode): .childExitedBeforeReady(sessionId: sessionId, exitCode: exitCode)
        case .failed(let message), .hostUnavailable(let message): .childFailedPreflight(sessionId: sessionId, message: message)
        }
    }

    private func scheduleSpawnTimeout(sessionId: String, timeout: TimeInterval) {
        spawnTimeoutTasks[sessionId]?.cancel()
        let nanos = UInt64(max(timeout, 0) * 1_000_000_000)
        spawnTimeoutTasks[sessionId] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: nanos)
            guard !Task.isCancelled else { return }
            await MainActor.run {
                self?.failPendingSpawn(sessionId: sessionId, error: .spawnTimedOut(sessionId: sessionId, seconds: timeout), hostAnswered: false)
            }
        }
    }

    /// `hostAnswered` is false when the pool gives up on its own: the Host may still start the
    /// daemon, and it is released when the Host's answer arrives.
    private func failPendingSpawn(sessionId: String, error: PickyAgentDaemonPoolError, hostAnswered: Bool) {
        guard let child = children[sessionId], child.endpoint == nil else { return }
        child.resolve(.failure(error))
        spawnTimeoutTasks[sessionId]?.cancel()
        spawnTimeoutTasks.removeValue(forKey: sessionId)
        children.removeValue(forKey: sessionId)
        activeChildSessionIds.remove(sessionId)
        guard !hostAnswered else { return }
        let retiring = RetiringChild(hostGeneration: nil)
        child.retiring = retiring
        retiringChildren[sessionId, default: []].append(retiring)
    }

    /// An exit the Host reports. A daemon the pool released is now gone. A daemon the pool still
    /// holds that exited ready is a crash (or a Host-initiated stop): the pool forgets it and the
    /// router drops its client. An exit before ready needs no handling here: the Host answers that
    /// spawn with an error.
    private func handleHostChildExit(_ exit: PickyChildDaemonExit) {
        for retiring in retiringChildren[exit.sessionId] ?? [] where retiring.hostGeneration == exit.generation {
            retiring.isGone = true
        }
        guard let child = children[exit.sessionId], child.hostGeneration == exit.generation else { return }
        handlePostReadyChildExit(sessionId: exit.sessionId, exitCode: Self.exitCode(of: exit))
    }

    /// `Process.terminationStatus` reported a signal as its number; keep that for the signals a
    /// daemon realistically dies of. `nil` only when the Host has no status at all.
    private static func exitCode(of exit: PickyChildDaemonExit) -> Int32? {
        if let code = exit.exitCode { return code }
        guard let signal = exit.signal else { return nil }
        let numbers: [String: Int32] = ["SIGHUP": 1, "SIGINT": 2, "SIGABRT": 6, "SIGKILL": 9, "SIGSEGV": 11, "SIGTERM": 15]
        return numbers[signal] ?? -1
    }

    /// The Host's connection came up. Exits reported while it was down are lost, so ask what the
    /// Host runs and treat every daemon the pool knew that is missing (or replaced by another
    /// generation) as exited. Only daemons whose generation was known before the question was
    /// asked count: one that became ready in the meantime may not be in the answer yet.
    private func reconcileWithHost() {
        var known: [(sessionId: String, child: Child, generation: Int)] = []
        for (sessionId, child) in children {
            if let generation = child.hostGeneration { known.append((sessionId, child, generation)) }
        }
        var retiring: [(sessionId: String, entry: RetiringChild, generation: Int)] = []
        for (sessionId, entries) in retiringChildren {
            for entry in entries where !entry.isGone {
                if let generation = entry.hostGeneration { retiring.append((sessionId, entry, generation)) }
            }
        }
        guard !known.isEmpty || !retiring.isEmpty else { return }
        reconcileTask?.cancel()
        reconcileTask = Task { @MainActor [weak self, spawner] in
            // A failed question means the connection dropped again; the next hello asks again.
            guard let listing = try? await spawner.listChildren(), !Task.isCancelled, let self else { return }
            let running = Set(listing.map { "\($0.sessionId)#\($0.generation)" })
            for entry in retiring where !running.contains("\(entry.sessionId)#\(entry.generation)") {
                entry.entry.isGone = true
            }
            for entry in known where !running.contains("\(entry.sessionId)#\(entry.generation)") {
                guard self.children[entry.sessionId] === entry.child else { continue }
                self.handlePostReadyChildExit(sessionId: entry.sessionId, exitCode: nil)
            }
        }
    }

    private func handlePostReadyChildExit(sessionId: String, exitCode: Int32?) {
        guard children[sessionId] != nil else { return }
        spawnTimeoutTasks[sessionId]?.cancel()
        spawnTimeoutTasks.removeValue(forKey: sessionId)
        children.removeValue(forKey: sessionId)
        activeChildSessionIds.remove(sessionId)
        onChildExitAfterReady?(sessionId, exitCode)
    }
}
