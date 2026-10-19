//
//  PickyHubMemoryTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubMemoryTests {
    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name }))
    }

    @Test func memoryWireMessagesMatchTheSharedFixtures() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let list = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-list.event.json"))
        guard case .memoryList(let result) = list.event else { Issue.record("memoryList did not decode"); return }
        let snapshot = try #require(result.snapshot)
        #expect(snapshot.entries.map(\.memoryId) == ["8b1d0e2f6a93", "3f2a9c1b7d4e"])
        #expect(snapshot.entries.map(\.tier) == [.profile, .log])
        #expect(snapshot.entries.first?.projectId == nil)
        #expect(snapshot.projects == [PickyMemoryProject(projectId: "github-com-jonghakseo-picky", displayName: "jonghakseo-picky")])
        #expect(snapshot.readErrors == ["projects/local-0a7e4b7f/general.md"])

        let failed = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-operation-failed.event.json"))
        guard case .memoryOperationCompleted(let failure) = failed.event else { Issue.record("failure did not decode"); return }
        #expect(failure.ok == false)
        #expect(failure.code == .duplicateTitle)

        let completed = try decoder.decode(PickyEventEnvelope.self, from: fixture("memory-operation-completed.event.json"))
        guard case .memoryOperationCompleted(let success) = completed.event else { Issue.record("success did not decode"); return }
        #expect(success.memory?.title == "대답과 보고는 한국어 문장으로")

        for name in ["save-memory.request.json", "delete-memory.request.json", "list-memories.request.json"] {
            let data = try fixture(name)
            let command = try decoder.decode(PickyCommandEnvelope.self, from: data)
            let reencoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as? NSDictionary
            #expect(reencoded == (try JSONSerialization.jsonObject(with: data) as? NSDictionary), "\(name) must round-trip unchanged")
        }
    }

    @Test func listGroupsSharedFirstAndOrdersByRecallPriority() {
        let snapshot = Self.snapshot(entries: [
            Self.entry("p-note", .project, "beta", "노트", tier: .note),
            Self.entry("u-log", .user, nil, "기록 하나", tier: .log),
            Self.entry("a-core", .project, "alpha", "알파 핵심", tier: .profile),
            Self.entry("u-core", .user, nil, "공통 핵심", content: "커밋 규칙", tier: .profile),
            Self.entry("p-core", .project, "beta", "베타 핵심", tier: .profile),
            Self.entry("u-core-2", .user, nil, "두 번째 공통 핵심", tier: .profile),
        ])

        let all = PickyMemoryPresentation.groups(snapshot: snapshot, query: "", scope: .all, tier: nil)
        #expect(all.map(\.id) == ["user", "project:alpha", "project:beta"])
        #expect(all[0].entries.map(\.memoryId) == ["u-core", "u-core-2", "u-log"])
        #expect(all[2].entries.map(\.memoryId) == ["p-core", "p-note"])

        #expect(PickyMemoryPresentation.groups(snapshot: snapshot, query: "", scope: .project("beta"), tier: nil).flatMap(\.entries).map(\.memoryId) == ["p-core", "p-note"])
        #expect(PickyMemoryPresentation.groups(snapshot: snapshot, query: "", scope: .all, tier: .profile).flatMap(\.entries).map(\.memoryId) == ["u-core", "u-core-2", "a-core", "p-core"])
        // Every word must match somewhere in the title, content, or topic.
        #expect(PickyMemoryPresentation.groups(snapshot: snapshot, query: "공통 커밋", scope: .all, tier: nil).flatMap(\.entries).map(\.memoryId) == ["u-core"])
        #expect(PickyMemoryPresentation.groups(snapshot: snapshot, query: "없는 단어", scope: .all, tier: nil).isEmpty)
    }

    @Test func editingRequiresMemoryLayerZeroSixOrLater() {
        #expect(PickyMemoryLayerAvailability.of(isInstalled: false, installedVersion: nil) == .notInstalled)
        #expect(PickyMemoryLayerAvailability.of(isInstalled: true, installedVersion: "0.5.2") == .outdated(installed: "0.5.2"))
        #expect(PickyMemoryLayerAvailability.of(isInstalled: true, installedVersion: "0.6.0") == .ready)
        #expect(PickyMemoryLayerAvailability.of(isInstalled: true, installedVersion: "0.10.1") == .ready)
        #expect(PickyMemoryLayerAvailability.of(isInstalled: true, installedVersion: nil) == .ready)
    }

    @Test func rejectedSaveKeepsTheEditorErrorAndDeleteRefreshesTheList() async throws {
        let client = FakePickyAgentClient()
        let kept = Self.entry("keep", .user, nil, "남길 메모리")
        let removed = Self.entry("gone", .user, nil, "지울 메모리")
        var listed = [kept, removed]
        client.beforeSend = { command in
            let event: PickyEvent
            switch command.type {
            case .listMemories:
                event = .memoryList(PickyMemoryListEvent(commandId: command.id, ok: true, errorMessage: nil, snapshot: Self.snapshot(entries: listed)))
            case .saveMemory:
                event = .memoryOperationCompleted(PickyMemoryOperationCompletedEvent(commandId: command.id, operation: .save, ok: false, errorCode: "duplicateTitle", errorMessage: "duplicate", memory: nil))
            case .deleteMemory:
                listed.removeAll { $0.memoryId == command.memoryId }
                event = .memoryOperationCompleted(PickyMemoryOperationCompletedEvent(commandId: command.id, operation: .delete, ok: true, errorCode: nil, errorMessage: nil, memory: nil))
            default:
                return
            }
            client.emit(.protocolEvent(PickyEventEnvelope(id: "event-\(command.id)", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)))
        }
        let model = PickyHubMemoryViewModel(client: client)
        await model.refresh()
        #expect(model.snapshot?.entries.map(\.memoryId) == ["keep", "gone"])

        let draft = PickyMemoryDraft(scope: .user, projectId: nil, topic: "general", title: "남길 메모리", content: "본문", tier: .profile)
        let error = await model.save(draft, replacing: nil)
        #expect(error == L10n.t("hub.memory.error.duplicateTitle"))
        #expect(model.feedback == nil)

        await model.delete(removed)
        #expect(model.snapshot?.entries.map(\.memoryId) == ["keep"])
        #expect(model.feedback == PickyHubMemoryViewModel.Feedback(message: L10n.t("hub.memory.feedback.deleted", "지울 메모리"), isError: false))
        #expect(client.sentCommands.map(\.type) == [.listMemories, .saveMemory, .deleteMemory, .listMemories])
        #expect(client.sentCommands[1].memoryDraft == draft)
        #expect(client.sentCommands[2].memoryId == "gone")
    }

    private static func entry(
        _ id: String,
        _ scope: PickyMemoryScope,
        _ projectID: String?,
        _ title: String,
        content: String = "본문",
        tier: PickyMemoryTier = .profile
    ) -> PickyMemoryEntry {
        PickyMemoryEntry(memoryId: id, scope: scope, projectId: projectID, topic: "general", title: title, content: content, tier: tier)
    }

    private static func snapshot(entries: [PickyMemoryEntry]) -> PickyMemorySnapshot {
        let projectIDs = Set(entries.compactMap(\.projectId)).sorted()
        return PickyMemorySnapshot(
            baseDir: "/tmp/memory",
            entries: entries,
            projects: projectIDs.reversed().map { PickyMemoryProject(projectId: $0, displayName: $0) },
            readErrors: []
        )
    }
}
