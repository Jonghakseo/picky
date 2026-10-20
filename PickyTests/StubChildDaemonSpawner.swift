//
//  StubChildDaemonSpawner.swift
//  PickyTests
//
//  Stands in for the Host when a test needs Pickle child daemons: the pool asks a
//  `PickyChildDaemonSpawning` to spawn and release them, and this answers without any process. A
//  spawn stays pending until the test makes the child ready (`emitReady`) or lets it exit
//  (`emitTermination`), the way a real child reports over the Host. A release is answered the way the
//  Host answers it, once the process is really gone: by default that is when the test calls
//  `emitTermination` for the released child.
//

import Foundation
@testable import Picky

/// One child daemon the stub was asked to start. `launchCount` is 1 from the moment the spawn was
/// requested; `terminationCount` counts release requests for this daemon.
@MainActor
final class StubChildDaemonRunner {
    private static var nextId = 0

    let id: Int
    let sessionId: String
    let cwd: String
    let launch: PickyChildDaemonLaunch
    fileprivate(set) var generation: Int
    fileprivate(set) var launchCount = 0
    fileprivate(set) var terminationCount = 0
    fileprivate(set) var isReady = false
    fileprivate(set) var hasExited = false
    fileprivate unowned let spawner: StubChildDaemonSpawner

    var port: Int { 49_000 + id }

    fileprivate init(sessionId: String, cwd: String, launch: PickyChildDaemonLaunch, generation: Int, spawner: StubChildDaemonSpawner) {
        Self.nextId += 1
        id = Self.nextId
        self.sessionId = sessionId
        self.cwd = cwd
        self.launch = launch
        self.generation = generation
        self.spawner = spawner
    }

    /// The Host reports this child ready on `port`.
    func emitReady() { spawner.makeReady(self) }
    /// The child process exits on its own (not because it was released).
    func emitTermination(exitCode: Int32) { spawner.terminate(self, exitCode: exitCode) }
}

@MainActor
final class StubChildDaemonSpawner: PickyChildDaemonSpawning {
    var onChildExited: ((PickyChildDaemonExit) -> Void)?
    var onHostConnected: (() -> Void)?

    /// The newest runner per session.
    private(set) var runners: [String: StubChildDaemonRunner] = [:]
    /// Every runner in the order the spawns were requested.
    private(set) var allRunners: [StubChildDaemonRunner] = []
    private(set) var listCallCount = 0
    /// When true, a release ends the child and is answered at once, as a Host whose child exits
    /// promptly would. Otherwise the release waits for `emitTermination`, so a test can observe
    /// the window in which the daemon was asked to stop but is not gone.
    var answersReleasesAtOnce = false
    /// Makes `listChildren` fail the way a dropped connection does.
    var listingFails = false

    private var generations: [String: Int] = [:]
    private var pendingSpawns: [Int: CheckedContinuation<PickyChildDaemonSpawnResult, Error>] = [:]
    private var releaseWaiters: [Int: [CheckedContinuation<Void, Never>]] = [:]
    /// What the Host would report as running: ready and not yet exited or released.
    private var running: [String: StubChildDaemonRunner] = [:]

    init() {}

    func runner(for sessionId: String) -> StubChildDaemonRunner? { runners[sessionId] }

    /// Makes the newest child of `sessionId` ready on its port.
    func emitReady(for sessionId: String) {
        runners[sessionId]?.emitReady()
    }

