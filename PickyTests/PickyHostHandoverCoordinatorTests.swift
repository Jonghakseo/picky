//
//  PickyHostHandoverCoordinatorTests.swift
//  PickyTests
//
//  After an update, a Host of the previous build finishes its work before this build's Host takes over. Checked with a fake
//  Host that answers `/host` the way the real one does: retire once idle, the count of work left, "Switch now", and attaching
//  once the old Host is gone, with what the HUD notice and the Hub card show at each step.
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class FakeOldHost: PickyHostHandoverControlling {
    var retires: [PickyHostRetireWhen] = []
    var remaining = 2
    var alive = true
    var retiring = false
    /// The old Host exited and launchd started the next one, not retiring, on the same port.
    var nextRun = false
    /// A Host built before the version handover.
    var idleNotSupported = false
    var nowFails = false

    func hostStatus() async throws -> PickyHostStatusEvent {
        guard alive else { throw PickyHostClientError.notConnected("gone") }
        return status()
    }

    func retireHost(when: PickyHostRetireWhen, runId: String?) async throws {
        // The real Host refuses another run's id.
        if runId != status().runId { throw PickyHostClientError.host(code: .unknown("hostRunMismatch"), message: "another run") }
        if when == .idle, idleNotSupported { throw PickyHostClientError.host(code: .unknown("notSupported"), message: "too old") }
        if when == .now, nowFails { throw PickyHostClientError.timedOut(command: "retireHost", seconds: 1) }
        retires.append(when)
        retiring = true
        if when == .now { alive = false }
    }

    func stop() {}

    func status() -> PickyHostStatusEvent {
        PickyHostStatusEvent(
            commandId: "c", buildId: "0.20.0+old", lifetime: .background, pid: nextRun ? 43 : 42, runId: nextRun ? "r2" : "r",
            retiring: nextRun ? false : retiring,
            work: PickyHostWork(runningPickles: remaining, mainTurnRunning: false, runningTasks: 0)
        )
    }
}

@MainActor
struct PickyHostHandoverCoordinatorTests {
    /// Lets the coordinator's loop advance one poll at a time.
    final class Clock {
        var ticks: [CheckedContinuation<Void, Never>] = []
        func sleep() async { await withCheckedContinuation { ticks.append($0) } }
        func tick() { if !ticks.isEmpty { ticks.removeFirst().resume() } }
    }

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    @Test func aHostOfTheSameBuildIsLeftAlone() {
        let host = FakeOldHost()
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { true }, attach: {})
        #expect(!coordinator.begin(found: host.status(), appBuildId: "0.20.0+old"))
        #expect(coordinator.phase == nil)
    }

    @Test func waitsWithTheCountOfWorkLeftThenAttachesOnceTheOldHostIsGone() async {
        let host = FakeOldHost()
        let clock = Clock()
        let health = PickyDaemonHealthStore(presentation: nil)
        var attached = 0
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { host.alive }, attach: { attached += 1 }, sleep: { _ in await clock.sleep() })
        coordinator.onPhaseChange = { health.setHandover($0) }

        #expect(coordinator.begin(found: host.status(), appBuildId: "0.21.0+new"))
        await settle()
        #expect(host.retires == [.idle])
        #expect(coordinator.phase == .waiting(remaining: 2, switchingNow: false))
        #expect(health.presentation?.kind == .switchingVersion)
        #expect(health.presentation?.allActions == [.switchNow])

        host.remaining = 1
        clock.tick()
        await settle()
        #expect(coordinator.phase == .waiting(remaining: 1, switchingNow: false))

        // The old Host finished its work and exited 75.
        host.alive = false
        clock.tick()
        await settle()
        #expect(attached == 1)
        #expect(coordinator.phase == nil)
        #expect(health.presentation == nil)
    }

    @Test func switchNowStopsTheOldHostAtOnceAndNoLongerOffersItself() async {
        let host = FakeOldHost()
        let clock = Clock()
        var attached = 0
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { host.alive }, attach: { attached += 1 }, sleep: { _ in await clock.sleep() })
        coordinator.begin(found: host.status(), appBuildId: "0.21.0+new")
        await settle()

        coordinator.switchNow()
        #expect(coordinator.phase == .waiting(remaining: 2, switchingNow: true))
        #expect(PickyDaemonHealthPresentation.handover(coordinator.phase!).allActions.isEmpty)
        await settle()
        #expect(host.retires == [.idle, .now])

        clock.tick()
        await settle()
        #expect(attached == 1)
        #expect(coordinator.phase == nil)
    }
}

