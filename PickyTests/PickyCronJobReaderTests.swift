//
//  PickyCronJobReaderTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyCronJobReaderTests {
    @Test func readsV1StoreFromConfiguredAgentDirectory() throws {
        let scratch = try ScratchCronStore()
        let customAgentDir = scratch.root.appendingPathComponent("custom-agent", isDirectory: true)
        try scratch.write(
            #"{"version":1,"jobs":[{"id":"job-1","name":"Daily report","enabled":true,"kind":"cron","once":false,"schedule":"0 9 * * *","timezone":"Asia/Seoul","cwd":"/private/project","promptFile":"/private/prompt.md","createdAt":"2026-08-25T00:00:00Z","updatedAt":"2026-08-25T00:00:00Z","nextRunAt":"2026-08-26T00:00:00.123Z","lastRunLog":"/private/run.log"}]}"#,
            agentDir: customAgentDir
        )
        let reader = PickyCronJobReader(
            preferences: PickyPiInstallationPreferences(codingAgentDir: customAgentDir.path),
            homeURL: scratch.home,
            environment: [:]
        )

        guard case .jobs(let jobs) = reader.read() else {
            Issue.record("Expected decoded Cron jobs")
            return
        }
        let job = try #require(jobs.first)
        #expect(job.id == "job-1")
        #expect(job.schedule == "0 9 * * *")
        #expect(job.status == .active)
        #expect(job.nextRunAt != nil)
        #expect(job.scheduleText == "0 9 * * *")
    }

    /// The 2026-10 orphan case: a session job whose worktree was deleted kept failing its guard every
    /// five minutes with no run log, and the calendar showed it as a healthy upcoming job.
    @Test func flagsEnabledJobsThatCannotRunAndLeavesHealthyOnesAlone() throws {
        let scratch = try ScratchCronStore()
        let existing = scratch.root.appendingPathComponent("work", isDirectory: true)
        try FileManager.default.createDirectory(at: existing, withIntermediateDirectories: true)
        let missing = scratch.root.appendingPathComponent("deleted-worktree").path
        func job(_ id: String, cwd: String, enabled: Bool = true, extra: String = "") -> String {
            #"{"id":"\#(id)","name":"\#(id)","enabled":\#(enabled),"kind":"cron","schedule":"*/5 * * * *","cwd":"\#(cwd)","nextRunAt":"2026-10-29T06:30:00Z"\#(extra)}"#
        }
        let failingGuard = #","guard":"gh pr checks 6150","lastGuardAt":"2026-10-29T06:20:00Z","lastGuardError":"guard exited with code 4: gh auth login","guardErrorStreak":3,"guardErrorSince":"2026-10-29T06:00:00Z""#
        try scratch.write("""
            {"version":2,"jobs":[
              \(job("orphan", cwd: missing, extra: #","scope":"session","guard":"/tmp/guard.sh","lastGuardAt":"2026-10-29T06:25:07.402Z","lastGuardError":"guard spawn failed: spawn /bin/sh ENOENT","guardErrorStreak":311,"guardErrorSince":"2026-10-28T04:10:23.084Z""#)),
              \(job("guard-failing", cwd: existing.path, extra: failingGuard)),
              \(job("guard-flaky", cwd: existing.path, extra: failingGuard.replacingOccurrences(of: "\"guardErrorStreak\":3", with: "\"guardErrorStreak\":2"))),
              \(job("paused-orphan", cwd: missing, enabled: false)),
              \(job("healthy", cwd: existing.path))
            ],"history":[\(job("finished", cwd: missing, enabled: false))]}
            """)

        guard case .jobs(let jobs) = scratch.reader().read() else {
            Issue.record("Expected decoded Cron jobs")
            return
        }
        let blockers = Dictionary(uniqueKeysWithValues: jobs.map { ($0.id, $0.blocker) })
        let orphan = try #require(blockers["orphan"] ?? nil)
        #expect(orphan.reason == .missingFolder)
        #expect(orphan.cwd == missing)
        #expect(orphan.streak == 311)
        #expect(orphan.lastError == "guard spawn failed: spawn /bin/sh ENOENT")
        #expect(orphan.since == PickyCronJobReader.parseDate("2026-10-28T04:10:23.084Z"))
        let failing = try #require(blockers["guard-failing"] ?? nil)
        #expect(failing.reason == .failingGuard)
        #expect(failing.guardCommand == "gh pr checks 6150")
        #expect(failing.streak == 3)
        for id in ["guard-flaky", "paused-orphan", "healthy", "finished"] {
            #expect((blockers[id] ?? nil) == nil, "\(id) must not be flagged")
        }
    }

    @Test func readsV2ActiveJobsAndHistory() throws {
        let scratch = try ScratchCronStore()
        try scratch.write(
            """
            {
              "version": 2,
              "jobs": [
                {"id":"active","name":"Active","enabled":true,"kind":"cron","once":false,"schedule":"0 9 * * *","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/active.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","nextRunAt":"2026-08-26T00:00:00Z"}
              ],
              "history": [
                {"id":"completed","name":"Completed","enabled":false,"kind":"at","once":true,"runAt":"2026-08-21T00:00:00Z","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/completed.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-23T00:00:00Z","disabledReason":"completed_once","completedAt":"2026-08-23T00:00:00Z"}
              ]
            }
            """
        )

        guard case .jobs(let jobs) = scratch.reader().read() else {
            Issue.record("Expected decoded Cron v2 jobs and history")
            return
        }

        #expect(jobs.map(\.id) == ["active", "completed"])
        #expect(jobs.map(\.status) == [.active, .completed])
    }

    @Test(arguments: [false, true])
    func removedJobStopsAppearingAfterRereadDespiteRetainedRunFiles(keepOtherJob: Bool) throws {
        let scratch = try ScratchCronStore()
        let removed: [String: Any] = [
            "id": "removed", "name": "Removed", "enabled": true,
            "schedule": "*/10 * * * *", "once": false,
            "lastRunAt": "2026-09-18T00:00:00Z", "nextRunAt": "2026-09-18T00:10:00Z"
        ]
        let remaining: [[String: Any]] = keepOtherJob
            ? [["id": "remaining", "name": "Remaining", "enabled": true,
                "runAt": "2026-09-18T00:30:00Z"]] : []
        func writeJobs(_ jobs: [[String: Any]]) throws {
            let data = try JSONSerialization.data(withJSONObject: ["version": 2, "jobs": jobs, "history": []])
            try scratch.write(String(decoding: data, as: UTF8.self))
        }
        try writeJobs([removed] + remaining)
        let reader = scratch.reader()
        let runs = reader.jobsURL.deletingLastPathComponent().appendingPathComponent("runs/removed")
        try FileManager.default.createDirectory(at: runs, withIntermediateDirectories: true)
        try Data("# cron run: removed\nexitCode: 0\n".utf8)
            .write(to: runs.appendingPathComponent("2026-09-18T00-00-00-000Z.log"))
        let now = try #require(PickyCronJobReader.parseDate("2026-09-18T00:00:00Z"))
        let interval = DateInterval(start: now, duration: 3600)
        guard case .jobs(let before) = reader.readCalendar(interval: interval) else {
            Issue.record("Expected scheduled job before removal")
            return
        }
        let beforeEvents = PickyCronCalendarProjection.occurrences(jobs: before, interval: interval, now: now)
        #expect(beforeEvents.occurrences.contains { $0.job.id == "removed" && $0.kind == .projected })

        // Cron removeJob splices the active index but deliberately keeps run files.
        try writeJobs(remaining)
        let after = reader.readCalendar(interval: interval)
        if keepOtherJob {
            guard case .jobs(let jobs) = after else {
                Issue.record("Expected the unrelated job to remain")
                return
            }
            #expect(jobs.map(\.id) == ["remaining"])
            let events = PickyCronCalendarProjection.occurrences(jobs: jobs, interval: interval, now: now)
            #expect(events.occurrences.map(\.job.id) == ["remaining"])
        } else {
            #expect(after == .empty)
        }
    }

    @Test func usesEnvironmentAgentDirectoryWhenNoPreferenceIsConfigured() throws {
        let scratch = try ScratchCronStore()
        let environmentAgentDir = scratch.root.appendingPathComponent("environment-agent", isDirectory: true)
        try scratch.write(#"{"version":1,"jobs":[]}"#, agentDir: environmentAgentDir)
        let reader = PickyCronJobReader(
            preferences: .init(),
            homeURL: scratch.home,
            environment: [PickyPiInstallation.environmentAgentDirKey: environmentAgentDir.path]
        )

        #expect(reader.jobsURL == environmentAgentDir.appendingPathComponent("cron/jobs.json"))
        #expect(reader.read() == .empty)
    }

    @Test func distinguishesMissingEmptyMalformedAndUnsupportedStores() throws {
        let scratch = try ScratchCronStore()
        let reader = scratch.reader()
        #expect(reader.read() == .missing)

        try scratch.write(#"{"version":1,"jobs":[]}"#)
        #expect(reader.read() == .empty)

        try scratch.write("not json")
        #expect(reader.read() == .malformed)

        try scratch.write(#"{"version":2,"jobs":[]}"#)
        #expect(reader.read() == .malformed)

        try scratch.write(#"{"version":3,"jobs":[]}"#)
        #expect(reader.read() == .unsupportedVersion(3))
    }

    @Test func mapsFilesystemFailuresToAnOpaqueUnreadableState() throws {
        let scratch = try ScratchCronStore()
        let reader = scratch.reader()
        try FileManager.default.createDirectory(at: reader.jobsURL, withIntermediateDirectories: true)

        guard case .unreadable = reader.read() else {
            Issue.record("Expected an opaque unreadable state")
            return
        }
    }

    @Test func preservesRawRunAtTextForOneShotJobs() throws {
        let scratch = try ScratchCronStore()
        try scratch.write(
            #"{"version":1,"jobs":[{"id":"once","name":"One shot","enabled":true,"kind":"at","once":true,"runAt":"2026-08-25T01:02:03.456+09:00","timezone":"Asia/Seoul","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z"}]}"#
        )

        guard case .jobs(let jobs) = scratch.reader().read() else {
            Issue.record("Expected projected one-shot job")
            return
        }
        #expect(jobs.first?.scheduleText == "2026-08-25T01:02:03.456+09:00")
    }

    @Test func parsesFractionalAndWholeSecondTimestamps() throws {
        let fractional = try #require(PickyCronJobReader.parseDate("2026-08-25T01:02:03.456Z"))
        #expect(abs(fractional.timeIntervalSince1970 - 1_787_619_723.456) < 0.0005)
        #expect(PickyCronJobReader.parseDate("2026-08-25T01:02:03Z") == Date(timeIntervalSince1970: 1_787_619_723))
        #expect(PickyCronJobReader.parseDate("not-a-date") == nil)
    }

    @Test func projectsStatusesAndSortsActivityBeforeHistory() throws {
        let scratch = try ScratchCronStore()
        try scratch.write(
            """
            {
              "version": 1,
              "jobs": [
                {"id":"disabled","name":"Disabled","enabled":false,"kind":"cron","once":false,"schedule":"0 0 * * *","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","lastRunAt":"2026-08-24T00:00:00Z"},
                {"id":"later","name":"Later","enabled":true,"kind":"cron","once":false,"schedule":"0 12 * * *","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","nextRunAt":"2026-08-27T00:00:00Z"},
                {"id":"running","name":"Running","enabled":true,"kind":"cron","once":false,"schedule":"* * * * *","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","running":true},
                {"id":"failed","name":"Failed","enabled":false,"kind":"cron","once":false,"schedule":"0 1 * * *","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","lastExitCode":2,"disabledReason":"error","lastRunAt":"2026-08-25T00:00:00Z"},
                {"id":"completed","name":"Completed","enabled":false,"kind":"at","once":true,"runAt":"2026-08-21T00:00:00Z","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","disabledReason":"completed_once","completedAt":"2026-08-23T00:00:00Z"},
                {"id":"sooner","name":"Sooner","enabled":true,"kind":"cron","once":false,"schedule":"0 10 * * *","timezone":"UTC","cwd":"/tmp","promptFile":"/tmp/p.md","createdAt":"2026-08-20T00:00:00Z","updatedAt":"2026-08-20T00:00:00Z","nextRunAt":"2026-08-26T00:00:00Z"}
              ]
            }
            """
        )

        guard case .jobs(let jobs) = scratch.reader().read() else {
            Issue.record("Expected projected jobs")
            return
        }

        #expect(jobs.map(\.id) == ["running", "sooner", "later", "failed", "disabled", "completed"])
        #expect(Dictionary(uniqueKeysWithValues: jobs.map { ($0.id, $0.status) }) == [
            "running": .running,
            "sooner": .active,
            "later": .active,
            "failed": .failed,
            "disabled": .disabled,
            "completed": .completed,
        ])
    }

    @Test func indexReadKeepsPromptOnDemandAndDoesNotReadExecutionLogs() throws {
        let scratch = try ScratchCronStore()
        try scratch.write(
            #"{"version":1,"jobs":[{"id":"private","name":"Private","enabled":true,"kind":"cron","once":false,"schedule":"0 9 * * *","timezone":"UTC","cwd":"/secret/cwd","promptFile":"/secret/prompt.md","createdAt":"2026-08-25T00:00:00Z","updatedAt":"2026-08-25T00:00:00Z","lastRunLog":"/secret/run.log"}]}"#
        )

        guard case .jobs(let jobs) = scratch.reader().read(), let job = jobs.first else {
            Issue.record("Expected projected job")
            return
        }
        #expect(job.promptFile == "/secret/prompt.md")
        #expect(job.executions.isEmpty)
    }
    /// Agents name jobs with identifiers (`pr-group-hourly-check`); the calendar shows the prompt's heading instead.
    @Test func calendarReadNamesIdentifierJobsByTheirPromptHeading() throws {
        let scratch = try ScratchCronStore()
        let prompts = scratch.agentDir.appendingPathComponent("cron/prompts", isDirectory: true)
        try FileManager.default.createDirectory(at: prompts, withIntermediateDirectories: true)
        try Data("# Product PR group alerts.\n\nCheck the group.".utf8).write(to: prompts.appendingPathComponent("pr.md"))
        try Data("Reply with OK.".utf8).write(to: prompts.appendingPathComponent("plain.md"))
        func job(_ id: String, name: String, prompt: String) -> String {
            #"{"id":"\#(id)","name":"\#(name)","enabled":true,"kind":"cron","schedule":"0 9 * * *","promptFile":"\#(prompts.path)/\#(prompt)","createdAt":"2026-10-01T00:00:00Z","guard":"check.sh"}"#
        }
        try scratch.write(#"{"version":1,"jobs":["# + job("pr", name: "pr-group-hourly-check", prompt: "pr.md") + ","
            + job("plain", name: "pension-maturity-reminder", prompt: "plain.md") + ","
            + job("human", name: "Altos mail watch", prompt: "pr.md") + "]}")

        guard case .jobs(let jobs) = scratch.reader().readCalendar(interval: DateInterval(start: Date(), duration: 86_400)) else {
            Issue.record("Expected decoded Cron jobs")
            return
        }
        let names = Dictionary(uniqueKeysWithValues: jobs.map { ($0.id, $0.displayName) })
        #expect(names["pr"] == "Product PR group alerts")
        #expect(names["plain"] == "pension maturity reminder", "Without a heading the identifier reads with spaces")
        #expect(names["human"] == "Altos mail watch", "A name the user wrote is kept")
        let guarded = jobs.allSatisfy { $0.hasGuard }
        #expect(guarded)
        #expect(jobs.first?.createdAt != nil)
    }
}

private struct ScratchCronStore {
    let root: URL
    let home: URL
    let agentDir: URL

    init() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-cron-reader-\(UUID().uuidString)", isDirectory: true)
        home = root.appendingPathComponent("home", isDirectory: true)
        agentDir = home.appendingPathComponent(".pi/agent", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }

    func reader() -> PickyCronJobReader {
        PickyCronJobReader(
            preferences: PickyPiInstallationPreferences(codingAgentDir: agentDir.path),
            homeURL: home,
            environment: [:]
        )
    }

    func write(_ contents: String, agentDir: URL? = nil) throws {
        let url = (agentDir ?? self.agentDir).appendingPathComponent("cron/jobs.json")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(contents.utf8).write(to: url)
    }
}
