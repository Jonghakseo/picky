//
//  PickyInboxProtocolContractTests.swift
//  PickyTests
//
//  The inbox messages are defined in agentd/src/host/inbox-protocol.ts and agentd/src/domain/inbox.ts and pinned by one
//  fixture per message in contracts/inbox-protocol/. This is the Swift half: the bytes the app sends match the
//  fixtures, and the events the Host sends decode. The context packet carries the item the user is answering.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "get-inbox-item.command.json",
    "mark-inbox-item-opened.command.json",
    "remove-inbox-item.command.json",
    "reschedule-inbox-item-now.command.json",
    "reschedule-inbox-item.command.json",
    "set-inbox-item-done.command.json",
]
private let eventFixtures = [
    "inbox-command-result.event.json",
    "inbox-item-arrived-remote.event.json",
    "inbox-item-arrived.event.json",
    "inbox-snapshot.event.json",
]

struct PickyInboxProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/inbox-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decodeEvent(_ name: String) throws -> PickyInboxEvent {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData(name))
        guard case .inbox(let event) = envelope.event else { throw Failure.notAnInboxEvent(name) }
        return event
    }

    private enum Failure: Error { case notAnInboxEvent(String) }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot slip past the app.
    @Test func everyFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/inbox-protocol").map(\.lastPathComponent)
        #expect(names == (commandFixtures + eventFixtures).sorted())
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let deliverAt = try #require(ISO8601DateFormatter().date(from: "2026-11-04T06:30:00Z"))
        let built: [String: PickyCommandEnvelope] = [
            "get-inbox-item.command.json": .getInboxItem("inbox-1", id: "inbox-cmd-get-001"),
            "mark-inbox-item-opened.command.json": .markInboxItemOpened("inbox-1", id: "inbox-cmd-opened-001"),
            "set-inbox-item-done.command.json": .setInboxItemDone("inbox-1", done: true, id: "inbox-cmd-done-001"),
            "reschedule-inbox-item.command.json": .rescheduleInboxItem("inbox-2", deliverAt: deliverAt, id: "inbox-cmd-reschedule-001"),
            "reschedule-inbox-item-now.command.json": .receiveInboxItemNow("inbox-2", id: "inbox-cmd-now-001"),
            "remove-inbox-item.command.json": .removeInboxItem("inbox-3", id: "inbox-cmd-remove-001"),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func aSnapshotCarriesTheFixtureValues() throws {
        guard case .snapshot(let snapshot) = try decodeEvent("inbox-snapshot.event.json") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.revision == 7)
        #expect(snapshot.items.map(\.id) == ["inbox-2", "inbox-1", "inbox-3"])
        #expect(snapshot.items.map(\.state) == [.scheduled, .new, .done])
        #expect(snapshot.usage == PickyInboxUsage(items: 3, maxItems: 2000, attachmentBytes: 49_152, maxAttachmentBytes: 2_147_483_648))

        let scheduled = snapshot.items[0]
        #expect(scheduled.source == PickyInboxSource(kind: .pickle, label: "결제 모듈 리팩터", sessionId: "session-abc"))
        #expect(scheduled.deliverAt != nil && scheduled.deliveredAt == nil)

        let arrived = snapshot.items[1]
        #expect(arrived.source.kind == .main)
        #expect(arrived.attachmentCount == 1)
        #expect(arrived.updates == 3)
        #expect(arrived.topic == "3f1c9a0b7d2e4c51")
        #expect(arrived.deliveredAt != nil && arrived.openedAt == nil)

        let handled = snapshot.items[2]
        #expect(handled.source == PickyInboxSource(kind: .cli, label: "deploy-bot"))
        #expect(handled.doneAt != nil)
        #expect(handled.topic == nil)
    }

    @Test func anArrivalCarriesTheItem() throws {
        guard case .arrived(let item) = try decodeEvent("inbox-item-arrived.event.json") else { Issue.record("not an arrival"); return }
        #expect(item.id == "inbox-1")
        #expect(item.state == .new)
        #expect(item.source == PickyInboxSource(kind: .task, label: "가격 조사", taskId: "task-9"))
    }

    /// An item the user put in from the phone (the gateway's `inbox.add`) says so on the Mac, under the device's name, and has
    /// no conversation to go back to.
    @Test func anItemFromAPhoneShowsItCameFromRemoteAccess() throws {
        guard case .arrived(let item) = try decodeEvent("inbox-item-arrived-remote.event.json") else { Issue.record("not an arrival"); return }
        #expect(item.source == PickyInboxSource(kind: .remote, label: "Galaxy Fold"))
        let label = PickyHubInboxPresentation.sourceLabel(item.source, mainAgentName: "Picky")
        #expect(label == "\(L10n.t("hub.inbox.source.remote")) · Galaxy Fold")
        #expect(label != "Galaxy Fold", "the kind is named, not only the device")
        #expect(PickyHubInboxPresentation.openTitleKey(.remote) == nil)
        // Phones of any make and computer browsers alike: not a phone picture.
        #expect(PickyHubInboxPresentation.sourceSymbol(.remote) == "antenna.radiowaves.left.and.right")
        #expect(PickyHubInboxContinuation.route(for: item.source) { _ in true } == .main)
    }

    @Test func aCommandResultCarriesTheFullItem() throws {
        guard case .commandResult(let result) = try decodeEvent("inbox-command-result.event.json") else { Issue.record("not a result"); return }
        #expect(result.commandId == "inbox-cmd-get-001")
        #expect(result.items == nil)
        let item = try #require(result.item)
        #expect(item.id == "inbox-1")
        #expect(item.summary.state == .pending)
        #expect(item.summary.source == PickyInboxSource(kind: .cron, label: "weekly-deps", cronJobId: "cron-4"))
        #expect(item.body.hasPrefix("배포가 끝났다면"))
        #expect(item.attachments.map(\.name) == ["deps-weekly.csv"])
        #expect(item.attachments.first?.size == 12_288)
    }

    // MARK: - Context packet

    private func packet(inboxItem: PickyInboxItemReference?) -> PickyContextPacket {
        PickyContextPacket(
            id: "context-1", source: "text", capturedAt: Date(timeIntervalSince1970: 0), transcript: "배포 끝났어", selectedText: nil,
            cwd: nil, activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: [], inboxItem: inboxItem
        )
    }

    @Test func aContextPacketCarriesTheInboxItemAsIdAndTitle() throws {
        let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(packet(inboxItem: PickyInboxItemReference(id: "inbox-1", title: "PR #812 배포 후 팔로업")))
        let json = try object(encoded)
        #expect(json["inboxItem"] as? NSDictionary == ["id": "inbox-1", "title": "PR #812 배포 후 팔로업"])
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyContextPacket.self, from: encoded)
        #expect(decoded.inboxItem == PickyInboxItemReference(id: "inbox-1", title: "PR #812 배포 후 팔로업"))
    }

    @Test func aContextPacketWithoutAnInboxItemStillDecodesAndOmitsTheKey() throws {
        let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(packet(inboxItem: nil))
        #expect(try object(encoded)["inboxItem"] == nil)
        #expect(try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyContextPacket.self, from: encoded).inboxItem == nil)
    }

    @Test func aLongTitleIsCutToTheHostsLimit() {
        let reference = PickyInboxItemReference(id: "inbox-1", title: String(repeating: "가", count: 300))
        #expect(reference.title.count == PickyInboxItemReference.maxTitleLength)
    }
}
