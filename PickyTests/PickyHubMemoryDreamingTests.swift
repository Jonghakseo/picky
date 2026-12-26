//
//  PickyHubMemoryDreamingTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubMemoryDreamingTests {
    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name }))
    }

    @Test func cleanupWireMessagesMatchTheSharedFixtures() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let envelope = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-dreaming-state.event.json"))
        guard case .memoryDreamingState(let event) = envelope.event else { Issue.record("memoryDreamingState did not decode"); return }
        let proposal = try #require(event.state.proposal)
        #expect(event.commandId == "cmd-get-memory-dreaming")
        #expect(proposal.changes.map(\.changeKind) == [.merge, .add, .move])
        #expect(proposal.changes.map(\.stale) == [true, false, false])
        // The user locked the third suggestion's memory after it was made: it cannot be applied until unlocked.
        #expect(proposal.changes.map(\.lockedKind) == [nil, nil, .move])
        #expect(proposal.changes.map(\.isApplicable) == [false, true, false])
        #expect(proposal.changes.map(\.lockToOffer) == [.edit, nil, .move])
        #expect(event.state.lastRun?.lockedOutCount == 1)
        #expect(event.state.rules?.map(\.origin) == ["Product 작업 경로 규칙의 프로젝트 범위 지정", nil])
        #expect(proposal.changes.first?.removes.count == 2)
        #expect(event.state.undo?.source == "auto")
        #expect(event.state.pendingCompactions == 2)
        #expect(event.state.paused == false)
        #expect(event.state.runs?.map(\.trigger) == ["deadline", "quiet"])
        #expect(event.state.runs?.first?.dropped == PickyMemoryDreamDropped(compactions: 1, archives: 4))
        #expect(event.state.droppedSinceLastRun?.total == 2)
        #expect(event.state.schedule == PickyMemoryDreamSchedule(waitingFor: "review", notBefore: nil, runBy: "2026-10-19T03:24:02.000Z"))

        for name in [
            "apply-memory-dreaming-proposal.request.json", "set-memory-dreaming-enabled.request.json", "undo-memory-dreaming.request.json",
            "add-memory-dreaming-rule.request.json", "update-memory-dreaming-rule.request.json", "remove-memory-dreaming-rule.request.json",
        ] {
            let data = try fixture(name)
            let command = try decoder.decode(PickyCommandEnvelope.self, from: data)
            let reencoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as? NSDictionary
            #expect(reencoded == (try JSONSerialization.jsonObject(with: data) as? NSDictionary), "\(name) must round-trip unchanged")
        }
    }

    @Test func stateFromADaemonWithoutTheScheduleFieldsStillDecodes() throws {
        var object = try #require(JSONSerialization.jsonObject(with: fixture("memory-dreaming-state.event.json")) as? [String: Any])
        var state = try #require(object["state"] as? [String: Any])
        for key in ["runs", "droppedSinceLastRun", "schedule"] { #expect(state.removeValue(forKey: key) != nil) }
        object["state"] = state
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: object))
        guard case .memoryDreamingState(let event) = envelope.event else { Issue.record("memoryDreamingState did not decode"); return }
        #expect(event.state.proposal?.changes.count == 3)
        #expect(PickyMemoryDreamingScheduleLine.of(event.state) == nil)
    }

    @Test func scheduleLineSaysWhenItRunsAtTheLatestWhatItWaitsForAndWhatWasLeftOut() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let runBy = "2026-12-25T03:46:00.000Z"
            let notBefore = "2026-12-24T09:36:00.000Z"
            let latest = "다음 정리는 늦어도 \(PickyMemoryDreamingStatus.displayDate(runBy))까지 시작해요"
            func line(_ waitingFor: String, dropped: Int = 0) -> PickyMemoryDreamingScheduleLine? {
                var state = PickyMemoryDreamingState(available: true, enabled: true, running: nil, lastRun: nil, proposal: nil, undo: nil, lastUndo: nil)
                state.schedule = PickyMemoryDreamSchedule(waitingFor: waitingFor, notBefore: waitingFor == "interval" ? notBefore : nil, runBy: waitingFor == "conversations" ? nil : runBy)
                state.droppedSinceLastRun = PickyMemoryDreamDropped(compactions: dropped, archives: 0)
                return .of(state)
            }
            #expect(line("quiet") == .init(title: latest, detail: "작업 중인 피클이 없고 30분 동안 조용하면 그 전에 시작해요"))
            #expect(line("interval") == .init(title: latest, detail: "\(PickyMemoryDreamingStatus.displayDate(notBefore)) 이후 조용해지면 그 전에 시작해요"))
            #expect(line("review") == .init(title: latest, detail: "제안을 검토하면 그 전에 시작할 수 있어요"))
            #expect(line("retry") == .init(title: latest, detail: "연속으로 실패해서 하루에 한 번만 다시 시도해요"))
            #expect(line("conversations") == .init(title: "새로 정리할 대화가 없어요", detail: nil))
            #expect(line("nextCheck", dropped: 3) == .init(title: "10분 안에 정리를 시작해요", detail: "지난 정리 뒤 밀린 대화가 많아 3개는 정리에 넣지 못했어요"))
            // A reason this app does not know still leaves the deadline.
            #expect(line("somethingNew") == .init(title: latest, detail: nil))
        }
    }

    @Test func anOpenReviewKeepsToItsSuggestionsWhenACleanupAddsMore() throws {
        func change(_ id: String, stale: Bool = false) -> PickyMemoryDreamChange {
            PickyMemoryDreamChange(id: id, kind: "add", principle: "new", title: id, reason: "", evidence: "", removes: [], adds: [], stale: stale)
        }
        func proposal(_ id: String, _ changes: [PickyMemoryDreamChange]) -> PickyMemoryDreamProposal {
            PickyMemoryDreamProposal(id: id, createdAt: "2026-12-24T03:36:00.000Z", sessionsReviewed: 1, memoriesReviewed: 1, changes: changes)
        }
        func state(_ live: PickyMemoryDreamProposal?, running: Bool = false) -> PickyMemoryDreamingState {
            PickyMemoryDreamingState(available: true, enabled: true, running: running ? PickyMemoryDreamRunning(startedAt: "", sessionCount: 1) : nil, lastRun: nil, proposal: live, undo: nil, lastUndo: nil)
        }
        let opened = proposal("opened", [change("a"), change("replaced")])

        // The cleanup replaced one suggestion and added another; a memory of the first changed.
        let merged = PickyMemoryDreamReview.of(opened, in: state(proposal("merged", [change("a", stale: true), change("new"), change("replacement")])))
        #expect(merged == PickyMemoryDreamReview(changes: [change("a", stale: true)], newCount: 2, isCleanupRunning: false))

        let during = PickyMemoryDreamReview.of(opened, in: state(opened, running: true))
        #expect(during == PickyMemoryDreamReview(changes: opened.changes, newCount: 0, isCleanupRunning: true))
        #expect(PickyMemoryDreamingStatus.of(state(opened, running: true)) == .running(conversations: 1, suggestions: 2))
    }

    @Test func statusLineFollowsTheCleanupState() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        guard case .memoryDreamingState(let event) = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-dreaming-state.event.json")).event else {
            Issue.record("fixture did not decode"); return
        }
        let pending = PickyMemoryDreamingStatus.of(event.state)
        let summary = "\(L10n.t("hub.memory.dreaming.kind.merge")) 1 · \(L10n.t("hub.memory.dreaming.kind.add")) 1 · \(L10n.t("hub.memory.dreaming.kind.move")) 1"
        #expect(pending == .pending(count: 3, summary: summary))

        let afterReview = Self.state(from: event.state, proposal: nil)
        guard case .undoable = PickyMemoryDreamingStatus.of(afterReview) else { Issue.record("an undoable batch must offer undo"); return }

        let failed = Self.state(from: event.state, proposal: nil, undo: nil, lastRun: PickyMemoryDreamLastRun(
            finishedAt: "2026-10-18T03:14:02.000Z", outcome: "failed", sessionsReviewed: 0, memoriesReviewed: 3, autoAppliedCount: 0, proposedCount: 0, errorMessage: "model offline"
        ))
        let failedAt = PickyMemoryDreamingStatus.displayDate("2026-10-18T03:14:02.000Z")
        #expect(PickyMemoryDreamingStatus.of(failed) == .failed(text: L10n.t("hub.memory.dreaming.status.failed", failedAt, "model offline")))

        // A run that failed after an applied batch is the news; the batch stays undoable but must not hide it.
        let earlierBatch = PickyMemoryDreamUndo(backupId: "b0", appliedAt: "2026-10-18T01:20:32.961Z", changeCount: 1, source: "auto")
        let failedAfterBatch = Self.state(from: event.state, proposal: nil, undo: earlierBatch, lastRun: failed.lastRun)
        #expect(PickyMemoryDreamingStatus.of(failedAfterBatch) == .failed(text: L10n.t("hub.memory.dreaming.status.failed", failedAt, "model offline")))
    }

    @Test func applyingReportsChangesTheDaemonSkippedAndReloadsMemories() async throws {
        let client = FakePickyAgentClient()
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        guard case .memoryDreamingState(let fixtureEvent) = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-dreaming-state.event.json")).event else {
            Issue.record("fixture did not decode"); return
        }
        let proposal = try #require(fixtureEvent.state.proposal)
        // The daemon applied one of the two selected changes: the other's memory changed meanwhile.
        let applied = Self.state(from: fixtureEvent.state, proposal: nil, undo: PickyMemoryDreamUndo(backupId: "b1", appliedAt: "2026-10-18T03:20:00.000Z", changeCount: 1, source: "review"))
        client.beforeSend = { command in
            guard command.type == .applyMemoryDreamingProposal else { return }
            let event = PickyMemoryDreamingStateEvent(commandId: command.id, ok: true, errorMessage: nil, state: applied)
            client.emit(.protocolEvent(PickyEventEnvelope(id: "event-\(command.id)", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: .memoryDreamingState(event))))
        }
        let model = PickyHubMemoryDreamingViewModel(client: client, state: fixtureEvent.state)
        var reloads = 0
        model.onMemoriesChanged = { reloads += 1 }

        let closed = await model.apply(proposal, changeIDs: ["change-merge", "change-add"])

        #expect(closed)
        #expect(reloads == 1)
        #expect(model.state?.proposal == nil)
        #expect(model.feedback == .init(message: L10n.t("hub.memory.dreaming.feedback.notApplied", 1), isError: false))
        let sent = try #require(client.sentCommands.last)
        #expect(sent.proposalId == proposal.id)
        #expect(sent.changeIds == ["change-merge", "change-add"])

        // Nothing applies the next time: the batch still offered for undo is the earlier one and must not be counted.
        _ = await model.apply(proposal, changeIDs: ["change-add"])
        #expect(model.feedback == .init(message: L10n.t("hub.memory.dreaming.feedback.notApplied", 1), isError: false))
    }

    @Test func lockingFromTheReviewKeepsTheMemorysOtherLocksAndFeedbackBecomesARule() async throws {
        let client = FakePickyAgentClient()
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        guard case .memoryDreamingState(let fixtureEvent) = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-dreaming-state.event.json")).event else {
            Issue.record("fixture did not decode"); return
        }
        let move = try #require(fixtureEvent.state.proposal?.changes.last)
        var memory = try #require(move.removes.first)
        // The list knows the memory already has a delete lock; the stored suggestion does not.
        memory.locks = PickyMemoryLocks(delete: true)
        let saved = PickyMemoryDreamRule(id: "rule-new", text: "경로 규칙은 공통에 둬요.", createdAt: "2026-10-18T03:30:00.000Z", origin: move.title)
        var withRule = fixtureEvent.state
        withRule.rules = (fixtureEvent.state.rules ?? []) + [saved]
        client.beforeSend = { command in
            let event: PickyEvent
            switch command.type {
            case .setMemoryLocks:
                event = .memoryOperationCompleted(PickyMemoryOperationCompletedEvent(commandId: command.id, operation: .lock, ok: true, errorCode: nil, errorMessage: nil, memory: nil))
            case .getMemoryDreaming:
                event = .memoryDreamingState(PickyMemoryDreamingStateEvent(commandId: command.id, ok: true, errorMessage: nil, state: fixtureEvent.state))
            case .addMemoryDreamingRule:
                event = .memoryDreamingState(PickyMemoryDreamingStateEvent(commandId: command.id, ok: true, errorMessage: nil, state: withRule))
            default: return
            }
            client.emit(.protocolEvent(PickyEventEnvelope(id: "event-\(command.id)", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)))
        }
        let model = PickyHubMemoryDreamingViewModel(client: client, state: fixtureEvent.state)
        let listed = memory
        model.currentEntry = { $0 == listed.memoryId ? listed : nil }
        var reloads = 0
        model.onMemoriesChanged = { reloads += 1 }

        await model.setLock(.move, for: move, to: true)

        let lock = try #require(client.sentCommands.first { $0.type == .setMemoryLocks })
        #expect(lock.memoryId == memory.memoryId)
        #expect(lock.locks == PickyMemoryLocks(move: true, edit: false, delete: true))
        #expect(reloads == 1)
        #expect(client.sentCommands.last?.type == .getMemoryDreaming)
        #expect(model.feedback == nil)

        let rule = await model.addRule("경로 규칙은 공통에 둬요.", origin: move.title)

        #expect(rule == saved)
        let sent = try #require(client.sentCommands.last)
        #expect(sent.type == .addMemoryDreamingRule)
        #expect(sent.text == "경로 규칙은 공통에 둬요.")
        #expect(sent.title == move.title)
    }

    private static func state(
        from base: PickyMemoryDreamingState,
        proposal: PickyMemoryDreamProposal?,
        undo: PickyMemoryDreamUndo? = PickyMemoryDreamUndo(backupId: "b1", appliedAt: "2026-10-18T03:20:00.000Z", changeCount: 2, source: "review"),
        lastRun: PickyMemoryDreamLastRun? = nil
    ) -> PickyMemoryDreamingState {
        PickyMemoryDreamingState(available: base.available, enabled: base.enabled, running: nil, lastRun: lastRun ?? base.lastRun, proposal: proposal, undo: undo, lastUndo: nil)
    }
}
