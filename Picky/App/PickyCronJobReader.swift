//
//  PickyCronJobReader.swift
//  Picky
//
//  Reads Cron's local v1/v2 job index without opening prompt files or run logs.
//

import Foundation

enum PickyCronJobStatus: Equatable {
    case running
    case failed
    case completed
    case active
    case disabled
}

struct PickyCronExecution: Equatable {
    let date: Date
    let exitCode: Int?
    var promptFile: String? = nil
}

struct PickyCronJobPresentation: Equatable, Identifiable {
    let id: String
    let name: String
    let status: PickyCronJobStatus
    let enabled: Bool
    let schedule: String?
    let runAtText: String?
    let nextRunAt: Date?
    let lastRunAt: Date?
    let completedAt: Date?
    let lastExitCode: Int?
    var timezone: String? = nil
    var once: Bool? = nil
    var promptFile: String? = nil
    var executions: [PickyCronExecution] = []
    var historyTruncated = false
    var lastRunLog: String? = nil
    var lastRunPromptFile: String? = nil
    /// Session-scoped jobs deliver into one Pi session. `nil` for user and
    /// project jobs, which run in their own process.
    var sessionTarget: PickyCronSessionTarget? = nil
    /// Why an enabled job keeps failing before it can run. `nil` when nothing blocks it.
    var blocker: PickyCronJobBlocker? = nil
    /// The job checks a command before each run and runs only when it says so, so a scheduled time can pass without a run.
    var hasGuard = false
    var createdAt: Date? = nil
    /// The first `# ` heading of the prompt, read by `readWithTitles` and `readCalendar` when `name` is an identifier (`pr-group-hourly-check`).
    var promptTitle: String? = nil

    /// What the calendar calls the job: the name the user gave it, the prompt's heading when the name is an identifier,
    /// or the identifier with its separators read as spaces.
    var displayName: String { PickyCronJobNaming.displayName(name: name, promptTitle: promptTitle) }

    var scheduleText: String? {
        if let schedule, !schedule.isEmpty { return schedule }
        return runAtText
    }
}

/// An enabled job that cannot run: its working folder is gone, or its guard keeps failing.
/// Guard failures leave no run log, so without this the calendar shows such a job as merely scheduled.
struct PickyCronJobBlocker: Equatable {
    enum Reason: Equatable {
        /// The job's `cwd` no longer exists, typically a git worktree removed after its PR merged.
        case missingFolder
        /// The guard command failed `guardFailureThreshold` times in a row.
        case failingGuard
    }

    /// Matches the Cron extension's own session banner (`GUARD_ERROR_BANNER_STREAK`).
    static let guardFailureThreshold = 3

    let reason: Reason
    let cwd: String?
    let guardCommand: String?
    let lastError: String?
    /// Consecutive guard failures. 0 when the job has no guard or Cron did not count.
    let streak: Int
    let since: Date?
    let lastCheck: Date?
}

/// The Pi session a `scope: "session"` job delivers into.
struct PickyCronSessionTarget: Equatable {
    let sessionId: String?
    let sessionFile: String?
}

enum PickyCronJobReadResult: Equatable {
    case missing
    case empty
    case jobs([PickyCronJobPresentation])
    case malformed
    case unsupportedVersion(Int)
    case unreadable
}

struct PickyCronJobReader {
    private struct Store: Decodable {
        let version: Int
        let jobs: [Job]
        let history: [Job]?
    }

    private struct Job: Decodable {
        let id: String
        let name: String
        let enabled: Bool
        let schedule: String?
        let timezone: String?
        let once: Bool?
        let runAt: String?
        let lastRunAt: String?
        let nextRunAt: String?
        let running: Bool?
        let lastExitCode: Int?
        let disabledReason: String?
        let completedAt: String?
        let promptFile: String?
        let lastRunLog: String?
        let lastRunPromptFile: String?
        let scope: String?
        let sessionId: String?
        let sessionFile: String?
        let cwd: String?
        let `guard`: String?
        let lastGuardAt: String?
        let lastGuardError: String?
        let guardErrorStreak: Int?
        let guardErrorSince: String?
        let createdAt: String?
    }

