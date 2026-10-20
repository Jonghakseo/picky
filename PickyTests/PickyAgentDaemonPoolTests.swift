//
//  PickyAgentDaemonPoolTests.swift
//  PickyTests
//
//  The pool's contract with the Host side: what a spawn asks for, when a child counts as live, and
//  how exits and a reconnecting Host change what the app believes. The processes are stubbed
//  (`StubChildDaemonSpawner`); the Host's own behavior is covered by agentd/src/host.
//

import Foundation
import Testing
@testable import Picky

private func tempRoot() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("picky-pool-\(UUID().uuidString)", isDirectory: true)
}

@MainActor
private func makePool(
    root: URL,
    spawner: StubChildDaemonSpawner,
    spawnTimeout: TimeInterval = 5,
    retiringExitWait: TimeInterval = 15,
    environment: [String: String] = ["PATH": "/usr/bin"],
    settingsProvider: @escaping () -> PickySettings = { PickySettings.defaults() }
) -> PickyAgentDaemonPool {
    PickyAgentDaemonPool(
        configuration: PickyAgentDaemonPool.Configuration(
            token: "shared-token",
            appSupportRoot: root,
            spawnTimeout: spawnTimeout,
            environment: environment,
            bundleResourceURL: nil,
            settingsProvider: settingsProvider,
            retiringExitWait: retiringExitWait
        ),
        factory: spawner
    )
}

@MainActor
private func waitUntil(timeout: TimeInterval = 2, _ predicate: @escaping @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for daemon pool condition")
}

@MainActor
struct PickyAgentDaemonPoolTests {
    @Test func spawnChildResolvesWhenTheHostReportsTheChildReady() async throws {
        let root = tempRoot()
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: root, spawner: spawner)

        let spawnTask = Task { try await pool.spawnChild(sessionId: "pickle-1", cwd: "/tmp/ws") }
        let runner = try await spawner.waitForRunner(sessionId: "pickle-1")
        #expect(runner.cwd == "/tmp/ws")
        runner.emitReady()

