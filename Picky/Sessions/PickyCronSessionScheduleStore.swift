//
//  PickyCronSessionScheduleStore.swift
//  Picky
//
//  Session-scoped Cron jobs, indexed by the Pi session they deliver into, so
//  the dock and the composer can show that a Pickle has a scheduled run. Reads
//  Cron's own jobs.json index (no prompts, no run logs) and only re-reads it
//  when the file changes.
//

import Combine
import Foundation
import Observation
import SwiftUI

/// One upcoming run of a Cron job that delivers into a Pickle's Pi session.
struct PickyCronSessionSchedule: Equatable, Identifiable {
    let id: String
    let name: String
    let nextRunAt: Date
    /// "한 번만 실행" or the job's repeat rule, as the Hub calendar shows it.
    let scheduleText: String
    /// Cron expression and one-time flag, for clients that word the rule in
    /// their own language (the phone).
    var schedule: String? = nil
    var once: Bool = false
}

/// Pure index from Cron jobs to Pi sessions. A job names its session by id and
/// by file; a Pickle knows its session file, whose name ends in the same id.
enum PickyCronSessionScheduleIndex {
    static func build(jobs: [PickyCronJobPresentation]) -> [String: [PickyCronSessionSchedule]] {
        var index: [String: [PickyCronSessionSchedule]] = [:]
        for job in jobs {
            guard job.enabled, job.status != .completed, let target = job.sessionTarget else { continue }
            let next = job.nextRunAt ?? (job.schedule == nil ? PickyCronJobReader.parseDate(job.runAtText) : nil)
            guard let next else { continue }
            let schedule = PickyCronSessionSchedule(
                id: job.id,
                name: job.name,
                nextRunAt: next,
                scheduleText: PickyCronCalendarPresentation.schedule(job),
                schedule: job.schedule,
                once: job.once == true || job.schedule == nil
            )
            var keys: [String] = []
            if let id = target.sessionId, !id.isEmpty { keys.append(idKey(id)) }
            if let file = target.sessionFile, !file.isEmpty { keys.append(fileKey(file)) }
            for key in keys { index[key, default: []].append(schedule) }
        }
        return index
    }

    /// Upcoming runs for one Pickle, earliest first. A job found under both its
    /// id and its file is listed once.
    static func schedules(
        in index: [String: [PickyCronSessionSchedule]],
        piSessionFilePath: String?,
        now: Date
    ) -> [PickyCronSessionSchedule] {
        guard let piSessionFilePath, !piSessionFilePath.isEmpty, !index.isEmpty else { return [] }
        var keys = [fileKey(piSessionFilePath)]
        if let id = sessionID(fromPiSessionFilePath: piSessionFilePath) { keys.append(idKey(id)) }
        var seen = Set<String>()
        return keys.flatMap { index[$0] ?? [] }
            .filter { $0.nextRunAt >= now && seen.insert($0.id).inserted }
            .sorted { $0.nextRunAt == $1.nextRunAt ? $0.id < $1.id : $0.nextRunAt < $1.nextRunAt }
    }

    /// Pi names a session file `<timestamp>_<session id>.jsonl`.
    static func sessionID(fromPiSessionFilePath path: String) -> String? {
        let name = URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent
        guard let separator = name.lastIndex(of: "_") else { return nil }
        let id = name[name.index(after: separator)...]
        return id.isEmpty ? nil : String(id)
    }

    private static func idKey(_ id: String) -> String { "id:" + id }
    private static func fileKey(_ path: String) -> String {
        "file:" + URL(fileURLWithPath: path).standardizedFileURL.path
    }
}

@MainActor
@Observable
final class PickyCronSessionScheduleStore {
    private(set) var index: [String: [PickyCronSessionSchedule]] = [:] {
        didSet { indexSubject.send(index) }
    }
    @ObservationIgnored private let indexSubject = CurrentValueSubject<[String: [PickyCronSessionSchedule]], Never>([:])

    /// Index changes for Combine consumers (the remote hub's overlay).
    var indexPublisher: AnyPublisher<[String: [PickyCronSessionSchedule]], Never> {
        indexSubject.eraseToAnyPublisher()
    }
    /// Opens the Hub's schedule calendar. Set by the app; nil in tests and previews.
    @ObservationIgnored var openCalendarInHub: (() -> Void)?
    @ObservationIgnored private let makeReader: @MainActor () -> PickyCronJobReader
    @ObservationIgnored private let fileManager: FileManager
    @ObservationIgnored private var lastFileStamp: FileStamp?
    @ObservationIgnored private var pollTask: Task<Void, Never>?

