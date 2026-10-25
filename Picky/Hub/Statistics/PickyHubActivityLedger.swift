//
//  PickyHubActivityLedger.swift
//  Picky
//
//  Local counts of what people do with Picky itself (talking to it, voice,
//  Quick Input, screen guides, spoken replies, Tasks, alarms, review comments,
//  phone requests). The daemon's statistics snapshot only knows Pickles, so
//  the Picky badges read these counts instead. Counts are kept per local day,
//  which is enough to date a medal and to measure a daily streak, and never
//  leave this Mac.
//

import Combine
import Foundation

enum PickyHubActivityKind: String, CaseIterable, Codable {
    /// A message the user sent to the main agent: voice, text, Quick Input, or phone.
    case mainMessage
    /// A voice request, to the main agent or as a Pickle follow-up.
    case voiceRequest
    /// A message sent from Quick Input, to any recipient.
    case quickInput
    /// A reply that pointed at or marked up the screen. Once per reply.
    case screenGuide
    /// A reply Picky read aloud. Once per reply.
    case spokenReply
    /// A Task that finished. Once per Task.
    case taskCompleted
    /// An alarm that rang. Once per alarm.
    case alarmRang
    /// A line comment delivered from the review window.
    case reviewComment
    /// A message sent to the main agent from a paired phone.
    case remoteRequest
    /// A main-agent message that carried a screenshot.
    case screenContextRequest
}

/// Per-day counts, keyed by `PickyHubStatisticsAggregator.dayString` (local day).
struct PickyHubActivitySnapshot: Equatable {
    var days: [PickyHubActivityKind: [String: Int]] = [:]

    static let empty = PickyHubActivitySnapshot()

    func total(_ kind: PickyHubActivityKind) -> Int {
        days[kind]?.values.reduce(0, +) ?? 0
    }

    /// The local day on which the running total first reached `target`.
    func dayReaching(_ target: Int, for kind: PickyHubActivityKind, calendar: Calendar) -> Date? {
        guard target > 0, let byDay = days[kind] else { return nil }
        var total = 0
        for day in byDay.keys.sorted() {
            total += byDay[day] ?? 0
            if total >= target { return PickyHubStatisticsAggregator.date(fromDay: day, calendar: calendar) }
        }
        return nil
    }

    func activeDays(_ kind: PickyHubActivityKind, calendar: Calendar) -> Set<Date> {
        Set((days[kind] ?? [:]).compactMap { day, count in
            count > 0 ? PickyHubStatisticsAggregator.date(fromDay: day, calendar: calendar) : nil
        })
    }
}

@MainActor
final class PickyHubActivityLedger: ObservableObject {
    static let shared = PickyHubActivityLedger()
    static let defaultsKey = "PickyHubActivityLedger"
    /// Ids remembered per kind to count a reply, Task, or alarm only once.
    static let rememberedIDLimit = 500

    @Published private(set) var snapshot: PickyHubActivitySnapshot

    private let defaults: UserDefaults
    private let now: () -> Date
    private let calendar: Calendar
    private var seenIDs: [PickyHubActivityKind: [String]]

    init(
        defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults,
        now: @escaping () -> Date = Date.init,
        calendar: Calendar = .current
    ) {
        self.defaults = defaults
        self.now = now
        self.calendar = calendar
        let stored = Self.load(from: defaults)
        snapshot = PickyHubActivitySnapshot(days: stored.days)
        seenIDs = stored.seen
    }

    /// Adds `count` events today. With an `id`, an id already counted for this
    /// kind adds nothing, so a reconnect or a replayed event cannot inflate it.
    func record(_ kind: PickyHubActivityKind, count: Int = 1, id: String? = nil, at date: Date? = nil) {
        guard count > 0 else { return }
        if let id {
            var seen = seenIDs[kind] ?? []
            guard !seen.contains(id) else { return }
            seen.append(id)
            if seen.count > Self.rememberedIDLimit { seen.removeFirst(seen.count - Self.rememberedIDLimit) }
            seenIDs[kind] = seen
        }
        let day = PickyHubStatisticsAggregator.dayString(date ?? now(), calendar: calendar)
        snapshot.days[kind, default: [:]][day, default: 0] += count
        save()
    }

    /// A message to the main agent. A guide's automatic next-step request
    /// carries a display line of its own and is not the user's message.
    func recordMainSubmission(_ context: PickyContextPacket) {
        guard context.displayTranscript == nil else { return }
        record(.mainMessage)
        if context.source.hasPrefix("voice") { record(.voiceRequest) }
        if !context.screenshots.isEmpty { record(.screenContextRequest) }
    }

    /// A voice follow-up or steer sent to a Pickle.
    func recordPickleInput(_ command: PickyCommandEnvelope) {
        guard command.type == .followUp || command.type == .steer,
              command.context?.source.hasPrefix("voice") == true else { return }
        record(.voiceRequest)
    }

    /// A pointer or screen marks from Picky, once per reply.
    func recordAgentEvent(_ event: PickyEvent) {
        switch event {
        case .pointerOverlayRequested(let request):
            record(.screenGuide, id: request.contextId ?? request.id)
        case .annotationOverlayRequested(let request) where request.mode != .clear && !request.annotations.isEmpty:
            record(.screenGuide, id: request.contextId ?? request.id)
        default:
            break
        }
    }

    private struct Stored: Codable {
        var version = 1
        var days: [String: [String: Int]] = [:]
        var seen: [String: [String]] = [:]
    }

    private func save() {
        let stored = Stored(
            days: Dictionary(uniqueKeysWithValues: snapshot.days.map { ($0.key.rawValue, $0.value) }),
            seen: Dictionary(uniqueKeysWithValues: seenIDs.map { ($0.key.rawValue, $0.value) })
        )
        guard let data = try? JSONEncoder().encode(stored) else { return }
        defaults.set(data, forKey: Self.defaultsKey)
    }

    private static func load(from defaults: UserDefaults) -> (days: [PickyHubActivityKind: [String: Int]], seen: [PickyHubActivityKind: [String]]) {
        guard let data = defaults.data(forKey: defaultsKey),
              let stored = try? JSONDecoder().decode(Stored.self, from: data) else { return ([:], [:]) }
        let days = Dictionary(uniqueKeysWithValues: stored.days.compactMap { key, value in
            PickyHubActivityKind(rawValue: key).map { ($0, value) }
        })
        let seen = Dictionary(uniqueKeysWithValues: stored.seen.compactMap { key, value in
            PickyHubActivityKind(rawValue: key).map { ($0, value) }
        })
        return (days, seen)
    }
}
