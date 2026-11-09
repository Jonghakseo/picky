//
//  PickyHubDashboardSummaryTests.swift
//  PickyTests
//
//  What the Hub dashboard says needs the user, what runs next, and how many
//  Pickles started today, read through the same store and Cron reader the page uses.
//

import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubDashboardSummaryTests {
    @Test func attentionListsOnlyThingsTheUserHasToActOnMostUrgentFirst() async throws {
        let scratch = try CronScratch()
        try scratch.write(jobs: [
            scratch.job("healthy", cwd: scratch.existingFolder),
            scratch.job("orphan", cwd: scratch.root.appendingPathComponent("deleted-worktree").path),
            scratch.job("paused-orphan", cwd: scratch.root.appendingPathComponent("gone").path, enabled: false),
        ])
        let sessions = CurrentValueSubject<[PickyHubDashboardSessionInput], Never>([
            session("asking", status: .waiting_for_input, question: true, updated: 100),
            session("idle", status: .waiting_for_input, question: false, updated: 300),
            session("running", status: .running, question: true, updated: 400),
        ])
        let store = makeStore(
            sessions: sessions, scratch: scratch,
            memory: dreamingState(changes: ["merge", "merge", "redact"]),
            connectors: [
                PickyConnectorStatus(id: .notion, state: .connected),
                PickyConnectorStatus(id: .google, state: .needsReauth),
            ]
        )

        await store.refresh()

        #expect(store.attention.map(\.id) == ["questions", "blockedJobs", "memoryReview", "connector.google"])
        guard case .questions(let count, let latest) = store.attention.first else {
            Issue.record("Expected the waiting question first")
            return
        }
        #expect(count == 1)
        #expect(latest.owner == .pickle(id: "asking", title: "asking"))
        #expect(store.attention.contains(.blockedJobs(count: 1, firstName: "orphan", reason: .missingFolder)))
        #expect(store.attention.contains { if case .memoryReview(3, _) = $0 { true } else { false } })
    }

    @Test func questionsFollowTheSessionListWithoutARefresh() async throws {
        let sessions = CurrentValueSubject<[PickyHubDashboardSessionInput], Never>([])
        let mainQuestion = CurrentValueSubject<Bool, Never>(false)
        let store = makeStore(sessions: sessions, mainAgentQuestion: mainQuestion, scratch: try CronScratch())
        #expect(store.attention.isEmpty)

        sessions.send([session("asking", status: .waiting_for_input, question: true, updated: 10)])
        #expect(store.attention.map(\.id) == ["questions"])

        mainQuestion.send(true)
        guard case .questions(let count, _) = store.attention.first else {
            Issue.record("Expected the waiting questions")
            return
        }
        #expect(count == 2)

        sessions.send([])
        mainQuestion.send(false)
        #expect(store.attention.isEmpty)
    }

    /// A daemon request that times out must not erase a line the user still has to act on.
    @Test func failedDaemonReadsKeepTheLastKnownLines() async throws {
        var memory: PickyMemoryDreamingState? = dreamingState(changes: ["update"])
        var connectors: [PickyConnectorStatus]? = [PickyConnectorStatus(id: .google, state: .needsReauth)]
        let store = PickyHubDashboardSummaryStore(
            sessions: Just([]).eraseToAnyPublisher(),
            mainAgentHasQuestion: Just(false).eraseToAnyPublisher(),
            cronReader: { [scratch = try! CronScratch()] in scratch.reader() },
            loadMemoryDreaming: { memory },
            loadConnectors: { connectors }
        )
        await store.refresh()
        #expect(store.attention.map(\.id) == ["memoryReview", "connector.google"])

        memory = nil
        connectors = nil
        await store.refresh()
        #expect(store.attention.map(\.id) == ["memoryReview", "connector.google"])

        // An answer that says there is nothing to review clears the line.
        memory = dreamingState(changes: [])
        connectors = [PickyConnectorStatus(id: .google, state: .connected)]
        await store.refresh()
        #expect(store.attention.isEmpty)
    }

    /// A job every ten minutes filled all three rows with its own runs.
    @Test func upcomingListsEachRunnableJobOnceSoonestFirst() throws {
        let scratch = try CronScratch()
        try scratch.write(jobs: [
            scratch.job("every-10", cwd: scratch.existingFolder, schedule: "*/10 * * * *"),
            scratch.job("hourly", cwd: scratch.existingFolder, schedule: "0 * * * *"),
            scratch.job("daily", cwd: scratch.existingFolder, schedule: "30 9 * * *"),
            scratch.job("blocked", cwd: scratch.root.appendingPathComponent("gone").path, schedule: "*/5 * * * *"),
            scratch.job("off", cwd: scratch.existingFolder, schedule: "*/5 * * * *", enabled: false),
        ])
        let utc = TimeZone(identifier: "UTC")!
        let now = date("2026-10-20T08:10:00Z")

        let runs = PickyHubDashboardSummaryPolicy.upcoming(jobs: scratch.reader().read(), now: now, timeZone: utc)

        #expect(runs.map(\.name) == ["every 10", "hourly", "daily"])
        #expect(runs.map(\.date) == [date("2026-10-20T08:20:00Z"), date("2026-10-20T09:00:00Z"), date("2026-10-20T09:30:00Z")])
        #expect(runs.map(\.repeats) == [true, true, true])
    }

    /// 200 occurrences of a job that runs every minute used to fill the shared projection, hiding every other job.
    @Test func aJobThatRunsEveryMinuteDoesNotHideOtherJobs() throws {
        let scratch = try CronScratch()
        try scratch.write(jobs: [
            scratch.job("every-minute", cwd: scratch.existingFolder, schedule: "* * * * *"),
            scratch.job("one-time", cwd: scratch.existingFolder, runAt: "2026-10-22T09:00:00Z"),
            scratch.job("weekly", cwd: scratch.existingFolder, schedule: "0 9 * * 1"),
        ])
        let utc = TimeZone(identifier: "UTC")!
        let now = date("2026-10-20T08:10:00Z")

        let runs = PickyHubDashboardSummaryPolicy.upcoming(jobs: scratch.reader().read(), now: now, limit: 10, timeZone: utc)

        #expect(runs.map(\.name) == ["every minute", "one time", "weekly"])
        #expect(runs.map(\.date) == [date("2026-10-20T08:11:00Z"), date("2026-10-22T09:00:00Z"), date("2026-10-26T09:00:00Z")])
        #expect(runs.map(\.repeats) == [true, false, true])
    }

    /// The dashboard showed `pr-group-hourly-check` where the calendar showed the prompt's heading.
    @Test func theStoreListsTheNextRunsAfterARefreshUnderTheCalendarsNames() async throws {
        let scratch = try CronScratch()
        let prompt = try scratch.prompt("pr-group-hourly-check", text: "# Product PR 그룹 새 항목 알림\n\n본문")
        try scratch.write(jobs: [
            scratch.job("daily", cwd: scratch.existingFolder, schedule: "* * * * *"),
            scratch.job("pr-group-hourly-check", cwd: scratch.existingFolder, schedule: "* * * * *", promptFile: prompt),
        ])
        let store = makeStore(sessions: .init([]), scratch: scratch)
        #expect(store.upcoming.isEmpty)

        await store.refresh()

        #expect(Set(store.upcoming.map(\.name)) == ["daily", "Product PR 그룹 새 항목 알림"])
    }

    @Test func todayCountsPicklesStartedTodayAndTheGreetingSaysWhatNeedsTheUser() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let now = date("2026-10-22T15:00:00Z")
        let records = [
            record("a", "2026-10-21T23:59:00Z"), record("b", "2026-10-22T00:00:00Z"),
            record("c", "2026-10-22T09:00:00Z"), record("later", "2026-10-22T16:00:00Z"),
        ]

        #expect(PickyHubDashboardSummaryPolicy.todayCount(records: records, now: now, calendar: calendar) == 2)
        #expect(PickyHubDashboardSummaryPolicy.todayCount(records: [], now: now, calendar: calendar) == 0)

        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let run = PickyHubDashboardUpcomingRun(jobID: "j", name: "아침 브리핑", date: now, repeats: true)
            #expect(PickyHubDashboardSummaryPolicy.greetingSummary(
                todayCount: 1, attentionCount: 2, nextRun: run, nextRunTime: { _ in "오늘 15:00" }
            ) == "오늘 피클 1개를 시작했어요. 확인할 일이 2개 있어요.")
            #expect(PickyHubDashboardSummaryPolicy.greetingSummary(
                todayCount: 0, attentionCount: 0, nextRun: run, nextRunTime: { _ in "오늘 15:00" }
            ) == "다음 예정: 오늘 15:00 아침 브리핑")
            #expect(PickyHubDashboardSummaryPolicy.greetingSummary(
                todayCount: 0, attentionCount: 0, nextRun: nil, nextRunTime: { _ in "" }
            ) == nil)
        }
    }

    // MARK: - Fixtures

    private func makeStore(
        sessions: CurrentValueSubject<[PickyHubDashboardSessionInput], Never>,
        mainAgentQuestion: CurrentValueSubject<Bool, Never> = .init(false),
        scratch: CronScratch,
        memory: PickyMemoryDreamingState? = nil,
        connectors: [PickyConnectorStatus] = []
    ) -> PickyHubDashboardSummaryStore {
        PickyHubDashboardSummaryStore(
            sessions: sessions.eraseToAnyPublisher(),
            mainAgentHasQuestion: mainAgentQuestion.eraseToAnyPublisher(),
            cronReader: { scratch.reader() },
            loadMemoryDreaming: { memory },
            loadConnectors: { connectors }
        )
    }

    private func session(_ id: String, status: PickySessionStatus, question: Bool, updated: TimeInterval) -> PickyHubDashboardSessionInput {
        PickyHubDashboardSessionInput(
            id: id, title: id, status: status, hasPendingQuestion: question,
            updatedAt: Date(timeIntervalSince1970: updated)
        )
    }

    private func dreamingState(changes kinds: [String]) -> PickyMemoryDreamingState {
        let changes = kinds.enumerated().map { index, kind in
            PickyMemoryDreamChange(
                id: "c\(index)", kind: kind, principle: "p", title: "t", reason: "r", evidence: "e",
                removes: [], adds: [], stale: false
            )
        }
        let proposal = changes.isEmpty ? nil : PickyMemoryDreamProposal(
            id: "proposal", createdAt: "2026-10-20T00:00:00Z", sessionsReviewed: 1, memoriesReviewed: 1, changes: changes
        )
        return PickyMemoryDreamingState(
            available: true, enabled: true, running: nil, lastRun: nil, proposal: proposal, undo: nil, lastUndo: nil
        )
    }

    private func record(_ id: String, _ created: String) -> PickyHubPickleRecord {
        PickyHubPickleRecord(
            id: id, title: id, project: "p", cwd: nil, createdAt: date(created), lastActivityAt: date(created),
            followUpCount: 0, delegationCount: 0, reviewCount: 0, category: .fix
        )
    }

    private func date(_ string: String) -> Date {
        ISO8601DateFormatter().date(from: string)!
    }
}

