//
//  PickyAlarmStore.swift
//  Picky
//
//  Owner of the alarm list as reported by picky-agentd, the two user controls
//  that act on it (dismiss, snooze), and the moment an alarm starts ringing.
//  CompanionManager applies `alarmsUpdated` here, injects `send`, and plays the
//  sound and speech from `onRing`; the HUD shows `activeAlarms`.
//
//  The daemon is the only writer of alarm state: a control never mutates the
//  list optimistically, it waits for the next broadcast. A ringing alarm is
//  announced once, then chimes again every `reminderInterval` up to
//  `reminderCount` times while nobody dismisses it.
//

import Combine
import Foundation

@MainActor
final class PickyAlarmStore: ObservableObject {
    typealias CommandSender = @MainActor (PickyCommandEnvelope) async throws -> PickyErrorEvent?
    typealias Sleeper = @Sendable (Duration) async throws -> Void

    static let snoozeMinutes = 5

    @Published private(set) var alarms: [PickyAlarm] = []
    /// Alarm ids with a control in flight, so a second click is ignored.
    private var pendingAlarmIDs: Set<String> = []

    /// Set by CompanionManager; nil in tests that only check state.
    var send: CommandSender?
    /// Called when an alarm starts ringing (`isReminder == false`) and for each
    /// later reminder chime while it is still ringing.
    var onRing: ((PickyAlarm, _ isReminder: Bool) -> Void)?

    private let reminderInterval: Duration
    private let reminderCount: Int
    private let sleep: Sleeper
    private var announcedIDs: Set<String> = []
    private var reminderTasks: [String: Task<Void, Never>] = [:]

    init(
        reminderInterval: Duration = .seconds(5 * 60),
        reminderCount: Int = 3,
        sleep: @escaping Sleeper = { try await Task.sleep(for: $0) }
    ) {
        self.reminderInterval = reminderInterval
        self.reminderCount = reminderCount
        self.sleep = sleep
    }

    /// Ringing and missed alarms, the ones shown on screen, oldest first.
    var activeAlarms: [PickyAlarm] {
        alarms.filter { $0.state == .ringing || $0.state == .missed }
    }

    func apply(_ alarms: [PickyAlarm]) {
        self.alarms = alarms
        let ringing = alarms.filter { $0.state == .ringing }
        let ringingIDs = Set(ringing.map(\.id))
        for id in announcedIDs.subtracting(ringingIDs) {
            reminderTasks.removeValue(forKey: id)?.cancel()
            announcedIDs.remove(id)
        }
        for alarm in ringing where !announcedIDs.contains(alarm.id) {
            announcedIDs.insert(alarm.id)
            PickyHubActivityLedger.shared.record(.alarmRang, id: alarm.id)
            onRing?(alarm, false)
            startReminders(for: alarm.id)
        }
    }

    func dismiss(id: String) async {
        await perform(id: id, command: .removeAlarm(id: id))
    }

    func snooze(id: String) async {
        await perform(id: id, command: .snoozeAlarm(id: id, minutes: Self.snoozeMinutes))
    }

    private func startReminders(for id: String) {
        guard reminderCount > 0 else { return }
        let interval = reminderInterval
        let count = reminderCount
        let sleep = sleep
        reminderTasks[id] = Task { [weak self] in
            for _ in 0..<count {
                do { try await sleep(interval) } catch { return }
                guard !Task.isCancelled, let self,
                      let alarm = self.alarms.first(where: { $0.id == id && $0.state == .ringing })
                else { return }
                self.onRing?(alarm, true)
            }
        }
    }

    private func perform(id: String, command: PickyCommandEnvelope) async {
        guard let send, !pendingAlarmIDs.contains(id) else { return }
        pendingAlarmIDs.insert(id)
        defer { pendingAlarmIDs.remove(id) }
        _ = try? await send(command)
    }
}
