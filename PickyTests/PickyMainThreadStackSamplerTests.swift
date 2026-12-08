//
//  PickyMainThreadStackSamplerTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@Suite("PickyMainThreadStackSampler")
struct PickyMainThreadStackSamplerTests {
    private final class Harness {
        let start = Date(timeIntervalSinceReferenceDate: 5_000)
        var busySince: Date?
        var finished: [PickyMainThreadStall] = []
        var captured = 0
        lazy var sampler = PickyMainThreadStackSampler(
            busyStretch: { [unowned self] date in
                self.busySince.map { ($0, date.timeIntervalSince($0)) }
            },
            captureStack: { [unowned self] in
                self.captured += 1
                return [0x1000, 0x2000]
            },
            onStallFinished: { [unowned self] in self.finished.append($0) }
        )

        /// Ticks every 0.2 s from `from` to `to` seconds after `start`.
        func tick(from: TimeInterval, to: TimeInterval) {
            var t = from
            while t <= to + 0.0001 {
                sampler.tick(at: start.addingTimeInterval(t))
                t += 0.2
            }
        }
    }

    @Test func stallLongerThanASecondIsReportedWithTheStacksReadDuringIt() {
        let harness = Harness()
        harness.busySince = harness.start
        harness.tick(from: 0.2, to: 3.0)
        harness.busySince = nil
        harness.tick(from: 3.2, to: 3.2)

        #expect(harness.finished.count == 1)
        let stall = harness.finished[0]
        #expect(stall.startedAt == harness.start)
        #expect(stall.observedDuration >= 2.9)
        // One stack per tick past the 0.2 s mark; the first tick sits on that
        // boundary and may land either side of it.
        #expect((14...15).contains(stall.stacks.count))
    }

    @Test func shortBusyStretchIsDiscarded() {
        let harness = Harness()
        harness.busySince = harness.start
        harness.tick(from: 0.2, to: 0.6)
        harness.busySince = nil
        harness.tick(from: 0.8, to: 1.0)

        #expect(harness.finished.isEmpty)
    }

    @Test func idleMainThreadIsNeverSampled() {
        let harness = Harness()
        harness.tick(from: 0.2, to: 5.0)

        #expect(harness.captured == 0)
        #expect(harness.finished.isEmpty)
    }

    @Test func backToBackStallsAreReportedSeparately() {
        let harness = Harness()
        harness.busySince = harness.start
        harness.tick(from: 0.2, to: 1.4)
        // Main slept and woke between two ticks, then stayed stuck again.
        harness.busySince = harness.start.addingTimeInterval(1.5)
        harness.tick(from: 1.6, to: 3.0)
        harness.busySince = nil
        harness.tick(from: 3.2, to: 3.2)

        #expect(harness.finished.map(\.startedAt) == [harness.start, harness.start.addingTimeInterval(1.5)])
    }

    /// Exercises the C stack walk and the symbolicated report on a real thread
    /// blocked in a known place, standing in for a stuck main thread.
    @Test func reportNamesWhereABlockedThreadIsWaiting() throws {
        let blocked = DispatchSemaphore(value: 0)
        let ready = DispatchSemaphore(value: 0)
        let portBox = PortBox()
        let thread = Thread {
            portBox.port = pthread_mach_thread_np(pthread_self())
            ready.signal()
            blocked.wait()
        }
        thread.start()
        ready.wait()
        defer { blocked.signal() }
        // Wait until the thread is parked in the kernel wait instead of assuming 0.1 s is enough.
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while !Self.isWaitingInKernel(portBox.port) {
            guard ContinuousClock.now < deadline else {
                Issue.record("blocked thread never reached a kernel wait")
                return
            }
            Thread.sleep(forTimeInterval: 0.01)
        }

        let stack = try #require(PickyMainThreadStackSampler.stackCapture(for: portBox.port)())
        #expect(stack.count > 2)

        let directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("picky-stall-report-\(UUID().uuidString)", isDirectory: true)
        let url = try PickyStallReportStore(directory: directory).write(
            PickyMainThreadStall(startedAt: Date(), observedDuration: 1.2, stacks: [stack, stack]),
            interval: 0.2
        )
        #expect(url.lastPathComponent.hasPrefix("stall-"))
        let report = try String(contentsOf: url, encoding: .utf8)
        #expect(report.contains("--- 2 of 2 samples ---"))
        #expect(report.contains("semaphore_wait"))
        #expect(report.contains("Binary images"))
    }

    /// True once `thread` sits in a kernel wait (here: `blocked.wait()`).
    private static func isWaitingInKernel(_ thread: thread_t) -> Bool {
        var info = thread_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                thread_info(thread, thread_flavor_t(THREAD_BASIC_INFO), $0, &count)
            }
        }
        return result == KERN_SUCCESS && info.run_state == TH_STATE_WAITING
    }
}

private final class PortBox: @unchecked Sendable {
    var port: thread_t = 0
}