/// A Cron store under a temporary home, read with the production reader.
private struct CronScratch {
    let root: URL
    let agentDir: URL
    let existingFolder: String

    init() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-dashboard-\(UUID().uuidString)", isDirectory: true)
        agentDir = root.appendingPathComponent("home/.pi/agent", isDirectory: true)
        let work = root.appendingPathComponent("work", isDirectory: true)
        try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        existingFolder = work.path
    }

    func reader() -> PickyCronJobReader {
        PickyCronJobReader(
            preferences: PickyPiInstallationPreferences(codingAgentDir: agentDir.path),
            homeURL: root.appendingPathComponent("home"),
            environment: [:]
        )
    }

    func job(_ id: String, cwd: String, schedule: String = "0 9 * * *", enabled: Bool = true, runAt: String? = nil,
             promptFile: String? = nil) -> String {
        let when = runAt.map { #""runAt":"\#($0)""# } ?? #""schedule":"\#(schedule)""#
        let prompt = promptFile.map { #","promptFile":"\#($0)""# } ?? ""
        return #"{"id":"\#(id)","name":"\#(id)","enabled":\#(enabled),"kind":"cron",\#(when),"cwd":"\#(cwd)"\#(prompt)}"#
    }

    /// Writes a prompt under the cron folder, where the reader is allowed to open it, and returns its path.
    func prompt(_ id: String, text: String) throws -> String {
        let url = agentDir.appendingPathComponent("cron/prompts/\(id).md")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: url)
        return url.path
    }

    func write(jobs: [String]) throws {
        let url = agentDir.appendingPathComponent("cron/jobs.json")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"version":1,"jobs":[\#(jobs.joined(separator: ","))]}"#.utf8).write(to: url)
    }
}