    /// Polls until a spawn for `sessionId` has been requested. Used instead of fixed sleeps to keep
    /// these tests deterministic across CI runs of different shapes.
    func waitForRunner(sessionId: String, timeoutMs: Int = 2_000) async throws -> StubChildDaemonRunner {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
        while Date() < deadline {
            if let runner = runners[sessionId], runner.launchCount > 0 { return runner }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        throw StubChildDaemonWaitTimeout(sessionId: sessionId)
    }

    /// The connection to the Host dropped and came back to a Host that runs only `surviving` (session
    /// ids) and, for `replaced`, a newer daemon of the same session with the next generation. Any
    /// other child is gone, and no exit was reported for it.
    func reconnectHost(surviving: Set<String> = [], replaced: Set<String> = []) {
        for (sessionId, runner) in running where !surviving.contains(sessionId) {
            runner.hasExited = true
            running.removeValue(forKey: sessionId)
            for waiter in releaseWaiters.removeValue(forKey: runner.id) ?? [] { waiter.resume() }
            if replaced.contains(sessionId) {
                let generation = (generations[sessionId] ?? 0) + 1
                generations[sessionId] = generation
                let newer = StubChildDaemonRunner(sessionId: sessionId, cwd: runner.cwd, launch: runner.launch, generation: generation, spawner: self)
                newer.launchCount = 1
                newer.isReady = true
                runners[sessionId] = newer
                allRunners.append(newer)
                running[sessionId] = newer
            }
        }
        onHostConnected?()
    }

    // MARK: PickyChildDaemonSpawning

    func spawnChild(sessionId: String, cwd: String, launch: PickyChildDaemonLaunch) async throws -> PickyChildDaemonSpawnResult {
        let generation = (generations[sessionId] ?? 0) + 1
        generations[sessionId] = generation
        let runner = StubChildDaemonRunner(sessionId: sessionId, cwd: cwd, launch: launch, generation: generation, spawner: self)
        runner.launchCount = 1
        runners[sessionId] = runner
        allRunners.append(runner)
        return try await withCheckedThrowingContinuation { pendingSpawns[runner.id] = $0 }
    }

    func releaseChild(sessionId: String, generation: Int) async throws {
        guard let runner = allRunners.last(where: { $0.sessionId == sessionId && $0.generation == generation }) else { return }
        runner.terminationCount += 1
        if answersReleasesAtOnce {
            finishExit(runner, exitCode: 0)
            return
        }
        guard !runner.hasExited else { return }
        await withCheckedContinuation { releaseWaiters[runner.id, default: []].append($0) }
    }

    func listChildren() async throws -> [PickyChildDaemonListing] {
        listCallCount += 1
        if listingFails { throw PickyChildDaemonSpawnFailure.hostUnavailable("The connection to the Host dropped.") }
        return running.values.map { PickyChildDaemonListing(sessionId: $0.sessionId, generation: $0.generation, port: $0.port) }
    }

    // MARK: Runner side

    fileprivate func makeReady(_ runner: StubChildDaemonRunner) {
        guard let pending = pendingSpawns.removeValue(forKey: runner.id) else { return }
        runner.isReady = true
        running[runner.sessionId] = runner
        pending.resume(returning: PickyChildDaemonSpawnResult(generation: runner.generation, port: runner.port))
    }

    fileprivate func terminate(_ runner: StubChildDaemonRunner, exitCode: Int32) {
        guard !runner.hasExited else { return }
        if let pending = pendingSpawns.removeValue(forKey: runner.id) {
            runner.hasExited = true
            pending.resume(throwing: PickyChildDaemonSpawnFailure.exitedBeforeReady(exitCode: exitCode))
            for waiter in releaseWaiters.removeValue(forKey: runner.id) ?? [] { waiter.resume() }
            return
        }
        finishExit(runner, exitCode: exitCode)
    }

    /// The process is gone: the Host reports the exit, then answers any release waiting for it.
    private func finishExit(_ runner: StubChildDaemonRunner, exitCode: Int32) {
        guard !runner.hasExited else { return }
        runner.hasExited = true
        if running[runner.sessionId] === runner { running.removeValue(forKey: runner.sessionId) }
        onChildExited?(PickyChildDaemonExit(
            sessionId: runner.sessionId, generation: runner.generation, exitCode: exitCode, signal: nil,
            requested: runner.terminationCount > 0
        ))
        for waiter in releaseWaiters.removeValue(forKey: runner.id) ?? [] { waiter.resume() }
    }
}

struct StubChildDaemonWaitTimeout: Error { let sessionId: String }
