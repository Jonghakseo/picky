//
//  PickyGroqAudioBudget.swift
//  Picky
//
//  Counts the audio seconds Picky sends to Groq so meetings never take the share dictation needs (plan 3.2, 8.7).
//  Groq's limits belong to the whole organization (7,200 s an hour, 28,800 s a day on the free plan) and the
//  response headers do not say how much is left, so Picky keeps its own tally, dictation included, in a small file.
//  A meeting may use 4,800 s of any rolling hour and 21,600 s of any rolling day; the rest stays for dictation.
//

import Foundation

nonisolated final class PickyGroqAudioBudget: @unchecked Sendable {
    enum Kind: String, Codable, Sendable {
        case dictation
        case meeting
    }

    struct Entry: Codable, Equatable, Sendable {
        var time: Date
        var seconds: Double
        var kind: Kind
    }

    struct Limits: Equatable, Sendable {
        var meetingPerHour: Double = 4_800
        var meetingPerDay: Double = 21_600
        var totalPerHour: Double = 7_200
        var totalPerDay: Double = 28_800
    }

    enum Allowance: Equatable, Sendable {
        /// A meeting may send this many seconds now.
        case available(seconds: TimeInterval)
        /// Nothing worth sending fits until this time.
        case exhausted(resumeAt: Date)
    }

    /// Groq bills at least 10 s for a request, however short.
    static let minimumBilledSeconds = 10.0
    private static let hour: TimeInterval = 3_600
    private static let day: TimeInterval = 86_400

    /// Shared with dictation: both record into the same file.
    @MainActor static let shared = PickyGroqAudioBudget(fileURL: defaultFileURL())

    @MainActor static func defaultFileURL() -> URL {
        PickyAppSupport.defaultRoot()
            .appendingPathComponent("Groq", isDirectory: true)
            .appendingPathComponent("audio-usage.json")
    }

    /// What a request of `seconds` of audio costs.
    static func billedSeconds(forAudioSeconds seconds: TimeInterval) -> TimeInterval {
        max(minimumBilledSeconds, seconds)
    }

    let limits: Limits
    private let fileURL: URL
    private let lock = NSLock()
    private var entries: [Entry]

    init(fileURL: URL, limits: Limits = Limits(), now: Date = Date()) {
        self.fileURL = fileURL
        self.limits = limits
        entries = Self.load(fileURL).filter { $0.time > now.addingTimeInterval(-Self.day) }
    }

    /// Records audio that Groq accepted. `seconds` is the billed amount (`billedSeconds(forAudioSeconds:)`).
    func record(seconds: TimeInterval, kind: Kind, at time: Date = Date()) {
        guard seconds > 0 else { return }
        lock.lock()
        defer { lock.unlock() }
        entries.append(Entry(time: time, seconds: seconds, kind: kind))
        entries.removeAll { $0.time <= time.addingTimeInterval(-Self.day) }
        save()
    }

    /// How much a meeting may send now, or when some of it frees up.
    func meetingAllowance(now: Date = Date()) -> Allowance {
        lock.lock()
        defer { lock.unlock() }
        let seconds = allowance(at: now)
        if seconds >= Self.minimumBilledSeconds { return .available(seconds: seconds) }
        let resume = resumeTime(forSeconds: Self.minimumBilledSeconds, now: now)
        return .exhausted(resumeAt: resume ?? now.addingTimeInterval(Self.hour))
    }

    /// The first moment a meeting may send `seconds` in one request, or nil when no amount of waiting makes it
    /// fit (it is larger than the meeting's share).
    func meetingResumeTime(forSeconds seconds: TimeInterval, now: Date = Date()) -> Date? {
        lock.lock()
        defer { lock.unlock() }
        return resumeTime(forSeconds: seconds, now: now)
    }

    // MARK: Private (lock held)

    private func allowance(at time: Date) -> Double {
        var meetingHour = 0.0, meetingDay = 0.0, totalHour = 0.0, totalDay = 0.0
        for entry in entries where entry.time <= time {
            let age = time.timeIntervalSince(entry.time)
            if age < Self.day {
                totalDay += entry.seconds
                if entry.kind == .meeting { meetingDay += entry.seconds }
            }
            if age < Self.hour {
                totalHour += entry.seconds
                if entry.kind == .meeting { meetingHour += entry.seconds }
            }
        }
        let room = [
            limits.meetingPerHour - meetingHour,
            limits.meetingPerDay - meetingDay,
            limits.totalPerHour - totalHour,
            limits.totalPerDay - totalDay,
        ].min() ?? 0
        return max(0, room)
    }

    private func resumeTime(forSeconds seconds: TimeInterval, now: Date) -> Date? {
        guard seconds <= min(limits.meetingPerHour, limits.meetingPerDay) else { return nil }
        if allowance(at: now) >= seconds { return now }
        // The allowance only grows when an entry ages out of the hour or the day.
        let candidates = entries
            .flatMap { [$0.time.addingTimeInterval(Self.hour), $0.time.addingTimeInterval(Self.day)] }
            .filter { $0 > now }
            .sorted()
        return candidates.first { allowance(at: $0) >= seconds }
    }

    private func save() {
        let directory = fileURL.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            encoder.outputFormatting = [.sortedKeys]
            try encoder.encode(Stored(entries: entries)).write(to: fileURL, options: .atomic)
        } catch {
            // A tally that cannot be saved only costs accuracy after a restart; sending must not fail for it.
            PickyLog.notice(.speech, prefix: "Groq budget —", message: "could not save usage: \(error.localizedDescription)")
        }
    }

    private struct Stored: Codable {
        var entries: [Entry]
    }

    private static func load(_ url: URL) -> [Entry] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return (try? decoder.decode(Stored.self, from: data).entries) ?? []
    }
}
