//
//  PickyMainThreadWatchdogTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@Suite("PickyMainThreadWatchdog")
struct PickyMainThreadWatchdogTests {
    /// Driver that lets tests drive `clock` and observe `onSpinDetected` calls
    /// without spinning a real run loop or dispatch queue. The watchdog under
    /// test exposes `heartbeat(at:)` and `checkForSpin(at:)` as the seams the
    /// production timer/observer would call.
    private final class TestHarness {
        var currentTime = Date(timeIntervalSinceReferenceDate: 1_000)
        var spinCount = 0
        var softStallAges: [TimeInterval] = []
        var softStallRecoveryAges: [TimeInterval] = []
        let watchdog: PickyMainThreadWatchdog

        init(
            threshold: TimeInterval = 10,
            softStallThreshold: TimeInterval = 2,
            grace: TimeInterval = 30,
            sleepCooldown: TimeInterval = 5
        ) {
            var capturedSelf: TestHarness?
            let now: () -> Date = { capturedSelf?.currentTime ?? Date() }
            self.watchdog = PickyMainThreadWatchdog(
                clock: now,
                threshold: threshold,
                softStallThreshold: softStallThreshold,
                grace: grace,
                sleepCooldown: sleepCooldown,
                onSpinDetected: { /* set after init */ }
            )
            capturedSelf = self
            // Inject counters now that `self` is fully initialized.
            self.watchdog.onSpinDetected = { [weak self] in self?.spinCount += 1 }
            self.watchdog.onSoftStallDetected = { [weak self] age, _ in self?.softStallAges.append(age) }
            self.watchdog.onSoftStallRecovered = { [weak self] age in self?.softStallRecoveryAges.append(age) }
            self.watchdog.startedAt = currentTime
        }

        func advance(by seconds: TimeInterval) {
            currentTime = currentTime.addingTimeInterval(seconds)
        }

        func heartbeat() { watchdog.heartbeat(at: currentTime) }
        func check() { watchdog.checkForSpin(at: currentTime) }
        func suspend(_ reason: PickyMainThreadWatchdog.SuspensionReason) {
            watchdog.suspendMonitoring(for: reason, at: currentTime)
        }
        func resume(_ reason: PickyMainThreadWatchdog.SuspensionReason) {
            watchdog.resumeMonitoring(for: reason, at: currentTime)
        }
    }

    @Test("heartbeat이 임계값 안에서 갱신되면 spin 콜백 호출 안 함")
    func heartbeatWithinThresholdDoesNotTrigger() {
        let h = TestHarness()
        h.advance(by: 60) // past grace
        h.heartbeat()
        h.advance(by: 2)
        h.heartbeat()
        h.advance(by: 2)
        h.check()
        #expect(h.spinCount == 0)
    }

    @Test("grace period 안에서는 stale 상태여도 콜백 호출 안 함")
    func graceSuppressesEarlySpin() {
        let h = TestHarness(grace: 30)
        // No heartbeat at all; immediately at t=0 we're stale by definition.
        h.advance(by: 10) // still within grace
        h.check()
        #expect(h.spinCount == 0)
        #expect(h.softStallAges.isEmpty)
    }

    @Test("soft stall은 hard spin 전 낮은 임계값에서 로그 콜백만 호출")
    func softStallTriggersBeforeHardSpin() {
        let h = TestHarness(threshold: 10, softStallThreshold: 2)
        h.advance(by: 60)
        h.heartbeat()
        h.advance(by: 3)
        h.check()
        #expect(h.softStallAges.count == 1)
        #expect(h.softStallAges.first == 3)
        #expect(h.spinCount == 0)
    }

    @Test("soft stall 콜백은 같은 stale 윈도우에서 한 번만 호출")
    func softStallFiresOncePerStaleWindow() {
        let h = TestHarness(threshold: 10, softStallThreshold: 2)
        h.advance(by: 60)
        h.heartbeat()
        h.advance(by: 3)
        h.check()
        h.check()
        h.check()
        #expect(h.softStallAges.count == 1)
    }

    @Test("soft stall 후 heartbeat 회복 시 recovery 콜백 1회 호출")
    func softStallRecoveryFiresOnceOnHeartbeat() {
        let h = TestHarness(threshold: 10, softStallThreshold: 2)
        h.advance(by: 60)
        h.heartbeat()
        h.advance(by: 3)
        h.check()
        h.advance(by: 1)
        h.heartbeat()
        h.heartbeat()
        #expect(h.softStallAges.count == 1)
        #expect(h.softStallRecoveryAges.count == 1)
        #expect(h.softStallRecoveryAges.first == 4)
    }

    @Test("spin 콜백은 같은 stale 윈도우에서 한 번만 호출")
    func spinFiresOncePerStaleWindow() {
        let h = TestHarness()
        h.advance(by: 60)
        h.heartbeat()
        h.advance(by: 11)
        h.check()
        h.check()
        h.check()
        #expect(h.spinCount == 1)
    }

    @Test("heartbeat 회복 후 다음 stale에 다시 트리거")
    func recoverThenSpinAgainFires() {
        let h = TestHarness()
        h.advance(by: 60)
        h.heartbeat()
        h.advance(by: 11)
        h.check() // first spin
        // Recover
        h.advance(by: 1)
        h.heartbeat()
        h.advance(by: 11)
        h.check() // second spin
        #expect(h.spinCount == 2)
    }

