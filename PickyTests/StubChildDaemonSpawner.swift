//
//  StubChildDaemonSpawner.swift
//  PickyTests
//
//  Stands in for the Host's Pickle children when a test needs them: the router asks a
//  `PickyChildDaemonReleasing` to stop a Pickle's child, and this answers without any process. The Host starts
//  every child (for a creation command, and again for a command that needs one), so a test stands one up with
//  `startRunning` (or `PickyAgentClientRouter.spawnChildClient`, which does that and returns the Host client).
//  A release is answered the way the Host answers it, once the process is really gone: by default that is when
//  the test calls `emitTermination` for the released child.
//

import Foundation
@testable import Picky

/// One child daemon the stub runs. `terminationCount` counts release requests for it.
@MainActor
final class StubChildDaemonRunner {
    private static var nextId = 0

    let id: Int
    let sessionId: String
    let cwd: String
    fileprivate(set) var generation: Int
    fileprivate(set) var launchCount = 0
    fileprivate(set) var terminationCount = 0
    fileprivate(set) var isReady = false
    fileprivate(set) var hasExited = false
    fileprivate unowned let spawner: StubChildDaemonSpawner

    var port: Int { 49_000 + id }

    fileprivate init(sessionId: String, cwd: String, generation: Int, spawner: StubChildDaemonSpawner) {
        Self.nextId += 1
        id = Self.nextId
        self.sessionId = sessionId
        self.cwd = cwd
        self.generation = generation
        self.spawner = spawner
    }

    /// Kept for tests that follow the earlier flow: a stood-up child is ready already.
    func emitReady() {}
    /// The child process exits on its own (not because it was released).
    func emitTermination(exitCode: Int32) { spawner.terminate(self, exitCode: exitCode) }
}

@MainActor
final class StubChildDaemonSpawner: PickyChildDaemonReleasing {
    /// The newest runner per session.
    private(set) var runners: [String: StubChildDaemonRunner] = [:]
    /// Every runner in the order they were stood up.
    private(set) var allRunners: [StubChildDaemonRunner] = []
    private(set) var listCallCount = 0
    /// When true, a release ends the child and is answered at once, as a Host whose child exits
    /// promptly would. Otherwise the release waits for `emitTermination`, so a test can observe
    /// the window in which the daemon was asked to stop but is not gone.
    var answersReleasesAtOnce = false
    /// Makes the Host's listing fail the way a dropped connection does: a release then does nothing.
    var listingFails = false

    private var generations: [String: Int] = [:]
    private var releaseWaiters: [Int: [CheckedContinuation<Void, Never>]] = [:]
    /// What the Host would report as running: ready and not yet exited.
    private var running: [String: StubChildDaemonRunner] = [:]

    init() {}

    func runner(for sessionId: String) -> StubChildDaemonRunner? { runners[sessionId] }

    /// A child the Host runs for the session, as after a creation command or a command that needed one.
    @discardableResult
    func startRunning(sessionId: String, cwd: String) -> StubChildDaemonRunner {
        if let existing = running[sessionId] { return existing }
        let generation = (generations[sessionId] ?? 0) + 1
        generations[sessionId] = generation
        let runner = StubChildDaemonRunner(sessionId: sessionId, cwd: cwd, generation: generation, spawner: self)
        runner.launchCount = 1
        runner.isReady = true
        runners[sessionId] = runner
        allRunners.append(runner)
        running[sessionId] = runner
        return runner
    }

    /// Kept for tests that follow the earlier flow: a stood-up child is ready already.
    func emitReady(for sessionId: String) {}

    /// The runner for `sessionId` once it has been stood up.
    func waitForRunner(sessionId: String, timeoutMs: Int = 2_000) async throws -> StubChildDaemonRunner {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
        while Date() < deadline {
            if let runner = runners[sessionId], runner.launchCount > 0 { return runner }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        throw StubChildDaemonWaitTimeout(sessionId: sessionId)
    }

    /// The child the Host runs for the session, unless a release for it is in flight (the router no longer counts it).
    func endpoint(for sessionId: String) -> StubChildDaemonRunner? {
        guard let runner = running[sessionId], runner.terminationCount == 0 else { return nil }
        return runner
    }

    /// Sessions whose child runs and has not been asked to stop.
    var activeChildSessionIds: Set<String> {
        Set(running.values.filter { $0.terminationCount == 0 }.map(\.sessionId))
    }

    /// Asks the Host to release every child, the way the router does one by one.
    func terminateAllChildren() {
        for sessionId in Array(running.keys) {
            Task { @MainActor in await releaseChild(sessionId: sessionId) }
        }
    }

    // MARK: PickyChildDaemonReleasing

    func releaseChild(sessionId: String) async {
        listCallCount += 1
        if listingFails { return }
        for runner in running.values where runner.sessionId == sessionId {
            runner.terminationCount += 1
            if answersReleasesAtOnce {
                finishExit(runner)
                continue
            }
            guard !runner.hasExited else { continue }
            await withCheckedContinuation { releaseWaiters[runner.id, default: []].append($0) }
        }
    }

    // MARK: Runner side

    fileprivate func terminate(_ runner: StubChildDaemonRunner, exitCode: Int32) {
        finishExit(runner)
    }

    /// The process is gone: any release waiting for it is answered.
    private func finishExit(_ runner: StubChildDaemonRunner) {
        guard !runner.hasExited else { return }
        runner.hasExited = true
        if running[runner.sessionId] === runner { running.removeValue(forKey: runner.sessionId) }
        for waiter in releaseWaiters.removeValue(forKey: runner.id) ?? [] { waiter.resume() }
    }
}

struct StubChildDaemonWaitTimeout: Error { let sessionId: String }

extension PickyAgentClientRouter {
    /// Stands a child up for the session in the stub, as the Host does for a creation command, and returns the app's one
    /// Host client. The app spawns nothing in production; this is only how a test gets a running child.
    func spawnChildClient(sessionId: String, cwd: String) async throws -> PickyAgentClient {
        (childReleaser as? StubChildDaemonSpawner)?.startRunning(sessionId: sessionId, cwd: cwd)
        return primaryClient
    }
}