        let endpoint = try await spawnTask.value
        #expect(endpoint.sessionId == "pickle-1")
        #expect(endpoint.port == runner.port)
        #expect(endpoint.token == "shared-token")
        #expect(endpoint.url.absoluteString == "ws://127.0.0.1:\(runner.port)/")
        #expect(pool.activeChildSessionIds.contains("pickle-1"))
    }

    @Test func spawnReadsTheLaunchFieldsFromFreshSettingsEveryTime() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let agentDir = root.appendingPathComponent("pi-agent", isDirectory: true)
        try FileManager.default.createDirectory(at: agentDir, withIntermediateDirectories: true)
        let piBinary = root.appendingPathComponent("pi")
        try "#!/bin/sh\n".write(to: piBinary, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: piBinary.path)
        var settings = PickySettings.defaults()
        settings.pickleAgentModelPattern = "  openai/gpt-5.5 "
        settings.pickleAgentThinkingLevel = .xhigh
        settings.piCodingAgentDir = agentDir.path
        settings.piBinaryPath = piBinary.path
        var current = settings
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: root, spawner: spawner, settingsProvider: { current })

        let first = Task { try await pool.spawnChild(sessionId: "first", cwd: "/tmp/ws") }
        let firstRunner = try await spawner.waitForRunner(sessionId: "first")
        firstRunner.emitReady()
        _ = try await first.value
        #expect(firstRunner.launch.pickleModel == "openai/gpt-5.5")
        #expect(firstRunner.launch.pickleThinkingLevel == "xhigh")
        #expect(firstRunner.launch.piCodingAgentDir == agentDir.path)
        #expect(firstRunner.launch.piBinaryPath == piBinary.path)

        // A later settings change reaches the next child without anything restarting.
        current.pickleAgentModelPattern = ""
        current.pickleAgentThinkingLevel = .automatic
        current.piBinaryPath = ""
        let second = Task { try await pool.spawnChild(sessionId: "second", cwd: "/tmp/ws") }
        let secondRunner = try await spawner.waitForRunner(sessionId: "second")
        secondRunner.emitReady()
        _ = try await second.value
        #expect(secondRunner.launch.pickleModel == nil)
        #expect(secondRunner.launch.pickleThinkingLevel == nil)
        #expect(secondRunner.launch.piBinaryPath != piBinary.path)
    }

    @Test func spawnPassesTheArchivedPickleDeletionChoiceFromTheSettingsFile() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: root, spawner: spawner)

        let defaultSpawn = Task { try await pool.spawnChild(sessionId: "default", cwd: "/tmp/ws") }
        let defaultRunner = try await spawner.waitForRunner(sessionId: "default")
        #expect(defaultRunner.launch.archivedPickleAutoDelete == PickySettings.defaults().archivedPickleAutoDeleteEnabled)
        defaultRunner.emitReady()
        _ = try await defaultSpawn.value

        let settingsDirectory = root.appendingPathComponent("Settings", isDirectory: true)
        try FileManager.default.createDirectory(at: settingsDirectory, withIntermediateDirectories: true)
        try #"{"archivedPickleAutoDeleteEnabled": false}"#.write(
            to: settingsDirectory.appendingPathComponent("settings.json"), atomically: true, encoding: .utf8
        )
        let optedOut = Task { try await pool.spawnChild(sessionId: "opted-out", cwd: "/tmp/ws") }
        let optedOutRunner = try await spawner.waitForRunner(sessionId: "opted-out")
        #expect(optedOutRunner.launch.archivedPickleAutoDelete == false)
        optedOutRunner.emitReady()
        _ = try await optedOut.value
    }

    @Test func spawnChildFailsWhenChildExitsBeforeReady() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        let spawnTask = Task { try await pool.spawnChild(sessionId: "pickle-2", cwd: "/tmp/ws") }
        let runner = try await spawner.waitForRunner(sessionId: "pickle-2")
        runner.emitTermination(exitCode: 7)

        do {
            _ = try await spawnTask.value
            #expect(Bool(false), "spawn should have failed")
        } catch let error as PickyAgentDaemonPoolError {
            #expect(error == .childExitedBeforeReady(sessionId: "pickle-2", exitCode: 7))
        }
        #expect(!pool.activeChildSessionIds.contains("pickle-2"))
    }

    @Test func spawnChildTimesOutWhenTheHostNeverAnswers() async throws {
        let spawner = StubChildDaemonSpawner()
        spawner.answersReleasesAtOnce = true
        let pool = makePool(root: tempRoot(), spawner: spawner, spawnTimeout: 0.05)
        let spawnTask = Task { try await pool.spawnChild(sessionId: "slow", cwd: "/tmp/ws") }
        let runner = try await spawner.waitForRunner(sessionId: "slow")
        do {
            _ = try await spawnTask.value
            #expect(Bool(false), "spawn should have timed out")
        } catch let error as PickyAgentDaemonPoolError {
            #expect(error == .spawnTimedOut(sessionId: "slow", seconds: 0.05))
        }
        #expect(!pool.activeChildSessionIds.contains("slow"))
        // The Host may still start the daemon the pool gave up on: it is released once it exists.
        #expect(pool.hasLiveChildProcess(sessionId: "slow"))
        runner.emitReady()
        try await waitUntil { runner.terminationCount == 1 && !pool.hasLiveChildProcess(sessionId: "slow") }
    }

    @Test func spawnChildReportsAHostThatCannotBeReached() async throws {
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: tempRoot()))
        do {
            _ = try await pool.spawnChild(sessionId: "no-host", cwd: "/tmp/ws")
            #expect(Bool(false), "spawn should have failed")
        } catch let error as PickyAgentDaemonPoolError {
            guard case .childFailedPreflight(let sessionId, _) = error else {
                Issue.record("Unexpected error \(error)")
                return
            }
            #expect(sessionId == "no-host")
        }
        #expect(!pool.activeChildSessionIds.contains("no-host"))
    }

    @Test func spawnChildRejectsDuplicateSessionId() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        let firstSpawn = Task { try await pool.spawnChild(sessionId: "pickle-3", cwd: "/tmp/ws") }
        let runner = try await spawner.waitForRunner(sessionId: "pickle-3")
        runner.emitReady()
        _ = try await firstSpawn.value

        do {
            _ = try await pool.spawnChild(sessionId: "pickle-3", cwd: "/tmp/ws-other")
            #expect(Bool(false), "second spawn should have rejected duplicate")
        } catch let error as PickyAgentDaemonPoolError {
            #expect(error == .duplicateSessionId("pickle-3"))
        }
    }

    @Test func terminateChildCancelsPendingSpawnAndReleasesTheDaemonTheHostStartsLater() async throws {
        let spawner = StubChildDaemonSpawner()
        spawner.answersReleasesAtOnce = true
        let pool = makePool(root: tempRoot(), spawner: spawner)
        let spawnTask = Task { try await pool.spawnChild(sessionId: "pickle-4", cwd: "/tmp/ws") }
        let runner = try await spawner.waitForRunner(sessionId: "pickle-4")
        pool.terminateChild(sessionId: "pickle-4")
        do {
            _ = try await spawnTask.value
            #expect(Bool(false), "spawn should have been cancelled")
        } catch is CancellationError {
            // expected
        }
        #expect(pool.endpoint(for: "pickle-4") == nil)
        #expect(runner.terminationCount == 0)

        // The Host answers the spawn after all; nobody wants that daemon any more.
        runner.emitReady()
        try await waitUntil { runner.terminationCount == 1 }
        try await waitUntil { !pool.hasLiveChildProcess(sessionId: "pickle-4") }
    }

    @Test func postReadyExitTheHostReportsInvalidatesEndpointAndNotifiesObserver() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        var exited: [(String, Int32?)] = []
        pool.onChildExitAfterReady = { sessionId, code in exited.append((sessionId, code)) }

        let spawnTask = Task { try await pool.spawnChild(sessionId: "pickle-post", cwd: "/tmp/ws") }
        let runner = try await spawner.waitForRunner(sessionId: "pickle-post")
        runner.emitReady()
        _ = try await spawnTask.value
        #expect(pool.endpoint(for: "pickle-post") != nil)

        runner.emitTermination(exitCode: 11)
        try await waitUntil { pool.endpoint(for: "pickle-post") == nil && exited.count == 1 }
        #expect(!pool.activeChildSessionIds.contains("pickle-post"))
        #expect(exited.first?.0 == "pickle-post")
        #expect(exited.first?.1 == 11)
        // A crashed child is not restarted behind the router's back.
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(spawner.allRunners.count == 1)
    }

    @Test func aReleasedChildIsNotACrashAndStaysLiveUntilTheHostReportsItsExit() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        var exited: [String] = []
        pool.onChildExitAfterReady = { sessionId, _ in exited.append(sessionId) }
        let spawn = Task { try await pool.spawnChild(sessionId: "release", cwd: "/tmp") }
        let runner = try await spawner.waitForRunner(sessionId: "release")
        runner.emitReady()
        _ = try await spawn.value

        pool.terminateChild(sessionId: "release")
        #expect(pool.endpoint(for: "release") == nil)
        #expect(pool.hasLiveChildProcess(sessionId: "release"))
        try await waitUntil { runner.terminationCount == 1 }
        // Asked to stop, not yet gone.
        #expect(pool.hasLiveChildProcess(sessionId: "release"))
        #expect(await pool.awaitChildProcessExit(sessionId: "release", timeout: 0.05) == false)

        runner.emitTermination(exitCode: 0)
        #expect(await pool.awaitChildProcessExit(sessionId: "release", timeout: 2))
        #expect(!pool.hasLiveChildProcess(sessionId: "release"))
        #expect(exited.isEmpty)
    }

    @Test func aReleasedChildIsGoneOnceTheHostAnswersTheRelease() async throws {
        let spawner = StubChildDaemonSpawner()
        spawner.answersReleasesAtOnce = true
        let pool = makePool(root: tempRoot(), spawner: spawner)
        let spawn = Task { try await pool.spawnChild(sessionId: "answered", cwd: "/tmp") }
        let runner = try await spawner.waitForRunner(sessionId: "answered")
        runner.emitReady()
        _ = try await spawn.value

        pool.terminateChild(sessionId: "answered")
        #expect(await pool.awaitChildProcessExit(sessionId: "answered", timeout: 2))
    }

    @Test func respawnWaitsForTheReleasedChildOfTheSameSessionToExit() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        let first = Task { try await pool.spawnChild(sessionId: "again", cwd: "/tmp") }
        let firstRunner = try await spawner.waitForRunner(sessionId: "again")
        firstRunner.emitReady()
        _ = try await first.value
        pool.terminateChild(sessionId: "again")
        try await waitUntil { firstRunner.terminationCount == 1 }

        let second = Task { try await pool.spawnChild(sessionId: "again", cwd: "/tmp") }
        // The Host allows one live daemon per session, so the second spawn is not sent yet.
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(spawner.allRunners.count == 1)

        firstRunner.emitTermination(exitCode: 0)
        try await waitUntil { spawner.allRunners.count == 2 }
        let secondRunner = try #require(spawner.allRunners.last)
        #expect(secondRunner !== firstRunner)
        secondRunner.emitReady()
        _ = try await second.value
        #expect(pool.endpoint(for: "again") != nil)
    }

    @Test func releaseApprovalRejectsStaleContextAndReleasesExactlyOnce() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: root, spawner: spawner)
        let spawn = Task { try await pool.spawnChild(sessionId: "release", cwd: "/tmp") }
        let runner = try await spawner.waitForRunner(sessionId: "release")
        runner.emitReady()
        _ = try await spawn.value
        var context = releaseContext()
        var incomplete = context
        incomplete.requestId = ""
        #expect(pool.captureRelease(sessionId: "release", context: incomplete) == nil)
        incomplete = context
        incomplete.daemonInstanceId = ""
        #expect(pool.captureRelease(sessionId: "release", context: incomplete) == nil)
        let capture = try #require(pool.captureRelease(sessionId: "release", context: context))
        // Capture exists before the server allocates its independent operation ID.
        context.workRevision += 2
        context.controlGeneration += 1
        let approval = releaseApproval(capture: capture, context: context)
        #expect(approval.operationId != context.requestId)
        let result = releaseResult(approval: approval, context: context)
        var wrongResult = result
        wrongResult.requestId = "another-request"
        #expect(!pool.terminateChild(capture: capture, result: wrongResult, currentContext: context))
        wrongResult = result; wrongResult.operationId = "another-operation"
        #expect(!pool.terminateChild(capture: capture, result: wrongResult, currentContext: context))
        wrongResult = result; wrongResult.releaseApproval = nil
        #expect(!pool.terminateChild(capture: capture, result: wrongResult, currentContext: context))
        wrongResult = result; wrongResult.outcome = .accepted
        #expect(!pool.terminateChild(capture: capture, result: wrongResult, currentContext: context))
        var invalidApprovals = [PickyReleaseApproval]()
        var invalid = approval
        invalid.operationId = "other"; invalidApprovals.append(invalid)
        invalid = approval; invalid.releaseToken = ""; invalidApprovals.append(invalid)
        invalid = approval; invalid.sessionId = "other"; invalidApprovals.append(invalid)
        invalid = approval; invalid.daemonInstanceId = "other"; invalidApprovals.append(invalid)
        invalid = approval; invalid.runtimeInstanceId = "other"; invalidApprovals.append(invalid)
        invalid = approval; invalid.childGeneration += 1; invalidApprovals.append(invalid)
        invalid = approval; invalid.archiveIntentId = "other"; invalidApprovals.append(invalid)
        invalid = approval; invalid.workRevision += 1; invalidApprovals.append(invalid)
        invalid = approval; invalid.controlGeneration += 1; invalidApprovals.append(invalid)
        for invalid in invalidApprovals {
            #expect(!pool.terminateChild(
                capture: capture,
                result: releaseResult(approval: invalid, context: context),
                currentContext: context
            ))
        }
        var changedIntent = context
        changedIntent.archiveIntentId = "new-intent"
        #expect(!pool.terminateChild(
            capture: capture,
            result: releaseResult(approval: approval, context: context),
            currentContext: changedIntent
        ))
        var changedOwner = context
        changedOwner.runtimeInstanceId = "replacement-runtime"
        #expect(!pool.terminateChild(
            capture: capture,
            result: releaseResult(approval: approval, context: context),
            currentContext: changedOwner
        ))
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(runner.terminationCount == 0)
        #expect(pool.endpoint(for: "release") != nil)
        #expect(pool.terminateChild(
            capture: capture,
            result: releaseResult(approval: approval, context: context),
            currentContext: context
        ))
        #expect(!pool.terminateChild(
            capture: capture,
            result: releaseResult(approval: approval, context: context),
            currentContext: context
        ))
        // The child is out of the pool at once; the Host is asked for exactly this generation.
        #expect(pool.endpoint(for: "release") == nil)
        #expect(!pool.activeChildSessionIds.contains("release"))
        try await waitUntil { runner.terminationCount == 1 }
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(runner.terminationCount == 1)
    }

    @Test func releaseCaptureCannotTerminateReplacementChild() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let spawner = StubChildDaemonSpawner()
        spawner.answersReleasesAtOnce = true
        let pool = makePool(root: root, spawner: spawner)
        let first = Task { try await pool.spawnChild(sessionId: "replace", cwd: "/tmp") }
        let firstRunner = try await spawner.waitForRunner(sessionId: "replace")
        firstRunner.emitReady()
        _ = try await first.value
        let context = releaseContext()
        let capture = try #require(pool.captureRelease(sessionId: "replace", context: context))
        let approval = releaseApproval(capture: capture, context: context)
        pool.terminateChild(sessionId: "replace")
        let second = Task { try await pool.spawnChild(sessionId: "replace", cwd: "/tmp") }
        try await waitUntil { spawner.allRunners.count == 2 }
        let secondRunner = try #require(spawner.allRunners.last)
        secondRunner.emitReady()
        _ = try await second.value
        #expect(!pool.terminateChild(
            capture: capture,
            result: releaseResult(approval: approval, context: context),
            currentContext: context
        ))
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(secondRunner.terminationCount == 0)
        #expect(pool.endpoint(for: "replace")?.port == secondRunner.port)
        let current = try #require(pool.captureRelease(sessionId: "replace", context: context))
        #expect(current.childGeneration != capture.childGeneration)
        #expect(pool.terminateChild(
            capture: current,
            result: releaseResult(approval: releaseApproval(capture: current, context: context), context: context),
            currentContext: context
        ))
        try await waitUntil { secondRunner.terminationCount == 1 }
    }

    @Test func releaseCaptureCannotReleaseAChildThatAlreadyExited() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: root, spawner: spawner)
        let spawn = Task { try await pool.spawnChild(sessionId: "exited", cwd: "/tmp") }
        let runner = try await spawner.waitForRunner(sessionId: "exited")
        runner.emitReady()
        _ = try await spawn.value
        let context = releaseContext()
        let capture = try #require(pool.captureRelease(sessionId: "exited", context: context))
        let approval = releaseApproval(capture: capture, context: context)
        runner.emitTermination(exitCode: 9)
        try await waitUntil { pool.endpoint(for: "exited") == nil }

        #expect(!pool.terminateChild(
            capture: capture,
            result: releaseResult(approval: approval, context: context),
            currentContext: context
        ))
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(runner.terminationCount == 0)
    }

    @Test func terminateAllChildrenAsksTheHostToReleaseEachOne() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        for sessionId in ["a", "b"] {
            let spawn = Task { try await pool.spawnChild(sessionId: sessionId, cwd: "/tmp") }
            let runner = try await spawner.waitForRunner(sessionId: sessionId)
            runner.emitReady()
            _ = try await spawn.value
        }
        pool.terminateAllChildren()
        #expect(pool.activeChildSessionIds.isEmpty)
        try await waitUntil { spawner.allRunners.allSatisfy { $0.terminationCount == 1 } }
    }

    @Test func forgettingChildrenForHostShutdownSendsTheHostNothing() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        for sessionId in ["a", "b"] {
            let spawn = Task { try await pool.spawnChild(sessionId: sessionId, cwd: "/tmp") }
            let runner = try await spawner.waitForRunner(sessionId: sessionId)
            runner.emitReady()
            _ = try await spawn.value
        }
        pool.forgetChildrenForHostShutdown()
        #expect(pool.activeChildSessionIds.isEmpty)
        #expect(pool.endpoint(for: "a") == nil && pool.endpoint(for: "b") == nil)
        // Stopping the Host is what ends the daemons; the pool sent no release of its own.
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(spawner.allRunners.allSatisfy { $0.terminationCount == 0 })
    }

    @Test func aReconnectingHostThatLostAChildMakesItAPostReadyExit() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        var exited: [(String, Int32?)] = []
        pool.onChildExitAfterReady = { sessionId, code in exited.append((sessionId, code)) }
        for sessionId in ["kept", "lost"] {
            let spawn = Task { try await pool.spawnChild(sessionId: sessionId, cwd: "/tmp") }
            let runner = try await spawner.waitForRunner(sessionId: sessionId)
            runner.emitReady()
            _ = try await spawn.value
        }

        spawner.reconnectHost(surviving: ["kept"])
        try await waitUntil { exited.count == 1 }
        #expect(exited.first?.0 == "lost")
        #expect(exited.first?.1 == nil)
        #expect(pool.endpoint(for: "lost") == nil)
        #expect(!pool.activeChildSessionIds.contains("lost"))
        #expect(pool.endpoint(for: "kept") != nil)
    }

    @Test func aReconnectingHostThatReplacedAChildMakesTheOldGenerationExited() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        var exited: [String] = []
        pool.onChildExitAfterReady = { sessionId, _ in exited.append(sessionId) }
        let spawn = Task { try await pool.spawnChild(sessionId: "replaced", cwd: "/tmp") }
        let oldRunner = try await spawner.waitForRunner(sessionId: "replaced")
        oldRunner.emitReady()
        _ = try await spawn.value
        // The new Host runs a newer daemon for the same session; the pool's child is the old one.
        spawner.reconnectHost(replaced: ["replaced"])
        try await waitUntil { exited == ["replaced"] }
        #expect(pool.endpoint(for: "replaced") == nil)
    }

    @Test func aReconnectWhoseListingFailsChangesNothing() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        var exited: [String] = []
        pool.onChildExitAfterReady = { sessionId, _ in exited.append(sessionId) }
        let spawn = Task { try await pool.spawnChild(sessionId: "steady", cwd: "/tmp") }
        let runner = try await spawner.waitForRunner(sessionId: "steady")
        runner.emitReady()
        _ = try await spawn.value

        spawner.listingFails = true
        spawner.reconnectHost(surviving: [])
        try await waitUntil { spawner.listCallCount == 1 }
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(exited.isEmpty)
        #expect(pool.endpoint(for: "steady") != nil)
    }

    @Test func aReleasedChildTheNewHostDoesNotKnowIsGoneAfterAReconnect() async throws {
        let spawner = StubChildDaemonSpawner()
        let pool = makePool(root: tempRoot(), spawner: spawner)
        let spawn = Task { try await pool.spawnChild(sessionId: "released", cwd: "/tmp") }
        let runner = try await spawner.waitForRunner(sessionId: "released")
        runner.emitReady()
        _ = try await spawn.value
        pool.terminateChild(sessionId: "released")
        try await waitUntil { runner.terminationCount == 1 }
        #expect(pool.hasLiveChildProcess(sessionId: "released"))

        spawner.reconnectHost(surviving: [])
        #expect(await pool.awaitChildProcessExit(sessionId: "released", timeout: 2))
    }

    private func releaseContext() -> PickyChildReleaseContext {
        .init(requestId: "client-request", daemonInstanceId: "daemon", runtimeInstanceId: "runtime",
              archiveIntentId: "intent", workRevision: 2, controlGeneration: 3)
    }

    private func releaseResult(
        approval: PickyReleaseApproval, context: PickyChildReleaseContext
    ) -> PickyAsyncTaskCommandResult {
        .init(type: "asyncTaskCommandResult", requestId: context.requestId, sessionId: approval.sessionId,
              daemonInstanceId: context.daemonInstanceId, runtimeInstanceId: context.runtimeInstanceId,
              workRevision: context.workRevision, controlGeneration: context.controlGeneration,
              operationId: "server-operation", outcome: .settled, releaseApproval: approval)
    }

    private func releaseApproval(
        capture: PickyChildReleaseCapture, context: PickyChildReleaseContext
    ) -> PickyReleaseApproval {
        .init(operationId: "server-operation", releaseToken: "owner-token", sessionId: capture.sessionId,
              daemonInstanceId: context.daemonInstanceId, runtimeInstanceId: context.runtimeInstanceId,
              childGeneration: capture.childGeneration, archiveIntentId: context.archiveIntentId,
              workRevision: context.workRevision, controlGeneration: context.controlGeneration)
    }
}
