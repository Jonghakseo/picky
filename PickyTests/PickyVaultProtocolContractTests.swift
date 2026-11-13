//
//  PickyVaultProtocolContractTests.swift
//  PickyTests
//
//  The Vault messages are defined in agentd/src/host/vault-protocol.ts and pinned by one fixture per message in contracts/vault/
//  (docs/vault-implementation.md 7.1). This is the Swift half: the bytes the app sends match the fixtures, the events the Host
//  sends decode, and a Host that is newer than the app does not break the whole snapshot.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "complete-vault-value-request-missing.command.json",
    "complete-vault-value-request.command.json",
    "create-vault-item-defaults.command.json",
    "create-vault-item.command.json",
    "list-vault-uses.command.json",
    "remove-vault-item.command.json",
    "resolve-vault-notice.command.json",
    "revoke-vault-grant.command.json",
    "update-vault-item-target.command.json",
    "update-vault-item.command.json",
]
private let eventFixtures = [
    "vault-command-result-item.event.json",
    "vault-command-result-uses.event.json",
    "vault-snapshot-empty.event.json",
    "vault-snapshot.event.json",
    "vault-value-requested.event.json",
]

@MainActor
struct PickyVaultProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/vault").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decodeEvent(_ name: String) throws -> PickyVaultEvent {
        try decodeEvent(data: fixtureData(name), label: name)
    }

    private func decodeEvent(data: Data, label: String) throws -> PickyVaultEvent {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
        guard case .vault(let event) = envelope.event else { throw Failure.notAVaultEvent(label) }
        return event
    }

    private enum Failure: Error { case notAVaultEvent(String) }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot slip past the app.
    @Test func everyFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/vault").map(\.lastPathComponent)
        #expect(names == (commandFixtures + eventFixtures).sorted())
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let sentry = "6f1d2c1e-8f0a-4c55-9a53-1b2f7a1c9e01"
        let built: [String: PickyCommandEnvelope] = [
            "create-vault-item.command.json": .createVaultItem(
                PickyVaultItemDraft(
                    id: sentry, name: "Sentry API",
                    target: PickyVaultTarget(hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer ", methods: ["GET"], pathPrefixes: ["/api/0/"]),
                    approval: .ask, askTimeoutSeconds: 30
                ),
                id: "vault-cmd-create-001"
            ),
            "create-vault-item-defaults.command.json": .createVaultItem(
                PickyVaultItemDraft(
                    id: "0b9a7d4e-2f61-4e0e-8a3c-5c2d9e4f7a02", name: "Linear API",
                    target: PickyVaultTarget(hosts: ["api.linear.app"], header: "Authorization", prefix: "")
                ),
                id: "vault-cmd-create-002"
            ),
            "update-vault-item.command.json": .updateVaultItem(
                sentry,
                patch: PickyVaultItemPatch(enabled: false, approval: .notify, notifySeconds: 10, askTimeout: .clear),
                id: "vault-cmd-update-001"
            ),
            "update-vault-item-target.command.json": .updateVaultItem(
                sentry,
                patch: PickyVaultItemPatch(
                    name: "Sentry",
                    target: PickyVaultTarget(hosts: ["sentry.io", "us.sentry.io"], header: "Authorization", prefix: "Bearer "),
                    subject: .main
                ),
                id: "vault-cmd-update-002"
            ),
            "remove-vault-item.command.json": .removeVaultItem(sentry, id: "vault-cmd-remove-001"),
            "list-vault-uses.command.json": .listVaultUses(itemId: sentry, limit: 50, id: "vault-cmd-uses-001"),
            "revoke-vault-grant.command.json": .revokeVaultGrant(itemId: sentry, sessionId: "session-42", id: "vault-cmd-revoke-001"),
            "resolve-vault-notice.command.json": .resolveVaultNotice("notice-3", action: .cancel, id: "vault-cmd-notice-001"),
            "complete-vault-value-request.command.json": .completeVaultValueRequest("vault-value-9", value: "fixture-not-a-real-token", id: "vault-cmd-value-001"),
            "complete-vault-value-request-missing.command.json": .failVaultValueRequest("vault-value-10", errorCode: "vaultValueMissing", id: "vault-cmd-value-002"),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func theUseNowAnswerIsTheOtherNoticeAction() throws {
        let command = PickyCommandEnvelope.resolveVaultNotice("notice-3", action: .useNow, id: "vault-cmd-notice-002")
        let json = try object(JSONEncoder.pickyAgentProtocolEncoder().encode(command))
        #expect(json["action"] as? String == "useNow")
        #expect(json["noticeId"] as? String == "notice-3")
    }

    @Test func aSnapshotCarriesTheFixtureValues() throws {
        guard case .snapshot(let snapshot) = try decodeEvent("vault-snapshot.event.json") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.revision == 12)
        #expect(snapshot.items.map(\.name) == ["Sentry API", "Linear API"])

        let sentry = snapshot.items[0]
        #expect(sentry.kind == .token)
        #expect(sentry.target == PickyVaultTarget(hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer ", methods: ["GET"], pathPrefixes: ["/api/0/"]))
        #expect(sentry.enabled && sentry.subject == .both && sentry.approval == .ask)
        #expect(sentry.notifySeconds == 5 && sentry.askTimeoutSeconds == 30)
        #expect(sentry.lastUsedAt != nil)

        let linear = snapshot.items[1]
        #expect(!linear.enabled && linear.subject == .pickle && linear.approval == .notify)
        #expect(linear.target.prefix == "" && linear.target.methods == nil && linear.target.pathPrefixes == nil)
        #expect(linear.askTimeoutSeconds == nil && linear.lastUsedAt == nil)

        let grant = try #require(snapshot.grants.first)
        #expect(grant.itemId == sentry.id && grant.sessionId == "session-42" && grant.sessionLabel == "릴리즈 준비")

        let notice = try #require(snapshot.notices.first)
        #expect(notice.id == "notice-3" && notice.itemName == "Linear API" && notice.target == "POST api.linear.app/graphql")
        #expect(notice.requester == PickyVaultRequester(kind: .pickle, sessionId: "session-42", label: "릴리즈 준비"))
        #expect(notice.firesAt.timeIntervalSince(notice.startedAt) == 5)
    }

    @Test func anEmptySnapshotDecodes() throws {
        guard case .snapshot(let snapshot) = try decodeEvent("vault-snapshot-empty.event.json") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.revision == 0 && snapshot.items.isEmpty && snapshot.grants.isEmpty && snapshot.notices.isEmpty)
    }

    @Test func aCommandResultCarriesTheItemOrTheUses() throws {
        guard case .commandResult(let created) = try decodeEvent("vault-command-result-item.event.json") else { Issue.record("not a result"); return }
        #expect(created.commandId == "vault-cmd-create-001")
        #expect(created.item?.name == "Sentry API" && created.uses == nil)

        guard case .commandResult(let listed) = try decodeEvent("vault-command-result-uses.event.json") else { Issue.record("not a result"); return }
        #expect(listed.item == nil)
        let uses = try #require(listed.uses)
        #expect(uses.map(\.id) == [7, 6])
        #expect(uses[0].requester.kind == .pickle && uses[0].approval == .asked && uses[0].outcome == .used && uses[0].detail == nil)
        #expect(uses[1].requester.kind == .main && uses[1].outcome == .refused && uses[1].detail == "vaultTargetNotAllowed")
    }

    @Test func aValueRequestNamesTheItemAndTheField() throws {
        guard case .valueRequested(let request) = try decodeEvent("vault-value-requested.event.json") else { Issue.record("not a value request"); return }
        #expect(request == PickyVaultValueRequest(requestId: "vault-value-9", itemId: "6f1d2c1e-8f0a-4c55-9a53-1b2f7a1c9e01", field: "token"))
    }

    /// A newer Host may add a kind of item or a way of approving; the list the user sees must still load.
    @Test func valuesThisAppDoesNotKnowDoNotBreakTheSnapshot() throws {
        let json = """
        {"id":"e","protocolVersion":"2026-08-25","timestamp":"2026-11-13T02:00:01.000Z","type":"vaultSnapshot","revision":1,
         "items":[
           {"id":"a","name":"Known","kind":"token","target":{"hosts":["a.example"],"header":"Authorization","prefix":""},"enabled":true,"subject":"both","approval":"ask","notifySeconds":5,"createdAt":"2026-11-13T01:00:00.000Z","updatedAt":"2026-11-13T01:00:00.000Z"},
           {"id":"b","name":"Newer","kind":"login","target":{"hosts":["b.example"],"header":"Authorization","prefix":""},"enabled":true,"subject":"agents","approval":"biometric","notifySeconds":5,"createdAt":"2026-11-13T01:00:00.000Z","updatedAt":"2026-11-13T01:00:00.000Z"}
         ],
         "grants":[],
         "notices":[{"id":"n","itemId":"a","itemName":"Known","requester":{"kind":"scheduler","sessionId":"s"},"target":"GET a.example/","startedAt":"2026-11-13T02:00:00.000Z","firesAt":"2026-11-13T02:00:05.000Z"}]}
        """
        guard case .snapshot(let snapshot) = try decodeEvent(data: Data(json.utf8), label: "inline") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.items.map(\.kind) == [.token, .unknown])
        #expect(snapshot.items[1].subject == .unknown && snapshot.items[1].approval == .unknown)
        #expect(snapshot.notices.first?.requester.kind == .unknown)
    }

    @Test func theVaultItemDoesNotDisturbTheAutocompleteItemOnTheSameEnvelopeField() throws {
        let autocomplete = PickyCommandEnvelope(
            type: .autocompleteApply,
            item: PickyAutocompleteItem(value: "/review", label: "/review")
        )
        let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(autocomplete)
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: encoded)
        #expect(decoded.item == .autocomplete(PickyAutocompleteItem(value: "/review", label: "/review")))

        let vault = try JSONEncoder.pickyAgentProtocolEncoder().encode(try #require(try fixtureCommand("create-vault-item.command.json")))
        let vaultDecoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: vault)
        guard case .vault(let draft)? = vaultDecoded.item else { Issue.record("not a vault item"); return }
        #expect(draft.name == "Sentry API")
    }

    private func fixtureCommand(_ name: String) throws -> PickyCommandEnvelope? {
        try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: fixtureData(name))
    }
}