    @Test("메인 큐 heartbeat가 1초 주기로 갱신되면 idle 상태에서도 spin 콜백 호출 안 함")
    func mainQueueHeartbeatPreventsIdleFalsePositive() {
        // Simulates the production behavior where the main-queue heartbeat
        // timer fires at 1Hz even when the CFRunLoopObserver gets no
        // beforeWaiting/afterWaiting callbacks (UIElement app idle in
        // mach_msg). The utility poller should never see a stale heartbeat.
        let h = TestHarness()
        h.advance(by: 60) // past grace
        for _ in 0..<10 {
            h.heartbeat() // proxy for main-queue 1Hz heartbeat tick
            h.advance(by: 1)
            h.check()    // proxy for utility 1Hz poll
        }
        #expect(h.spinCount == 0)
    }

    @Test("메인 큐 heartbeat가 멈추면 utility 폴러가 spin 감지")
    func mainQueueHeartbeatStallStillTriggers() {
        // If main is truly pegged the main-queue timer also stops firing.
        // Utility poller must still see the heartbeat go stale and trip.
        let h = TestHarness()
        h.advance(by: 60)
        h.heartbeat()
        // No further heartbeats — emulate main pegged.
        h.advance(by: 11)
        h.check()
        #expect(h.spinCount == 1)
    }

    @Test("sleep wake 통지 후 cooldown 동안은 spin 콜백 호출 안 함")
    func sleepCooldownSuppressesSpin() {
        let h = TestHarness(sleepCooldown: 5)
        h.advance(by: 60)
        h.heartbeat()
        // System wakes; heartbeat hasn't caught up yet, but cooldown is active.
        h.watchdog.noteWoke(at: h.currentTime)
        h.advance(by: 11) // beyond threshold but still protected by wake cooldown reference
        h.check()
        #expect(h.spinCount == 0)
        // After cooldown plus another threshold without heartbeat, spin should fire.
        h.advance(by: 11)
        h.check()
        #expect(h.spinCount == 1)
    }

    @Test("screen lock 중에는 stale heartbeat여도 spin 콜백 호출 안 함")
    func screenLockSuspensionSuppressesSpinUntilUnlockCooldownExpires() {
        let h = TestHarness(sleepCooldown: 5)
        h.advance(by: 60)
        h.heartbeat()
        h.suspend(.screenLock)

        h.advance(by: 60)
        h.check()
        #expect(h.spinCount == 0)
        #expect(h.softStallAges.isEmpty)

        h.resume(.screenLock)
        h.advance(by: 11) // resume time + cooldown is still within threshold
        h.check()
        #expect(h.spinCount == 0)

        h.advance(by: 5)
        h.check()
        #expect(h.spinCount == 1)
    }

    @Test("display sleep과 screen lock이 겹치면 모든 suspension이 해제될 때까지 spin 감지 안 함")
    func overlappingSuspensionsRequireAllReasonsToResume() {
        let h = TestHarness(sleepCooldown: 5)
        h.advance(by: 60)
        h.heartbeat()
        h.suspend(.displaySleep)
        h.suspend(.screenLock)

        h.advance(by: 60)
        h.resume(.displaySleep)
        h.check()
        #expect(h.spinCount == 0)

        h.advance(by: 60)
        h.check()
        #expect(h.spinCount == 0)

        h.resume(.screenLock)
        h.advance(by: 11)
        h.check()
        #expect(h.spinCount == 0)

        h.advance(by: 5)
        h.check()
        #expect(h.spinCount == 1)
    }

    @Test("heartbeatAge는 현재 heartbeat 노후도를 그대로 보고")
    func heartbeatAgeReportsStaleness() {
        let h = TestHarness()
        h.advance(by: 60)
        h.heartbeat()

        #expect(h.watchdog.heartbeatAge(at: h.currentTime) == 0)

        h.advance(by: 7)
        #expect(h.watchdog.heartbeatAge(at: h.currentTime) == 7)

        h.heartbeat()
        #expect(h.watchdog.heartbeatAge(at: h.currentTime) == 0)
    }

    @Test("busy stretch는 깨어난 뒤 잠들기 전까지만 존재")
    func busyStretchCoversOneRunLoopPassOnly() throws {
        let h = TestHarness()
        // Idle main: a heartbeat a second old must not read as busy.
        h.advance(by: 1)
        #expect(h.watchdog.mainThreadBusyStretch(at: h.currentTime) == nil)

        let wokeAt = h.currentTime
        h.watchdog.noteRunLoopActivity(.afterWaiting, at: wokeAt)
        h.advance(by: 3)
        let busy = try #require(h.watchdog.mainThreadBusyStretch(at: h.currentTime))
        #expect(busy.since == wokeAt)
        #expect(busy.age == 3)

        h.watchdog.noteRunLoopActivity(.beforeWaiting, at: h.currentTime)
        #expect(h.watchdog.mainThreadBusyStretch(at: h.currentTime) == nil)
    }

    @Test("display sleep 중에는 busy stretch를 보고하지 않음")
    func busyStretchIsHiddenWhileMonitoringIsSuspended() {
        let h = TestHarness()
        h.watchdog.noteRunLoopActivity(.afterWaiting, at: h.currentTime)
        h.suspend(.displaySleep)
        h.advance(by: 5)
        #expect(h.watchdog.mainThreadBusyStretch(at: h.currentTime) == nil)
    }
}
