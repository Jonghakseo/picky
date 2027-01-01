//
//  PickyCronSessionScheduleTests.swift
//  PickyTests
//
//  A Pickle shows a scheduled mark when a session-scoped Cron job or a timed
//  message will reach it. These cover the match from Cron's jobs.json to a
//  Pickle, the choice of the next schedule, and the dock projection path.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyCronSessionScheduleTests {
    private let now = Date(timeIntervalSince1970: 1_790_000_000)
    private let sessionFile = "/Users/me/.pi/agent/sessions/--proj--/2026-10-27T08-10-37-895Z_01a17c69-4bc7-778b.jsonl"

    private func iso(_ offset: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: now.addingTimeInterval(offset))
    }

    @Test func onlyUpcomingSessionJobsOfThatPickleAreListed() throws {
        let scratch = try Scratch()
        try scratch.write("""
        {"version":2,"jobs":[
          {"id":"weekly","name":"weekly-report","enabled":true,"schedule":"0 9 * * 1","nextRunAt":"\(iso(3600))",
           "scope":"session","sessionId":"01a17c69-4bc7-778b","sessionFile":"/moved/elsewhere.jsonl"},
          {"id":"redeploy","name":"redeploy","enabled":true,"once":true,"runAt":"\(iso(600))",
           "scope":"session","sessionFile":"\(sessionFile)"},
          {"id":"other","name":"other pickle","enabled":true,"once":true,"runAt":"\(iso(60))",
           "scope":"session","sessionId":"ffff","sessionFile":"/other_ffff.jsonl"},
          {"id":"user","name":"user scope","enabled":true,"once":true,"runAt":"\(iso(60))","scope":"user"},
          {"id":"paused","name":"paused","enabled":false,"once":true,"runAt":"\(iso(60))",
           "scope":"session","sessionFile":"\(sessionFile)"},
          {"id":"past","name":"already due","enabled":true,"once":true,"runAt":"\(iso(-60))",
           "scope":"session","sessionFile":"\(sessionFile)"}
        ],"history":[
          {"id":"done","name":"done","enabled":false,"once":true,"runAt":"\(iso(-3600))","completedAt":"\(iso(-3500))",
           "scope":"session","sessionFile":"\(sessionFile)"}
        ]}
        """)
        let store = PickyCronSessionScheduleStore(makeReader: scratch.reader)
        store.refreshIfChanged()

        let schedules = store.schedules(piSessionFilePath: sessionFile, now: now)
        // Matched by file for one job and by the session id in the file name for
        // the other; earliest first, each once.
        #expect(schedules.map(\.id) == ["redeploy", "weekly"])
        #expect(schedules.first?.scheduleText == L10n.t("hub.calendar.once"))
        #expect(store.schedules(piSessionFilePath: nil, now: now).isEmpty)
    }

    @Test func rereadsTheIndexWhenCronRewritesIt() throws {
        let scratch = try Scratch()
        let store = PickyCronSessionScheduleStore(makeReader: scratch.reader)
        store.refreshIfChanged()
        #expect(store.schedules(piSessionFilePath: sessionFile, now: now).isEmpty)

        try scratch.write("""
        {"version":2,"jobs":[{"id":"later","name":"later","enabled":true,"once":true,"runAt":"\(iso(900))",
          "scope":"session","sessionFile":"\(sessionFile)"}],"history":[]}
        """)
        store.refreshIfChanged()
        #expect(store.schedules(piSessionFilePath: sessionFile, now: now).map(\.id) == ["later"])

        // A file caught mid-write keeps the last good index.
        try scratch.write("{\"version\":2,")
        store.refreshIfChanged()
        #expect(store.schedules(piSessionFilePath: sessionFile, now: now).map(\.id) == ["later"])
    }

    @Test func nextScheduleIsTheEarliestUpcomingOfMessagesAndRuns() {
        let run = PickyCronSessionSchedule(id: "r", name: "r", nextRunAt: now.addingTimeInterval(600), scheduleText: "")
        let earlyMessage = PickySessionNextSchedule.resolve(nextMessageAt: now.addingTimeInterval(120), cron: [run], now: now)
        #expect(earlyMessage == .init(kind: .message, date: now.addingTimeInterval(120)))

        let staleMessage = PickySessionNextSchedule.resolve(nextMessageAt: now.addingTimeInterval(-5), cron: [run], now: now)
        #expect(staleMessage == .init(kind: .cronRun, date: now.addingTimeInterval(600)))

        #expect(PickySessionNextSchedule.resolve(nextMessageAt: nil, cron: [], now: now) == nil)
    }

    @Test func detailLineSaysWhenAndWhat() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let locale = Locale(identifier: "en_US")
        let soon = PickySessionNextSchedule(kind: .message, date: now.addingTimeInterval(30 * 60))
        #expect(soon.text(now: now, calendar: calendar, locale: locale)
            == L10n.t("dock.schedule.send", L10n.t("dock.schedule.minutes", Int64(30))))

        // now is 2026-09-21 14:13 UTC. The clock time is written in the calendar's zone, the same zone that
        // decides "tomorrow", whatever zone the Mac running the test is in.
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now)!
        let run = PickySessionNextSchedule(kind: .cronRun, date: tomorrow)
        #expect(run.text(now: now, calendar: calendar, locale: locale)
            == L10n.t("dock.schedule.run", L10n.t("dock.schedule.tomorrow", "2:13\u{202F}PM")))
    }

    @Test func composerListMergesCronRunsIntoTheTimedGroups() {
        let message = PickyScheduledMessage(id: "m", text: "check CI", dueAt: now.addingTimeInterval(600), createdAt: now)
        let sameMinute = PickyCronSessionSchedule(id: "a", name: "redeploy", nextRunAt: now.addingTimeInterval(610), scheduleText: "One-time")
        let later = PickyCronSessionSchedule(id: "b", name: "weekly", nextRunAt: now.addingTimeInterval(7200), scheduleText: "Weekly")

        let mixed = PickyScheduledMessagesPresentation(
            followUps: [], scheduledMessages: [message], cronSchedules: [later, sameMinute], now: now
        )
        #expect(mixed.groups.map { $0.rows.map(\.kind) } == [[.timed, .cron], [.cron]])
        #expect(mixed.groups[0].rows[1].meta == "One-time")
        #expect(mixed.summaryText == L10n.t("hud.scheduled.summary.withRuns", Int64(3)))
        #expect(mixed.symbolName == "calendar.badge.clock")

        let runsOnly = PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: [], cronSchedules: [later], now: now)
        #expect(runsOnly.symbolName == "clock")

        let messagesOnly = PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: [message], now: now)
        #expect(messagesOnly.summaryText == L10n.t("hud.scheduled.summary", Int64(1)))
    }

    @Test func cronRowsTakeNoMessageCommands() async throws {
        let model = PickyComposerScheduledModel()
        let client = FakePickyAgentClient()
        let commands = PickySessionListViewModel(client: client)
        let composer = PickyScheduledEditComposer(
            commands: commands, sessionID: "s", content: PickyComposerContent(text: ""), apply: { _ in }
        )
        let row = PickyScheduledMessageRow(id: "cron:a", kind: .cron, text: "redeploy", dueAt: now)
        for action in [PickyScheduledMessageAction.sendNow, .edit, .delete, .openCalendar] {
            model.handleRowAction(row, action: action, in: composer)
        }
        try await Task.sleep(for: .milliseconds(50))
        #expect(model.pendingDeleteRowID == nil)
        #expect(model.editing == nil)
        #expect(client.sentCommands.isEmpty)
    }

    @Test func dockProjectionCarriesTheNextTimedMessageFromTheQueue() {
        var card = PickySessionCard.fromAgentSession(PickyAgentSession(
            id: "p", title: "Pickle", status: .completed, piSessionFilePath: sessionFile,
            createdAt: now, updatedAt: now, logs: [], tools: [], artifacts: [], changedFiles: [],
            scheduledMessages: [
                PickyScheduledMessage(id: "late", text: "b", dueAt: now.addingTimeInterval(900), createdAt: now),
                PickyScheduledMessage(id: "early", text: "a", dueAt: now.addingTimeInterval(300), createdAt: now),
            ]
        ))
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        #expect(store.dockStore.projection?.nextScheduledMessageAt == now.addingTimeInterval(300))
        #expect(store.dockStore.projection?.piSessionFilePath == sessionFile)

        card.scheduledMessages = []
        store.replace(card: card)
        #expect(store.dockStore.projection?.nextScheduledMessageAt == nil)
    }
}

private struct Scratch {
    let home: URL
    let agentDir: URL

    init() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-cron-session-\(UUID().uuidString)/home", isDirectory: true)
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

    func write(_ contents: String) throws {
        let url = agentDir.appendingPathComponent("cron/jobs.json")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(contents.utf8).write(to: url)
    }
}
