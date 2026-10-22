//
//  PickyAlarmTests.swift
//  PickyTests
//
//  Contracts for alarms on the app side: the wire list the daemon broadcasts
//  and the two controls the app sends back, when a ringing alarm makes sound
//  (once when it starts, then a few reminders until someone acts on it), and
//  where its card goes relative to the dock.
//

import CoreGraphics
import Foundation
import Testing
@testable import Picky

struct PickyAlarmProtocolTests {
    @Test func decodesTheAlarmListFromTheDaemonFixture() throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: alarmFixture("alarms-updated.event.json"))
        guard case .alarmsUpdated(let alarms) = envelope.event else {
            Issue.record("Expected alarmsUpdated, decoded \(envelope.event)")
            return
        }
        #expect(alarms.map(\.id) == ["alarm-1a2b3c4d", "alarm-5e6f7a8b"])
        #expect(alarms.map(\.state) == [.ringing, .scheduled])
        #expect(alarms[0].label == "퇴근")
        #expect(alarms[0].firedAt != nil)
        #expect(alarms[1].label == nil)
    }

    @Test func keepsTheListWhenTheDaemonReportsAnUnknownState() throws {
        let json = Data("""
        {"id":"e","protocolVersion":"2026-08-25","timestamp":"2026-10-23T09:20:05.000Z","type":"alarmsUpdated",
         "alarms":[{"id":"a","message":"m","fireAt":"2026-10-23T09:20:00.000Z","state":"sleeping","createdAt":"2026-10-23T05:00:00.000Z"}]}
        """.utf8)
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .alarmsUpdated(let alarms) = envelope.event else {
            Issue.record("Expected alarmsUpdated")
            return
        }
        #expect(alarms.map(\.state) == [.unknown])
    }

    @Test func controlsMatchTheFixturePayloads() throws {
        for (built, fixture) in [
            (PickyCommandEnvelope.removeAlarm(id: "alarm-1a2b3c4d"), "remove-alarm.request.json"),
            (PickyCommandEnvelope.snoozeAlarm(id: "alarm-1a2b3c4d", minutes: 5), "snooze-alarm.request.json"),
        ] {
            let object = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(built)) as? [String: Any])
            let expected = try #require(try JSONSerialization.jsonObject(with: alarmFixture(fixture)) as? [String: Any])
            for key in expected.keys where key != "id" {
                #expect("\(object[key] ?? "missing")" == "\(expected[key]!)", "\(fixture) \(key)")
            }
        }
    }
}

@MainActor
struct PickyAlarmStoreTests {
    @Test func announcesARingingAlarmOnceAndRemindsUntilItIsDismissed() async {
        let ticks = ReminderTicks()
        let store = PickyAlarmStore(reminderInterval: .seconds(300), reminderCount: 3, sleep: ticks.sleep)
        var rings: [String] = []
        store.onRing = { alarm, isReminder in rings.append("\(alarm.id):\(isReminder ? "reminder" : "start")") }

        store.apply([alarm("a", .scheduled)])
        #expect(rings.isEmpty)

        store.apply([alarm("a", .ringing)])
        // A later snapshot of the same ringing alarm, such as after a reconnect, does not ring again.
        store.apply([alarm("a", .ringing), alarm("b", .scheduled)])
        #expect(rings == ["a:start"])
        #expect(store.activeAlarms.map(\.id) == ["a"])

        await waitUntil { ticks.waiting == 1 }
        ticks.advance()
        await waitUntil { rings.count == 2 }
        #expect(rings == ["a:start", "a:reminder"])

        store.apply([alarm("b", .scheduled)])
        ticks.advance()
        await drain()
        #expect(rings == ["a:start", "a:reminder"])
        #expect(store.activeAlarms.isEmpty)
    }

    @Test func stopsRemindingAfterTheLimit() async {
        let ticks = ReminderTicks()
        let store = PickyAlarmStore(reminderInterval: .seconds(300), reminderCount: 2, sleep: ticks.sleep)
        var reminders = 0
        store.onRing = { _, isReminder in if isReminder { reminders += 1 } }

        store.apply([alarm("a", .ringing)])
        for expected in 1...2 {
            await waitUntil { ticks.waiting == 1 }
            ticks.advance()
            await waitUntil { reminders == expected }
        }
        await drain()
        #expect(ticks.waiting == 0)
        #expect(reminders == 2)
    }

    @Test func ringsAgainWhenASnoozedAlarmComesBack() {
        let store = PickyAlarmStore(reminderCount: 0)
        var starts = 0
        store.onRing = { _, isReminder in if !isReminder { starts += 1 } }

        store.apply([alarm("a", .ringing)])
        store.apply([alarm("a", .scheduled)])
        store.apply([alarm("a", .ringing)])

        #expect(starts == 2)
    }