    private let preferences: PickyPiInstallationPreferences?
    private let homeURL: URL
    private let environment: [String: String]
    private let fileManager: FileManager

    init(
        preferences: PickyPiInstallationPreferences? = nil,
        homeURL: URL = FileManager.default.homeDirectoryForCurrentUser,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        fileManager: FileManager = .default
    ) {
        self.preferences = preferences
        self.homeURL = homeURL
        self.environment = environment
        self.fileManager = fileManager
    }

    var jobsURL: URL {
        let resolvedPreferences: PickyPiInstallationPreferences
        if let preferences {
            resolvedPreferences = preferences
        } else if homeURL.path == FileManager.default.homeDirectoryForCurrentUser.path {
            resolvedPreferences = PickyPiInstallation.preferences(from: PickySettingsStore().load())
        } else {
            resolvedPreferences = .init()
        }
        return PickyPiInstallation.resolve(
            preferences: resolvedPreferences,
            homeURL: homeURL,
            environment: environment,
            fileManager: fileManager
        )
        .codingAgentDirURL
        .appendingPathComponent("cron/jobs.json", isDirectory: false)
    }

    func read() -> PickyCronJobReadResult {
        let url = jobsURL
        guard fileManager.fileExists(atPath: url.path) else { return .missing }

        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            return .unreadable
        }
        guard !data.isEmpty else { return .malformed }

        let store: Store
        do {
            store = try JSONDecoder().decode(Store.self, from: data)
        } catch {
            return .malformed
        }
        let storedJobs: [Job]
        switch store.version {
        case 1:
            storedJobs = store.jobs
        case 2:
            guard let history = store.history else { return .malformed }
            storedJobs = store.jobs + history
        default:
            return .unsupportedVersion(store.version)
        }

