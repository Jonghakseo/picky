//
//  PickyCronJobRecoveryTests.swift
//  PickyTests
//
//  Contracts for Cron jobs that cannot run: the deletion command and its answer on
//  the wire, how the calendar marks such a job, and what the folder and delete
//  actions are allowed to change.
//

import Foundation
import Testing
@testable import Picky

struct PickyCronJobRecoveryTests {
    @Test func deletionMatchesTheProtocolFixtures() throws {
        let built = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(PickyCommandEnvelope.removeCronJob(id: "pr6128-watch"))) as? [String: Any])
        let expected = try #require(try JSONSerialization.jsonObject(with: fixture("remove-cron-job.request.json")) as? [String: Any])
        for key in expected.keys where key != "id" {
            #expect("\(built[key] ?? "missing")" == "\(expected[key]!)", "\(key)")
        }
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixture("cron-job-command-result.event.json"))
        guard case .cronJobCommandResult(let result) = envelope.event else {
            Issue.record("Expected cronJobCommandResult, decoded \(envelope.event)")
            return
        }
        #expect(result == PickyCronJobCommandResult(commandId: "cmd-remove-cron-job", ok: false, errorCode: "running",
                                                    errorMessage: "Cron job \"pr6128-watch\" is running; try again after it finishes"))
    }

    @MainActor
    @Test func deletionReportsTheDaemonsAnswerForThatCommand() async throws {
        let client = FakePickyAgentClient()
        client.beforeSend = { command in
            // An answer to another command must be ignored; the one for this command decides.
            client.emit(.protocolEvent(try! result(commandId: "other", ok: true)))
            client.emit(.protocolEvent(try! result(commandId: command.id, ok: false, code: "running")))
        }
        let outcome = await PickyCronJobClient.remove(id: "pr6128-watch", client: client)
        guard case .failure(let failure) = outcome else {
            Issue.record("Expected the daemon's refusal, got \(outcome)")
            return
        }
        #expect(failure == .rejected(code: "running", detail: "busy"))
        #expect(client.sentCommands.map(\.cronJobId) == ["pr6128-watch"])
        #expect(PickyCronJobRecovery.deletionFailure(failure) == L10n.t("hub.calendar.blocked.deleteRunning"))
    }

    /// The reported case: no run log, so before this the calendar showed only future "scheduled" marks.
    @Test func blockedJobShowsItsFailureStreakAndBlockedPlansAndIsNotTheNextRun() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        calendar.firstWeekday = 2
        func day(_ d: Int, _ h: Int = 0) -> Date { calendar.date(from: DateComponents(year: 2026, month: 10, day: d, hour: h))! }
        let now = day(29, 15)
        var orphan = job("pr6128-watch", next: day(29, 16))
        orphan.blocker = .init(reason: .missingFolder, cwd: "/gone", guardCommand: "/tmp/guard.sh",
                               lastError: "guard spawn failed: spawn /bin/sh ENOENT", streak: 311, since: day(28, 13), lastCheck: day(29, 14))
        let healthy = job("morning", next: day(30, 9))
        let row = PickyCronCalendarJobRow(job: orphan, occurrencesByDay: [
            day(30): [.init(job: orphan, date: day(30, 9), kind: .projected)],
        ])
        let status = { (date: Date) in PickyCronCalendarPresentation.jobDayStatus(row, day: date, now: now, calendar: calendar) }
        #expect(status(day(27)) == nil)
        #expect(status(day(28)) == .failed)
        #expect(status(day(29)) == .failed)
        #expect(status(day(30)) == .blocked)
        #expect(PickyCronCalendarPresentation.nextRun(jobs: [orphan, healthy], now: now)?.job.id == "morning")
        // The ask message carries the facts the agent needs to find the job and its error.
        let message = PickyCronJobRecovery.askMessage(for: orphan, cronDirectory: URL(fileURLWithPath: "/agent/cron"))
        for fact in ["pr6128-watch", "/gone", "guard spawn failed: spawn /bin/sh ENOENT", "311", "/agent/cron/jobs.json"] {
            #expect(message.contains(fact), "\(fact)")
        }
    }

    @Test func folderActionCreatesOnlyAMissingWorkingFolder() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-cron-folder-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let cwd = root.appendingPathComponent("worktrees/region-retag").path
        var orphan = job("pr6128-watch", next: nil)
        orphan.blocker = .init(reason: .missingFolder, cwd: cwd, guardCommand: nil, lastError: nil, streak: 0, since: nil, lastCheck: nil)
        #expect(folderError(PickyCronJobRecovery.createMissingFolder(for: orphan)) == nil)
        var isDirectory: ObjCBool = false
        #expect(FileManager.default.fileExists(atPath: cwd, isDirectory: &isDirectory) && isDirectory.boolValue)
        #expect(try FileManager.default.contentsOfDirectory(atPath: cwd).isEmpty)

        var guardFailing = orphan
        guardFailing.blocker = .init(reason: .failingGuard, cwd: root.appendingPathComponent("other").path, guardCommand: "false",
                                     lastError: "exit 2", streak: 3, since: nil, lastCheck: nil)
        #expect(folderError(PickyCronJobRecovery.createMissingFolder(for: guardFailing)) == .notMissing)
        #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("other").path))
    }

    @Test func folderCreatedNoteLastsUntilCronChecksAgain() {
        let created = Date(timeIntervalSince1970: 1_000)
        var job = job("pr6128-watch", next: nil)
        let actions = PickyCronJobRecoveryActions(agentName: "Picky", states: [job.id: .folderCreated(created)],
                                                 ask: { _ in }, createFolder: { _ in }, delete: { _ in })
        job.blocker = .init(reason: .failingGuard, cwd: "/w", guardCommand: "g", lastError: "e", streak: 312, since: nil, lastCheck: created.addingTimeInterval(-60))
        #expect(actions.state(for: job) == .folderCreated(created))
        job.blocker = .init(reason: .failingGuard, cwd: "/w", guardCommand: "g", lastError: "e", streak: 313, since: nil, lastCheck: created.addingTimeInterval(60))
        #expect(actions.state(for: job) == nil)
    }
}

private func folderError(_ result: Result<Void, PickyCronJobRecovery.FolderError>) -> PickyCronJobRecovery.FolderError? {
    if case .failure(let error) = result { return error }
    return nil
}

private func job(_ id: String, next: Date?) -> PickyCronJobPresentation {
    PickyCronJobPresentation(id: id, name: id, status: .active, enabled: true, schedule: "*/5 * * * *", runAtText: nil,
                             nextRunAt: next, lastRunAt: nil, completedAt: nil, lastExitCode: nil)
}

private func result(commandId: String, ok: Bool, code: String? = nil) throws -> PickyEventEnvelope {
    var payload: [String: Any] = ["id": "event-\(commandId)", "protocolVersion": "2026-08-25", "timestamp": "2026-10-29T06:40:00.000Z",
                                  "type": "cronJobCommandResult", "commandId": commandId, "ok": ok, "errorMessage": "busy"]
    if let code { payload["errorCode"] = code }
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
}

private func fixture(_ name: String) throws -> Data {
    let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
    return try Data(contentsOf: url)
}