    @Test func missedAlarmsShowWithoutSound() {
        let store = PickyAlarmStore(reminderCount: 0)
        var rings = 0
        store.onRing = { _, _ in rings += 1 }

        store.apply([alarm("a", .missed)])

        #expect(rings == 0)
        #expect(store.activeAlarms.map(\.id) == ["a"])
    }
}

struct PickyHUDAlarmPanelLayoutTests {
    private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let panel = CGSize(width: PickyHUDAlarmPanelPolicy.panelWidth, height: 140)
    private let inset = PickyHUDAlarmPanelPolicy.inset
    private let gap = PickyHUDAlarmPanelPolicy.dockGap

    private func card(_ frame: CGRect) -> CGRect { frame.insetBy(dx: inset, dy: inset) }

    @Test func sitsAboveABottomDockFromItsStart() {
        let rail = CGRect(x: 400, y: 4, width: 420, height: 72)
        let frame = card(PickyHUDAlarmPanelLayout.panelFrame(railFrame: rail, dockSide: .bottom, visibleFrame: screen, panelSize: panel))
        #expect(frame.minX == rail.minX)
        #expect(frame.minY == rail.maxY + gap)
    }

    @Test func sitsBelowATopDock() {
        let rail = CGRect(x: 400, y: 820, width: 420, height: 72)
        let frame = card(PickyHUDAlarmPanelLayout.panelFrame(railFrame: rail, dockSide: .top, visibleFrame: screen, panelSize: panel))
        #expect(frame.maxY == rail.minY - gap)
    }

    @Test func linesUpWithASideDockEdgeAndGoesBelowWhenThereIsNoRoomAbove() {
        let low = CGRect(x: 1268, y: 200, width: 168, height: 300)
        let right = card(PickyHUDAlarmPanelLayout.panelFrame(railFrame: low, dockSide: .right, visibleFrame: screen, panelSize: panel))
        #expect(right.maxX == low.maxX)
        #expect(right.minY == low.maxY + gap)

        let tall = CGRect(x: 4, y: 300, width: 168, height: 590)
        let left = card(PickyHUDAlarmPanelLayout.panelFrame(railFrame: tall, dockSide: .left, visibleFrame: screen, panelSize: panel))
        #expect(left.minX == tall.minX)
        #expect(left.maxY == tall.minY - gap)
    }

    @Test func takesTheTopRightCornerBelowTheDaemonNoticeWithoutADock() {
        let frame = card(PickyHUDAlarmPanelLayout.panelFrame(railFrame: nil, dockSide: .right, visibleFrame: screen, panelSize: panel, cornerTopOffset: 100))
        let margin = PickyHUDAlarmPanelPolicy.screenMargin
        #expect(frame.maxX == screen.maxX - margin)
        #expect(frame.maxY == screen.maxY - margin - 100)
    }

    @Test func keepsTheCardOnScreen() {
        let rail = CGRect(x: 1300, y: 4, width: 420, height: 72)
        let frame = card(PickyHUDAlarmPanelLayout.panelFrame(railFrame: rail, dockSide: .bottom, visibleFrame: screen, panelSize: panel))
        #expect(frame.maxX <= screen.maxX)
    }
}

// MARK: - Helpers

private func alarm(_ id: String, _ state: PickyAlarmState) -> PickyAlarm {
    PickyAlarm(id: id, message: "message \(id)", label: nil, fireAt: Date(timeIntervalSince1970: 1_800_000_000),
               state: state, createdAt: Date(timeIntervalSince1970: 1_799_990_000), firedAt: nil)
}

private func alarmFixture(_ name: String) throws -> Data {
    let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
    return try Data(contentsOf: url)
}

@MainActor
private func waitUntil(_ condition: () -> Bool) async {
    for _ in 0..<500 where !condition() { await Task.yield() }
}

@MainActor
private func drain() async {
    for _ in 0..<50 { await Task.yield() }
}

/// Reminder waits that end only when the test says so.
private final class ReminderTicks: @unchecked Sendable {
    private let lock = NSLock()
    private var waiters: [CheckedContinuation<Void, Error>] = []

    var waiting: Int { lock.withLock { waiters.count } }

    var sleep: PickyAlarmStore.Sleeper {
        { [self] _ in try await withCheckedThrowingContinuation { continuation in lock.withLock { waiters.append(continuation) } } }
    }

    func advance() {
        let ready = lock.withLock { () -> [CheckedContinuation<Void, Error>] in
            defer { waiters.removeAll() }
            return waiters
        }
        ready.forEach { $0.resume() }
    }
}