@MainActor
struct PickyHostHandoverNextHostTests {
    /// launchd starts the next Host on the same port as soon as the old one exits; the coordinator must take that as "gone",
    /// never ask it to retire, and attach.
    @Test func aHostOfAnotherRunOnThePortIsNeverAskedToRetire() async {
        let host = FakeOldHost()
        var attached = 0
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { true }, attach: { attached += 1 }, sleep: { _ in await Task.yield() })
        coordinator.begin(found: host.status(), appBuildId: "0.21.0+new")
        for _ in 0..<20 { await Task.yield() }
        #expect(host.retires == [.idle])

        host.nextRun = true
        for _ in 0..<40 { await Task.yield() }
        #expect(host.retires == [.idle])
        #expect(attached == 1)
        #expect(coordinator.phase == nil)
    }

    /// "Switch now" pressed just as the old Host exits and the next one takes the port: the request names the old run, so the
    /// successor refuses it and is not stopped.
    @Test func switchNowNeverStopsTheHostThatTookThePort() async {
        let host = FakeOldHost()
        let clock = PickyHostHandoverCoordinatorTests.Clock()
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { true }, attach: {}, sleep: { _ in await clock.sleep() })
        coordinator.begin(found: host.status(), appBuildId: "0.21.0+new")
        for _ in 0..<20 { await Task.yield() }

        host.nextRun = true
        coordinator.switchNow()
        for _ in 0..<20 { await Task.yield() }
        #expect(host.retires == [.idle])
    }
}

@MainActor
struct PickyHostHandoverOlderHostTests {
    /// A Host built before the version handover answers `idle` with `notSupported`: it is retired now, as the app did before,
    /// instead of being asked again forever.
    @Test func aHostTooOldToFinishFirstIsRetiredNow() async {
        let host = FakeOldHost()
        host.idleNotSupported = true
        var attached = 0
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { host.alive }, attach: { attached += 1 }, sleep: { _ in await Task.yield() })
        coordinator.begin(found: host.status(), appBuildId: "0.21.0+new")
        for _ in 0..<40 { await Task.yield() }
        #expect(host.retires == [.now])
        #expect(attached == 1)
    }

    /// When even `now` does not get through, "Switch now" comes back so the user is never left without a way out.
    @Test func aFailedRetireNowBringsSwitchNowBack() async {
        let host = FakeOldHost()
        host.idleNotSupported = true
        host.nowFails = true
        let coordinator = PickyHostHandoverCoordinator(host: host, isHostAlive: { host.alive }, attach: {}, sleep: { _ in await Task.yield() })
        coordinator.begin(found: host.status(), appBuildId: "0.21.0+new")
        for _ in 0..<40 { await Task.yield() }
        guard case .waiting(_, false) = coordinator.phase else {
            Issue.record("expected the wait with Switch now, got \(String(describing: coordinator.phase))")
            return
        }
        #expect(PickyDaemonHealthPresentation.handover(coordinator.phase!).allActions == [.switchNow])
        coordinator.cancel()
    }
}

struct PickyHostHandoverNoticeTests {
    /// A closed wait notice stays closed while only its count of work left changes; the next step (attaching) is a new notice.
    @Test func aClosedWaitStaysClosedWhileOnlyTheCountChanges() {
        let three = PickyDaemonHealthPresentation.handover(.waiting(remaining: 3, switchingNow: false))
        let two = PickyDaemonHealthPresentation.handover(.waiting(remaining: 2, switchingNow: false))
        let unknown = PickyDaemonHealthPresentation.handover(.waiting(remaining: nil, switchingNow: false))
        let attaching = PickyDaemonHealthPresentation.handover(.attaching)
        #expect(two.isSameNotice(as: three))
        #expect(three.isSameNotice(as: unknown))
        #expect(!attaching.isSameNotice(as: three))
    }
}
