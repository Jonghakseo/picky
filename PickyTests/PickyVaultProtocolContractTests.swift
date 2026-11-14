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
    "complete-vault-otp-enroll-failed.command.json",
    "complete-vault-otp-enroll.command.json",
    "complete-vault-value-request-missing.command.json",
    "complete-vault-value-request-otp.command.json",
    "complete-vault-value-request.command.json",
    "complete-vault-value-store-failed.command.json",
    "complete-vault-value-store.command.json",
    "create-vault-item-defaults.command.json",
    "create-vault-item-login.command.json",
    "create-vault-item-note.command.json",
    "create-vault-item.command.json",
    "create-vault-items.command.json",
    "list-vault-uses.command.json",
    "remove-vault-item.command.json",
    "remove-vault-items.command.json",
    "resolve-vault-notice.command.json",
    "revoke-vault-grant-otp.command.json",
    "revoke-vault-grant.command.json",
    "update-vault-item-note-removed.command.json",
    "update-vault-item-note.command.json",
    "update-vault-item-otp-removed.command.json",
    "update-vault-item-otp-settings.command.json",
    "update-vault-item-otp.command.json",
    "update-vault-item-target.command.json",
    "update-vault-item.command.json",
    "update-vault-items.command.json",
]
private let eventFixtures = [
    "vault-command-result-created.event.json",
    "vault-command-result-item.event.json",
    "vault-command-result-login.event.json",
    "vault-command-result-removed.event.json",
    "vault-command-result-updated.event.json",
    "vault-command-result-uses.event.json",
    "vault-otp-enroll-requested.event.json",
    "vault-snapshot-empty.event.json",
    "vault-snapshot-imported.event.json",
    "vault-snapshot-login.event.json",
    "vault-snapshot.event.json",
    "vault-value-requested-otp.event.json",
    "vault-value-requested-password.event.json",
    "vault-value-requested.event.json",
    "vault-value-store-requested.event.json",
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
        let github = "3c2b1a90-7e6d-4f5c-8b4a-9d8e7f6a5b03"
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
            "create-vault-items.command.json": .createVaultItems(
                [
                    PickyVaultItemDraft(id: "a1000000-0000-4000-8000-000000000001", name: "github.com", kind: .login, target: PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"), enabled: false, source: PickyVaultSource(kind: .chrome, label: "개인")),
                    PickyVaultItemDraft(id: "a1000000-0000-4000-8000-000000000002", name: "github.com (work@example.com)", kind: .login, target: PickyVaultTarget(hosts: ["github.com"], username: "work@example.com"), enabled: false, source: PickyVaultSource(kind: .chrome, label: "개인")),
                    PickyVaultItemDraft(id: "a1000000-0000-4000-8000-000000000003", name: "intranet", kind: .login, target: PickyVaultTarget(hosts: ["intranet"], username: "me"), enabled: false, source: .file),
                ],
                id: "vault-cmd-import-201"
            ),
            "update-vault-item.command.json": .updateVaultItem(
                sentry,
                patch: PickyVaultItemPatch(enabled: false, approval: .notify, notifySeconds: 10, askTimeout: .clear),
                id: "vault-cmd-update-001"
            ),
            "create-vault-item-note.command.json": .createVaultItem(
                PickyVaultItemDraft(
                    id: "5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b04", name: "ElevenLabs",
                    target: PickyVaultTarget(hosts: [], header: "xi-api-key", prefix: ""),
                    note: "영상 나레이션 음성을 만들 때"
                ),
                id: "vault-cmd-create-003"
            ),
            "update-vault-item-note.command.json": .updateVaultItem(sentry, patch: PickyVaultItemPatch(note: "장애를 조사할 때 프로젝트와 이슈를 읽어요"), id: "vault-cmd-update-006"),
            // An empty text is how the app removes a note.
            "update-vault-item-note-removed.command.json": .updateVaultItem(sentry, patch: PickyVaultItemPatch(note: ""), id: "vault-cmd-update-007"),
            "update-vault-item-target.command.json": .updateVaultItem(
                sentry,
                patch: PickyVaultItemPatch(
                    name: "Sentry",
                    target: PickyVaultTarget(hosts: ["sentry.io", "us.sentry.io"], header: "Authorization", prefix: "Bearer "),
                    subject: .main
                ),
                id: "vault-cmd-update-002"
            ),
            "update-vault-items.command.json": .updateVaultItems(
                ["a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000002", "a1000000-0000-4000-8000-00000000ffff"],
                patch: PickyVaultBulkChange(enabled: true, subject: .main, approval: .ask).patch,
                id: "vault-cmd-update-many-401"
            ),
            "remove-vault-item.command.json": .removeVaultItem(sentry, id: "vault-cmd-remove-001"),
            "remove-vault-items.command.json": .removeVaultItems(
                ["a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000002", "a1000000-0000-4000-8000-00000000ffff"],
                id: "vault-cmd-remove-many-301"
            ),
            "list-vault-uses.command.json": .listVaultUses(itemId: sentry, limit: 50, id: "vault-cmd-uses-001"),
            "revoke-vault-grant.command.json": .revokeVaultGrant(itemId: sentry, sessionId: "session-42", id: "vault-cmd-revoke-001"),
            "resolve-vault-notice.command.json": .resolveVaultNotice("notice-3", action: .cancel, id: "vault-cmd-notice-001"),
            "complete-vault-value-request.command.json": .completeVaultValueRequest("vault-value-9", value: "fixture-not-a-real-token", id: "vault-cmd-value-001"),
            "complete-vault-value-request-missing.command.json": .failVaultValueRequest("vault-value-10", errorCode: "vaultValueMissing", id: "vault-cmd-value-002"),
            "create-vault-item-login.command.json": .createVaultItem(
                PickyVaultItemDraft(
                    id: github, name: "GitHub", kind: .login,
                    target: PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"),
                    subject: .main
                ),
                id: "vault-cmd-create-101"
            ),
            "update-vault-item-otp.command.json": .updateVaultItem(
                github, patch: PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .ask, notifySeconds: 5))), id: "vault-cmd-update-101"
            ),
            "update-vault-item-otp-settings.command.json": .updateVaultItem(
                github,
                patch: PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .notify, notifySeconds: 10, askTimeout: .clear))),
                id: "vault-cmd-update-102"
            ),
            "update-vault-item-otp-removed.command.json": .updateVaultItem(github, patch: PickyVaultItemPatch(otp: .remove), id: "vault-cmd-update-103"),
            "revoke-vault-grant-otp.command.json": .revokeVaultGrant(itemId: github, sessionId: "session-42", secret: .otp, id: "vault-cmd-revoke-101"),
            "complete-vault-value-request-otp.command.json": .completeVaultValueRequest("vault-value-21", value: "000000", expiresInSeconds: 18, id: "vault-cmd-value-101"),
            "complete-vault-value-store.command.json": .completeVaultValueStore("vault-value-31", id: "vault-cmd-store-601"),
            "complete-vault-value-store-failed.command.json": .failVaultValueStore("vault-value-32", id: "vault-cmd-store-602"),
            "complete-vault-otp-enroll.command.json": .completeVaultOtpEnroll("vault-enroll-3", issuer: "GitHub", account: "me@example.com", id: "vault-cmd-enroll-101"),
            "complete-vault-otp-enroll-failed.command.json": .failVaultOtpEnroll("vault-enroll-4", errorCode: PickyVaultOtpEnrollErrorCode.noQR, id: "vault-cmd-enroll-102"),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    /// The answer to a batch says which items the Host made, in the order they were sent, and which it left out by their place.
    @Test func aBatchAnswerNamesTheItemsMadeAndTheOnesRejected() throws {
        guard case .commandResult(let result) = try decodeEvent("vault-command-result-created.event.json") else { Issue.record("not a result"); return }
        #expect(result.commandId == "vault-cmd-import-201")
        #expect(result.created == ["a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000002"])
        #expect(result.rejected == [PickyVaultRejectedItem(index: 2, code: "vaultInvalid")])
        #expect(result.item == nil && result.uses == nil)
    }

    /// The answer to a removal names the ids the Host removed, in the order sent; an id it did not have is left out.
    @Test func aRemovalAnswerNamesTheIdsTheHostRemoved() throws {
        guard case .commandResult(let result) = try decodeEvent("vault-command-result-removed.event.json") else { Issue.record("not a result"); return }
        #expect(result.commandId == "vault-cmd-remove-many-301")
        #expect(result.removed == ["a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000002"])
        #expect(result.created == nil && result.item == nil)
    }

    /// The answer to a bulk edit names the ids that took the change, in the order sent; an id the Host did not have is left out.
    @Test func aBulkEditAnswerNamesTheIdsThatTookTheChange() throws {
        guard case .commandResult(let result) = try decodeEvent("vault-command-result-updated.event.json") else { Issue.record("not a result"); return }
        #expect(result.commandId == "vault-cmd-update-many-401")
        #expect(result.updated == ["a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000002"])
        #expect(result.removed == nil && result.item == nil)
    }

    /// The value of an item the CLI added reaches the app in this one event, and the event never prints it.
    @Test func aValueToKeepIsDecodedAndNeverPrinted() throws {
        let event = try decodeEvent("vault-value-store-requested.event.json")
        guard case .valueStoreRequested(let request) = event else { Issue.record("not a store request"); return }
        #expect(request.requestId == "vault-value-31")
        #expect(request.itemId == "b2000000-0000-4000-8000-000000000001")
        #expect(request.field == PickyVaultValueField.token)
        #expect(request.value == "fixture-not-a-real-token")
        for printed in ["\(request)", String(reflecting: request), "\(event)", String(reflecting: event)] {
            #expect(!printed.contains("fixture-not-a-real-token"))
        }
    }

    /// Items an import made carry where they came from; the ones added by hand carry nothing.
    @Test func aSnapshotAfterAnImportCarriesEachItemsSource() throws {
        guard case .snapshot(let snapshot) = try decodeEvent("vault-snapshot-imported.event.json") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.items.map(\.source) == [nil, PickyVaultSource(kind: .chrome, label: "개인"), PickyVaultSource(kind: .chrome, label: "개인"), .file])
        #expect(snapshot.items.map(\.enabled) == [true, true, false, false])
    }

    /// A newer Host may name a source this build does not know: the item still shows, as one without a source.
    @Test func aSourceThisAppDoesNotKnowCostsNoItem() throws {
        let json = """
        {"id":"e","protocolVersion":"2026-08-25","timestamp":"2026-11-14T02:00:01.000Z","type":"vaultSnapshot","revision":1,
         "items":[{"id":"a","name":"site.example","kind":"login","target":{"hosts":["site.example"],"username":"me"},"enabled":false,"subject":"main","approval":"ask","notifySeconds":5,
                   "createdAt":"2026-11-14T01:00:00.000Z","updatedAt":"2026-11-14T01:00:00.000Z","source":{"kind":"onepassword","label":"Work"}},
                  {"id":"b","name":"other.example","kind":"login","target":{"hosts":["other.example"],"username":"me"},"enabled":false,"subject":"main","approval":"ask","notifySeconds":5,
                   "createdAt":"2026-11-14T01:00:00.000Z","updatedAt":"2026-11-14T01:00:00.000Z","source":"not an object"}],
         "grants":[],"notices":[]}
        """
        guard case .snapshot(let snapshot) = try decodeEvent(data: Data(json.utf8), label: "inline") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.items.map(\.name) == ["site.example", "other.example"])
        #expect(snapshot.items.allSatisfy { $0.source == nil })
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
        #expect(sentry.note == "장애를 조사할 때 프로젝트와 이슈를 읽어요")

        let linear = snapshot.items[1]
        #expect(!linear.enabled && linear.subject == .pickle && linear.approval == .notify)
        #expect(linear.target.prefix == "" && linear.target.methods == nil && linear.target.pathPrefixes == nil)
        #expect(linear.askTimeoutSeconds == nil && linear.lastUsedAt == nil && linear.note == nil)

        let grant = try #require(snapshot.grants.first)
        #expect(grant.itemId == sentry.id && grant.sessionId == "session-42" && grant.sessionLabel == "릴리즈 준비")

        let notice = try #require(snapshot.notices.first)
        #expect(notice.id == "notice-3" && notice.itemName == "Linear API" && notice.target == "POST api.linear.app/graphql")
        #expect(notice.requester == PickyVaultRequester(kind: .pickle, sessionId: "session-42", label: "릴리즈 준비"))
        #expect(notice.firesAt.timeIntervalSince(notice.startedAt) == 5)
        #expect(notice.route == .http && notice.secrets == nil)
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
        #expect(uses.map(\.id) == [9, 8, 7, 6, 5])
        #expect(uses[2].requester.kind == .pickle && uses[2].approval == .asked && uses[2].outcome == .used && uses[2].detail == nil)
        #expect(uses[3].requester.kind == .main && uses[3].outcome == .refused && uses[3].detail == "vaultTargetNotAllowed")
        // A use by one of the main agent's Tasks names the Task (docs/vault-implementation.md 15); the others have none.
        #expect(uses[3].requester.task == "경쟁사 가격 조사" && uses[4].requester.task == nil && uses[2].requester.task == nil)
        #expect(uses[0].route == .browser && uses[0].target == "github.com/login" && uses[0].secrets == ["password", "otp"])
        #expect(uses[1].route == .otpEnroll && uses[1].secrets == nil)
        #expect(uses[2].route == .http && uses[2].secrets == nil)
        // A row from before the Host recorded the secrets keeps its old English target and has none.
        #expect(uses[4].route == .browser && uses[4].secrets == nil && uses[4].target.hasPrefix("fill "))
    }

    @Test func aValueRequestNamesTheItemAndTheField() throws {
        guard case .valueRequested(let request) = try decodeEvent("vault-value-requested.event.json") else { Issue.record("not a value request"); return }
        #expect(request == PickyVaultValueRequest(requestId: "vault-value-9", itemId: "6f1d2c1e-8f0a-4c55-9a53-1b2f7a1c9e01", field: "token"))
    }

    @Test func aLoginSnapshotCarriesTheUsernameTheOtpAndWhichSecretEachPermissionCovers() throws {
        guard case .snapshot(let snapshot) = try decodeEvent("vault-snapshot-login.event.json") else { Issue.record("not a snapshot"); return }
        let notice = try #require(snapshot.notices.first)
        #expect(notice.route == .browser && notice.target == "github.com/login" && notice.secrets == ["password", "otp"])
        let github = try #require(snapshot.items.first)
        #expect(github.kind == .login && github.target == PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"))
        #expect(github.otp == PickyVaultOtpSettings(approval: .ask, notifySeconds: 5, askTimeoutSeconds: 30))
        #expect(snapshot.grants.map(\.secret) == [.otp, .primary])
        // The two permissions of one Pickle for one item are two rows.
        #expect(Set(snapshot.grants.map(\.id)).count == 2)

        guard case .commandResult(let created) = try decodeEvent("vault-command-result-login.event.json") else { Issue.record("not a result"); return }
        #expect(created.item?.kind == .login && created.item?.otp == nil)
    }

    @Test func aValueRequestNamesWhichValueIsWanted() throws {
        guard case .valueRequested(let password) = try decodeEvent("vault-value-requested-password.event.json") else { Issue.record("not a value request"); return }
        #expect(password.field == PickyVaultValueField.password)
        guard case .valueRequested(let code) = try decodeEvent("vault-value-requested-otp.event.json") else { Issue.record("not a value request"); return }
        #expect(code.field == PickyVaultValueField.otpCode)
    }

    @Test func anOtpRegistrationRequestNamesTheImageTheHostTookAndNothingMore() throws {
        guard case .otpEnrollRequested(let request) = try decodeEvent("vault-otp-enroll-requested.event.json") else { Issue.record("not an enroll request"); return }
        #expect(request.requestId == "vault-enroll-3" && request.itemId == "3c2b1a90-7e6d-4f5c-8b4a-9d8e7f6a5b03")
        #expect(request.imagePath.hasSuffix("/vault-tmp/enroll-3.png"))
    }

    /// An update names the OTP's settings as an object, or removes it with `null`; both survive a round trip and an update that
    /// leaves the OTP alone says nothing about it.
    @Test func anOtpPatchKeepsTheDifferenceBetweenSettingRemovingAndLeavingAlone() throws {
        let roundTripped = try [
            PickyVaultItemPatch(otp: .remove),
            PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .direct))),
            PickyVaultItemPatch(enabled: false),
        ].map { patch in
            try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyVaultItemPatch.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(patch))
        }
        #expect(roundTripped[0].otp == .remove)
        #expect(roundTripped[1].otp == .set(PickyVaultOtpPatch(approval: .direct)))
        #expect(roundTripped[2].otp == nil)
    }

    /// A newer Host may add a kind of item or a way of approving; the list the user sees must still load.
    @Test func valuesThisAppDoesNotKnowDoNotBreakTheSnapshot() throws {
        let json = """
        {"id":"e","protocolVersion":"2026-08-25","timestamp":"2026-11-13T02:00:01.000Z","type":"vaultSnapshot","revision":1,
         "items":[
           {"id":"a","name":"Known","kind":"token","target":{"hosts":["a.example"],"header":"Authorization","prefix":""},"enabled":true,"subject":"both","approval":"ask","notifySeconds":5,"createdAt":"2026-11-13T01:00:00.000Z","updatedAt":"2026-11-13T01:00:00.000Z"},
           {"id":"b","name":"Newer","kind":"passkey","target":{"hosts":["b.example"],"header":"Authorization","prefix":""},"enabled":true,"subject":"agents","approval":"biometric","notifySeconds":5,"createdAt":"2026-11-13T01:00:00.000Z","updatedAt":"2026-11-13T01:00:00.000Z"}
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