        let root = url.deletingLastPathComponent()
        let activeIDs = Set(store.jobs.map(\.id))
        let jobs = storedJobs.map { stored in
            var job = Self.project(stored)
            job.hasGuard = stored.guard.map { !$0.isEmpty } ?? false
            job.createdAt = Self.parseDate(stored.createdAt)
            if activeIDs.contains(stored.id) {
                job.blocker = Self.blocker(stored, directoryExists: { path in
                    var isDirectory: ObjCBool = false
                    return fileManager.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
                })
            }
            if let path = job.lastRunLog {
                let expected = root.appendingPathComponent("runs").appendingPathComponent(job.id)
                if !path.hasPrefix("/") || path.contains("\0") || path.split(separator: "/").contains("..")
                    || URL(fileURLWithPath: path).deletingLastPathComponent().standardizedFileURL != expected.standardizedFileURL {
                    job.lastRunLog = nil
                }
            }
            return job
        }.sorted { Self.isOrderedBefore($0, $1) }
        return jobs.isEmpty ? .empty : .jobs(jobs)
    }

    /// `read()` plus the prompt headings that give identifier-named jobs a readable `displayName`.
    /// Opens only the first 1 KB of each such job's prompt file, never a run log.
    func readWithTitles() -> PickyCronJobReadResult {
        let result = read()
        guard case .jobs(var jobs) = result else { return result }
        attachPromptTitles(&jobs)
        return .jobs(jobs)
    }

    private func attachPromptTitles(_ jobs: inout [PickyCronJobPresentation]) {
        let root = jobsURL.deletingLastPathComponent()
        for index in jobs.indices {
            let job = jobs[index]
            if PickyCronJobNaming.isIdentifier(job.name), let promptFile = job.promptFile,
               case .loaded(let prefix) = PickyCronLocalFile.read(path: promptFile, root: root, limit: 1024, prefixOnly: true) {
                jobs[index].promptTitle = PickyCronJobNaming.heading(prefix)
            }
        }
    }

    /// The lightweight index reader above deliberately never opens prompt or log files.
    func readCalendar(interval: DateInterval, maximumLogReads: Int = 10_000) -> PickyCronJobReadResult {
        let result = readWithTitles()
        guard case .jobs(var jobs) = result else { return result }
        let root = jobsURL.deletingLastPathComponent()
        var remaining = max(0, maximumLogReads)
        var remainingEntries = 100_000
        for index in jobs.indices {
            let job = jobs[index]
            guard !job.id.isEmpty, job.id != ".", job.id != "..",
                  !job.id.contains("/"), !job.id.contains("\0") else { continue }
            let directory = root.appendingPathComponent("runs").appendingPathComponent(job.id)
            // Reject directory symlinks before enumeration. Individual opens are descriptor-confined too.
            var executions: [PickyCronExecution] = []
            if directory.resolvingSymlinksInPath().path == root.resolvingSymlinksInPath()
                .appendingPathComponent("runs").appendingPathComponent(job.id).path,
               let enumerator = fileManager.enumerator(at: directory, includingPropertiesForKeys: nil,
                    options: [.skipsSubdirectoryDescendants, .skipsHiddenFiles]) {
                for case let url as URL in enumerator {
                    guard remainingEntries > 0 else { jobs[index].historyTruncated = true; break }
                    remainingEntries -= 1
                    guard let date = Self.runDate(filename: url.lastPathComponent),
                          date >= interval.start, date < interval.end else { continue }
                    guard remaining > 0 else { jobs[index].historyTruncated = true; break }
                    remaining -= 1
                    guard case .loaded(let prefix) = PickyCronLocalFile.read(
                            path: url.path, root: root, limit: 1024, prefixOnly: true
                          ) else { continue }
                    let header = prefix.components(separatedBy: "\n\n")[0].components(separatedBy: "\n")
                    let exitCode: Int?
                    switch header.first {
                    case "# cron run: \(job.id)":
                        let values = header.filter { $0.hasPrefix("exitCode: ") }
                        exitCode = values.count == 1 ? Int(values[0].dropFirst(10)) : nil
                    case "# cron run failure: \(job.id)": exitCode = 1
                    case "# cron session delivery: \(job.id)": exitCode = nil
                    default: continue
                    }
                    let linked = job.lastRunLog.map { URL(fileURLWithPath: $0).standardizedFileURL == url.standardizedFileURL } ?? false
                    executions.append(.init(date: date, exitCode: exitCode,
                        promptFile: linked ? job.lastRunPromptFile : nil))
                }
            }
            // The plugin stores finish time in lastRunAt. Link it to the filename start even
            // when that run lies outside the requested interval, avoiding a false extra event.
            if let path = job.lastRunLog,
               URL(fileURLWithPath: path).deletingLastPathComponent().standardizedFileURL == directory.standardizedFileURL,
               let start = Self.runDate(filename: URL(fileURLWithPath: path).lastPathComponent) {
                if !executions.contains(where: { $0.date == start }), start >= interval.start, start < interval.end {
                    executions.append(.init(date: start, exitCode: job.lastExitCode, promptFile: job.lastRunPromptFile))
                }
            } else if let latest = job.lastRunAt ?? job.completedAt,
                      latest >= interval.start, latest < interval.end,
                      !executions.contains(where: { $0.date == latest }) {
                executions.append(.init(date: latest, exitCode: job.lastExitCode, promptFile: job.lastRunPromptFile))
            }
            jobs[index].executions = executions.sorted { $0.date < $1.date }
        }
        return .jobs(jobs)
    }

    static func runDate(filename: String) -> Date? {
        guard filename.range(of: #"^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.log$"#, options: .regularExpression) != nil else { return nil }
        var stamp = Array(filename.dropLast(4))
        stamp[13] = ":"; stamp[16] = ":"; stamp[19] = "."
        return try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(String(stamp))
    }

    private static func project(_ job: Job) -> PickyCronJobPresentation {
        let lastRunAt = parseDate(job.lastRunAt)
        let completedAt = parseDate(job.completedAt)
        let status: PickyCronJobStatus
        if job.running == true {
            status = .running
        } else if job.disabledReason == "error" || (job.lastExitCode.map { $0 != 0 } == true) {
            status = .failed
        } else if job.disabledReason == "completed_once" || completedAt != nil {
            status = .completed
        } else if job.enabled {
            status = .active
        } else {
            status = .disabled
        }

        return PickyCronJobPresentation(
            id: job.id,
            name: job.name,
            status: status,
            enabled: job.enabled,
            schedule: job.schedule,
            runAtText: job.runAt,
            nextRunAt: parseDate(job.nextRunAt),
            lastRunAt: lastRunAt,
            completedAt: completedAt,
            lastExitCode: job.lastExitCode,
            timezone: job.timezone,
            once: job.once,
            promptFile: job.promptFile,
            lastRunLog: job.lastRunLog,
            lastRunPromptFile: job.lastRunPromptFile,
            sessionTarget: job.scope == "session" && (job.sessionId != nil || job.sessionFile != nil)
                ? PickyCronSessionTarget(sessionId: job.sessionId, sessionFile: job.sessionFile)
                : nil
        )
    }

    private static func blocker(_ job: Job, directoryExists: (String) -> Bool) -> PickyCronJobBlocker? {
        guard job.enabled, job.running != true else { return nil }
        let guardCommand = job.guard.flatMap { $0.isEmpty ? nil : $0 }
        let streak = guardCommand == nil ? 0 : max(0, job.guardErrorStreak ?? 0)
        let reason: PickyCronJobBlocker.Reason
        if let cwd = job.cwd, cwd.hasPrefix("/"), !directoryExists(cwd) {
            reason = .missingFolder
        } else if streak >= PickyCronJobBlocker.guardFailureThreshold {
            reason = .failingGuard
        } else {
            return nil
        }
        return PickyCronJobBlocker(
            reason: reason, cwd: job.cwd, guardCommand: guardCommand,
            lastError: streak > 0 ? job.lastGuardError : nil, streak: streak,
            since: streak > 0 ? parseDate(job.guardErrorSince) : nil,
            lastCheck: parseDate(job.lastGuardAt)
        )
    }

    private static func isOrderedBefore(_ lhs: PickyCronJobPresentation, _ rhs: PickyCronJobPresentation) -> Bool {
        if (lhs.status == .running) != (rhs.status == .running) {
            return lhs.status == .running
        }
        if lhs.enabled != rhs.enabled { return lhs.enabled }

        switch (lhs.nextRunAt, rhs.nextRunAt) {
        case let (left?, right?) where left != right:
            return left < right
        case (_?, nil):
            return true
        case (nil, _?):
            return false
        default:
            break
        }

        let leftHistory = lhs.lastRunAt ?? lhs.completedAt
        let rightHistory = rhs.lastRunAt ?? rhs.completedAt
        switch (leftHistory, rightHistory) {
        case let (left?, right?) where left != right:
            return left > right
        case (_?, nil):
            return true
        case (nil, _?):
            return false
        default:
            break
        }

        let nameOrder = lhs.name.localizedCaseInsensitiveCompare(rhs.name)
        if nameOrder != .orderedSame { return nameOrder == .orderedAscending }
        return lhs.id.localizedCaseInsensitiveCompare(rhs.id) == .orderedAscending
    }

    static func parseDate(_ value: String?) -> Date? {
        guard let value else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: value)
    }

}

/// How the calendar names a job. Agents often name jobs with an identifier (`daily-slack-backup-2`) and put the readable title in
/// the prompt's first heading.
enum PickyCronJobNaming {
    /// One word joined by `-`, `_` or `.`: a name written for the scheduler, not for a person.
    static func isIdentifier(_ name: String) -> Bool {
        !name.isEmpty && !name.contains(where: \.isWhitespace) && name.contains(where: { "-_".contains($0) })
    }

    /// The text of the first line that starts with `# `, without a trailing period; `nil` when the prompt opens otherwise.
    static func heading(_ prompt: String) -> String? {
        guard let line = prompt.split(whereSeparator: \.isNewline).map({ $0.trimmingCharacters(in: .whitespaces) })
            .first(where: { !$0.isEmpty }), line.hasPrefix("# ") else { return nil }
        var title = line.dropFirst(2).trimmingCharacters(in: .whitespaces)
        while title.hasSuffix(".") { title.removeLast() }
        title = String(title.prefix(120))
        return title.isEmpty ? nil : title
    }

    static func displayName(name: String, promptTitle: String?) -> String {
        guard isIdentifier(name) else { return name }
        if let promptTitle { return promptTitle }
        return name.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
    }
}
