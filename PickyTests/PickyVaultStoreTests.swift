//
//  PickyVaultStoreTests.swift
//  PickyTests
//
//  What the app does for Vault: it keeps a token's value in the Keychain and tells the Host only its settings, takes the value
//  back out when the Host does not accept the item, hands the value to the Host in one frame when the Host asks for it, and
//  draws the snapshot the Host sends. The Host is played by a closure that answers each command the way the real one does.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyVaultStoreTests {
    /// A Keychain stand-in that can be told to fail.
    private nonisolated final class Values: PickyVaultValueStoring, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [String: String] = [:]
        var failsWrites = false
        var failsReads = false

        func read(itemID: String) throws -> String? {
            lock.lock(); defer { lock.unlock() }
            if failsReads { throw PickyVaultValueStoreError.keychain(-25308) }
            return stored[itemID]
        }

        func write(_ value: String, itemID: String) throws {
            lock.lock(); defer { lock.unlock() }
            if failsWrites { throw PickyVaultValueStoreError.keychain(-25308) }
            stored[itemID] = value
        }

        func delete(itemID: String) throws {
            lock.lock(); defer { lock.unlock() }
            stored[itemID] = nil
        }

        var itemIDs: Set<String> {
            lock.lock(); defer { lock.unlock() }
            return Set(stored.keys)
        }
    }

    /// The Host's side of the connection: records what the app sends and answers it.
    private final class Host {
        var commands: [PickyCommandEnvelope] = []
        /// What to answer a command of a type with: `nil` answers with a result, a code answers with a refusal.
        var refusals: [PickyCommandType: String] = [:]
        /// Looks at the Keychain at the moment the Host answers, so a test can see what the app still held then.
        var onAnswer: (PickyCommandEnvelope) -> Void = { _ in }
        weak var store: PickyVaultStore?

        func receive(_ command: PickyCommandEnvelope) {
            commands.append(command)
            guard PickyVaultCommandID.owns(command.id), command.type != .completeVaultValueRequest else { return }
            onAnswer(command)
            Task { @MainActor [weak self] in
                guard let self, let store = self.store else { return }
                if let code = self.refusals[command.type] {
                    _ = store.handleError(commandID: command.id, code: code, message: "refused")
                } else {
                    store.apply(.commandResult(PickyVaultCommandResult(commandId: command.id, item: nil, uses: nil)))
                }
            }
        }

        func sent(_ type: PickyCommandType) -> [PickyCommandEnvelope] { commands.filter { $0.type == type } }
    }

    private func makeStore(values: Values = Values()) -> (PickyVaultStore, Host, Values) {
        let host = Host()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: values, commandTimeout: .seconds(5)))
        host.store = store
        return (store, host, values)
    }

    private func item(_ id: String, name: String = "Sentry API", enabled: Bool = true, approval: PickyVaultApproval = .ask) -> PickyVaultItem {
        PickyVaultItem(
            id: id, name: name,
            target: PickyVaultTarget(hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer "),
            enabled: enabled, approval: approval, createdAt: Date(timeIntervalSince1970: 0)
        )
    }

    private func snapshot(_ revision: Int, items: [PickyVaultItem] = [], notices: [PickyVaultNotice] = []) -> PickyVaultSnapshot {
        PickyVaultSnapshot(revision: revision, items: items, grants: [], notices: notices)
    }

    private let draft = PickyVaultNewItem(name: "Linear API", hosts: ["api.linear.app"], prefix: "")

    // MARK: - Adding

    @Test func addingATokenKeepsTheValueInTheKeychainAndTellsTheHostOnlyItsSettings() async throws {
        let (store, host, values) = makeStore()
        try await store.createItem(draft, value: "  lin_api_secret-value \n")

        let create = try #require(host.sent(.createVaultItem).first)
        guard case .vault(let sentDraft)? = create.item else { Issue.record("no item sent"); return }
        #expect(sentDraft.name == "Linear API")
        // The value is trimmed, and the Keychain holds it under the id the Host was given.
        #expect(try values.read(itemID: sentDraft.id) == "lin_api_secret-value")
        // The Host gets no part of the value in any frame the add produced.
        for command in host.commands {
            let wire = String(decoding: try JSONEncoder.pickyAgentProtocolEncoder().encode(command), as: UTF8.self)
            #expect(!wire.contains("lin_api_secret-value"))
        }
    }

    @Test func theValueIsInTheKeychainBeforeTheHostHearsOfTheItem() async throws {
        let (store, host, values) = makeStore()
        var heldWhenTheHostAnswered: [String] = []
        host.onAnswer = { _ in heldWhenTheHostAnswered = Array(values.itemIDs) }
        try await store.createItem(draft, value: "token-1")
        let id = try #require(host.sent(.createVaultItem).first?.itemDraftID)
        #expect(heldWhenTheHostAnswered == [id])
    }

    @Test func anItemTheHostRefusesLeavesNoValueBehind() async throws {
        let (store, host, values) = makeStore()
        host.refusals[.createVaultItem] = PickyVaultErrorCode.nameTaken

        await #expect(throws: PickyVaultStoreError.refused(code: PickyVaultErrorCode.nameTaken, message: "refused")) {
            try await store.createItem(draft, value: "token-1")
        }
        #expect(values.itemIDs.isEmpty)
    }

    @Test func aKeychainThatCannotSaveStopsTheAddBeforeTheHostIsAsked() async {
        let values = Values()
        values.failsWrites = true
        let (store, host, _) = makeStore(values: values)

        await #expect(throws: PickyVaultStoreError.keychain) {
            try await store.createItem(draft, value: "token-1")
        }
        #expect(host.commands.isEmpty)
    }

    @Test func anEmptyValueIsNotSaved() async {
        let (store, host, values) = makeStore()
        await #expect(throws: PickyVaultStoreError.emptyValue) {
            try await store.createItem(draft, value: "  \n ")
        }
        #expect(host.commands.isEmpty && values.itemIDs.isEmpty)
    }

    // MARK: - Removing and replacing

    @Test func theValueLeavesTheKeychainOnlyAfterTheHostRemovedTheItem() async throws {
        let (store, host, values) = makeStore()
        try values.write("token-1", itemID: "a")
        store.apply(snapshot(1, items: [item("a")]))
        var heldWhenTheHostAnswered: [String] = []
        host.onAnswer = { _ in heldWhenTheHostAnswered = Array(values.itemIDs) }

        try await store.removeItem("a")

        #expect(heldWhenTheHostAnswered == ["a"])
        #expect(values.itemIDs.isEmpty)
        #expect(store.item(id: "a") == nil)
    }

    @Test func aRemovalTheHostRefusesKeepsTheValue() async throws {
        let (store, host, values) = makeStore()
        try values.write("token-1", itemID: "a")
        store.apply(snapshot(1, items: [item("a")]))
        host.refusals[.removeVaultItem] = PickyVaultErrorCode.writeFailed

        await #expect(throws: PickyVaultStoreError.self) { try await store.removeItem("a") }
        #expect(values.itemIDs == ["a"])
        #expect(store.item(id: "a") != nil)
    }

    @Test func replacingAValueChangesOnlyTheKeychain() throws {
        let (store, host, values) = makeStore()
        try values.write("old", itemID: "a")
        try store.replaceValue(of: "a", with: " new ")
        #expect(try values.read(itemID: "a") == "new")
        #expect(host.commands.isEmpty)
        #expect(throws: PickyVaultStoreError.emptyValue) { try store.replaceValue(of: "a", with: "") }
    }

    // MARK: - The Host asks for a value

    @Test func theHostGetsTheValueInOneAnswerToItsRequest() async throws {
        let (store, host, values) = makeStore()
        try values.write("the-token", itemID: "a")

        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "a", field: "token")))
        await settle(store, host, expecting: 1)

        let answer = try #require(host.sent(.completeVaultValueRequest).first)
        #expect(answer.requestId == "r1")
        #expect(answer.value == .string("the-token"))
        #expect(answer.errorCode == nil)
    }

    @Test func anItemWithoutAValueIsAnsweredAsMissing() async throws {
        let (store, host, _) = makeStore()
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "unknown", field: "token")))
        await settle(store, host, expecting: 1)

        let answer = try #require(host.sent(.completeVaultValueRequest).first)
        #expect(answer.errorCode == PickyVaultValueErrorCode.missing)
        #expect(answer.value == nil)
    }

    @Test func aKeychainThatCannotBeReadIsNotAnsweredAsMissing() async throws {
        let values = Values()
        values.failsReads = true
        let (store, host, _) = makeStore(values: values)
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "a", field: "token")))
        await settle(store, host, expecting: 1)

        #expect(host.sent(.completeVaultValueRequest).first?.errorCode == PickyVaultValueErrorCode.keychainFailed)
    }

    @Test func aFieldThisAppDoesNotKeepIsAnsweredAsMissing() async throws {
        let (store, host, values) = makeStore()
        try values.write("the-token", itemID: "a")
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "a", field: "password")))
        await settle(store, host, expecting: 1)

        let answer = try #require(host.sent(.completeVaultValueRequest).first)
        #expect(answer.errorCode == PickyVaultValueErrorCode.missing)
        #expect(answer.value == nil)
    }

    /// The answer is sent from a task of its own; wait until the Host has it.
    private func settle(_ store: PickyVaultStore, _ host: Host, expecting count: Int) async {
        for _ in 0..<200 {
            await store.settleForTesting()
            if host.sent(.completeVaultValueRequest).count >= count { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    // MARK: - Snapshots

    @Test func theSnapshotIsWhatTheListShowsAndAStaleOneIsIgnored() {
        let (store, _, _) = makeStore()
        #expect(!store.hasSnapshot)
        store.apply(snapshot(5, items: [item("a")]))
        store.apply(snapshot(4, items: [item("a"), item("b")]))
        #expect(store.hasSnapshot && store.items.map(\.id) == ["a"])
        store.apply(snapshot(6, items: [item("a"), item("b")]))
        #expect(store.items.map(\.id) == ["a", "b"])
    }

    @Test func aKindThisBuildCannotShowIsKeptButNotListed() {
        let (store, _, _) = makeStore()
        let newer = PickyVaultItem(id: "b", name: "Newer", kind: .unknown, target: PickyVaultTarget(hosts: ["b.example"], header: "Authorization", prefix: ""), createdAt: Date(timeIntervalSince1970: 0))
        store.apply(snapshot(1, items: [item("a"), newer]))
        #expect(store.items.count == 2)
        #expect(store.visibleItems.map(\.id) == ["a"])
    }

    @Test func waitingUsesComeSoonestFirst() {
        let (store, _, _) = makeStore()
        let requester = PickyVaultRequester(kind: .pickle, sessionId: "s", label: "Pickle")
        func notice(_ id: String, fires: TimeInterval) -> PickyVaultNotice {
            PickyVaultNotice(id: id, itemId: "a", itemName: "Sentry API", requester: requester, target: "GET sentry.io/", startedAt: Date(timeIntervalSince1970: 0), firesAt: Date(timeIntervalSince1970: fires))
        }
        store.apply(snapshot(1, notices: [notice("late", fires: 9), notice("soon", fires: 3)]))
        #expect(store.notices.map(\.id) == ["soon", "late"])
    }

    @Test func losingTheConnectionForgetsWhatTheHostSaid() {
        let (store, _, _) = makeStore()
        store.connectionStarted()
        store.apply(snapshot(3, items: [item("a")]))
        #expect(store.isConnected && store.hasSnapshot)
        store.connectionLost()
        #expect(!store.isConnected && !store.hasSnapshot && store.items.isEmpty)
        // The next connection starts counting revisions again.
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("b")]))
        #expect(store.items.map(\.id) == ["b"])
    }

    // MARK: - Changes

    @Test func aSwitchShowsItsNewStateAtOnceAndComesBackWhenTheHostRefuses() async throws {
        let (store, host, _) = makeStore()
        store.apply(snapshot(1, items: [item("a", enabled: true)]))
        host.refusals[.updateVaultItem] = PickyVaultErrorCode.notFound
        var shownWhileWaiting: Bool?
        host.onAnswer = { _ in shownWhileWaiting = store.item(id: "a")?.enabled }

        await #expect(throws: PickyVaultStoreError.self) {
            try await store.update("a", patch: PickyVaultItemPatch(enabled: false))
        }
        #expect(shownWhileWaiting == false)
        #expect(store.item(id: "a")?.enabled == true)
    }

    @Test func anAcceptedChangeStaysAndIsSentAsOnlyThatChange() async throws {
        let (store, host, _) = makeStore()
        store.apply(snapshot(1, items: [item("a", approval: .ask)]))
        try await store.update("a", patch: PickyVaultApprovalChoice.notify(seconds: 10).patch)

        #expect(store.item(id: "a")?.approval == .notify && store.item(id: "a")?.notifySeconds == 10)
        let update = try #require(host.sent(.updateVaultItem).first)
        #expect(update.itemId == "a")
        #expect(update.patch == PickyVaultItemPatch(approval: .notify, notifySeconds: 10))
    }

    @Test func aRefusedVaultCommandIsNotAnErrorForAnythingElse() {
        let (store, _, _) = makeStore()
        #expect(store.handleError(commandID: PickyVaultCommandID.make(), code: "vaultInvalid", message: "x"))
        #expect(!store.handleError(commandID: "cmd-1", code: "other", message: "x"))
        #expect(!store.handleError(commandID: nil, code: "other", message: "x"))
    }

    @Test func aWaitingUseIsAnsweredWithTheChosenAction() async throws {
        let (store, host, _) = makeStore()
        let requester = PickyVaultRequester(kind: .main, sessionId: "picky")
        store.apply(snapshot(1, notices: [PickyVaultNotice(id: "n1", itemId: "a", itemName: "Sentry API", requester: requester, target: "GET sentry.io/", startedAt: Date(timeIntervalSince1970: 0), firesAt: Date(timeIntervalSince1970: 5))]))

        store.resolveNotice("n1", action: .useNow)
        // The answer goes out from a task of its own.
        for _ in 0..<200 where host.sent(.resolveVaultNotice).isEmpty {
            await store.settleForTesting()
            try await Task.sleep(for: .milliseconds(10))
        }

        #expect(store.notices.isEmpty)
        let command = try #require(host.sent(.resolveVaultNotice).first)
        #expect(command.noticeId == "n1" && command.action == .useNow)
    }
}

private extension PickyCommandEnvelope {
    /// The id of the Vault item a `createVaultItem` command carries.
    var itemDraftID: String? {
        if case .vault(let draft)? = item { return draft.id }
        return nil
    }
}