    private struct FileStamp: Equatable {
        let path: String
        let modified: Date?
        let size: Int?
    }

    init(makeReader: @escaping @MainActor () -> PickyCronJobReader = { PickyCronJobReader() }, fileManager: FileManager = .default) {
        self.makeReader = makeReader
        self.fileManager = fileManager
    }

    func schedules(piSessionFilePath: String?, now: Date = Date()) -> [PickyCronSessionSchedule] {
        PickyCronSessionScheduleIndex.schedules(in: index, piSessionFilePath: piSessionFilePath, now: now)
    }

    /// Checks the index file's size and modification time every `interval`
    /// and re-reads it only when either changed.
    func start(interval: Duration = .seconds(10)) {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.refreshIfChanged()
                do { try await Task.sleep(for: interval) } catch { return }
            }
        }
    }

    func stop() {
        pollTask?.cancel()
        pollTask = nil
    }

    func refreshIfChanged() {
        let reader = makeReader()
        let path = reader.jobsURL.path
        let attributes = try? fileManager.attributesOfItem(atPath: path)
        let stamp = FileStamp(
            path: path,
            modified: attributes?[.modificationDate] as? Date,
            size: (attributes?[.size] as? NSNumber)?.intValue
        )
        guard stamp != lastFileStamp else { return }
        lastFileStamp = stamp
        let next: [String: [PickyCronSessionSchedule]]
        switch reader.read() {
        case .jobs(let jobs): next = PickyCronSessionScheduleIndex.build(jobs: jobs)
        // A file caught mid-write keeps the last good index; the next change re-reads it.
        case .malformed: return
        default: next = [:]
        }
        if next != index { index = next }
    }
}

private struct PickyCronSessionScheduleStoreKey: EnvironmentKey {
    static let defaultValue: PickyCronSessionScheduleStore? = nil
}

extension EnvironmentValues {
    /// Session-scoped Cron runs for the dock and composer. nil in tests and previews.
    var pickyCronScheduleStore: PickyCronSessionScheduleStore? {
        get { self[PickyCronSessionScheduleStoreKey.self] }
        set { self[PickyCronSessionScheduleStoreKey.self] = newValue }
    }
}

/// The next thing scheduled to reach a Pickle: a Cron run or a timed message.
struct PickySessionNextSchedule: Equatable {
    enum Kind: Equatable { case cronRun, message }

    let kind: Kind
    let date: Date

    /// Earliest upcoming of the session's next timed message and Cron runs.
    /// A timed message wins a tie, since it is the one the user wrote.
    static func resolve(nextMessageAt: Date?, cron: [PickyCronSessionSchedule], now: Date) -> Self? {
        var candidates: [Self] = []
        if let nextMessageAt, nextMessageAt >= now { candidates.append(.init(kind: .message, date: nextMessageAt)) }
        if let run = cron.filter({ $0.nextRunAt >= now }).min(by: { $0.nextRunAt < $1.nextRunAt }) {
            candidates.append(.init(kind: .cronRun, date: run.nextRunAt))
        }
        return candidates.min { $0.date == $1.date ? $0.kind == .message : $0.date < $1.date }
    }

    /// Dock detail line: "30분 후 전송", "오후 6:00 실행", "내일 오후 2:40 실행".
    func text(
        now: Date,
        calendar: Calendar = .current,
        locale: Locale = LocaleManager.nonisolatedEffectiveLocale
    ) -> String {
        let when = Self.when(date, now: now, calendar: calendar, locale: locale)
        return L10n.t(kind == .cronRun ? "dock.schedule.run" : "dock.schedule.send", when)
    }

    static func when(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> String {
        let seconds = date.timeIntervalSince(now)
        if seconds < 60 { return L10n.t("dock.schedule.soon") }
        if seconds < 3600 { return L10n.t("dock.schedule.minutes", Int64(seconds / 60)) }
        // The clock time is written in the calendar's time zone, the same one that decides "today" and "tomorrow".
        let time = date.formatted(
            Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        )
        if calendar.isDate(date, inSameDayAs: now) { return time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return L10n.t("dock.schedule.tomorrow", time)
        }
        return PickyScheduledMessagesPresentation.absoluteDetail(for: date, now: now, calendar: calendar, locale: locale)
    }
}
