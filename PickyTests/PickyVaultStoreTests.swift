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
        /// The next delete fails, the ones after it succeed.
        var failsNextDelete = false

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
            if failsNextDelete {
                failsNextDelete = false
                throw PickyVaultValueStoreError.keychain(-25308)
            }
            stored[itemID] = nil
        }

        func storedItemIDs() throws -> Set<String> {
            lock.lock(); defer { lock.unlock() }
            return Set(stored.keys)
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
        /// Commands of these types are never answered, as when the Host is slow or the connection drops.
        var unanswered: Set<PickyCommandType> = []
        /// Looks at the Keychain at the moment the Host answers, so a test can see what the app still held then.
        var onAnswer: (PickyCommandEnvelope) -> Void = { _ in }
        weak var store: PickyVaultStore?

        func receive(_ command: PickyCommandEnvelope) {
            commands.append(command)
            guard PickyVaultCommandID.owns(command.id), command.type != .completeVaultValueRequest else { return }
            onAnswer(command)
            guard !unanswered.contains(command.type) else { return }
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

    private func makeStore(values: Values = Values(), commandTimeout: Duration = .seconds(5)) -> (PickyVaultStore, Host, Values) {
        let host = Host()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: values, commandTimeout: commandTimeout))
        host.store = store
        return (store, host, values)
    }

    /// Waits until the Host has been sent a command of `type`.
    private func waitForHost(_ host: Host, toReceive type: PickyCommandType, in store: PickyVaultStore) async {
        for _ in 0..<200 where host.sent(type).isEmpty {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(10))
        }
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

    // MARK: - An add the Host never answered

    @Test func anAddWithNoAnswerKeepsTheValueAndAListedItemConfirmsIt() async throws {
        let (store, host, values) = makeStore(commandTimeout: .milliseconds(50))
        host.unanswered = [.createVaultItem]
        store.connectionStarted()
        store.apply(snapshot(1))

        await #expect(throws: PickyVaultStoreError.timedOut) { try await store.createItem(draft, value: "token-1") }
        let id = try #require(host.sent(.createVaultItem).first?.itemDraftID)
        #expect(try values.read(itemID: id) == "token-1")

        // The Host had taken the item after all: its list shows it, and the value stays for good.
        store.apply(snapshot(2, items: [item(id)]))
        store.connectionLost()
        store.connectionStarted()
        store.apply(snapshot(1, items: [item(id)]))
        await store.settleForTesting()
        #expect(try values.read(itemID: id) == "token-1")
    }

    @Test func anAddWithNoAnswerKeepsTheValueUntilANewConnectionsListLeavesTheItemOut() async throws {
        let (store, host, values) = makeStore(commandTimeout: .milliseconds(50))
        host.unanswered = [.createVaultItem]
        store.connectionStarted()
        store.apply(snapshot(1))

        await #expect(throws: PickyVaultStoreError.timedOut) { try await store.createItem(draft, value: "token-1") }
        let id = try #require(host.sent(.createVaultItem).first?.itemDraftID)

        // A list from the same connection may only be older than the add.
        store.apply(snapshot(2))
        await store.settleForTesting()
        #expect(try values.read(itemID: id) == "token-1")

        // After a reconnect the Host's list says everything it did, and the item is not in it.
        store.connectionLost()
        store.connectionStarted()
        store.apply(snapshot(1))
        await store.settleForTesting()
        #expect(try values.read(itemID: id) == nil)
    }

    @Test func aConnectionThatEndsDuringAnAddKeepsTheValueUntilTheNextList() async throws {
        let (store, host, values) = makeStore()
        host.unanswered = [.createVaultItem]
        store.connectionStarted()
        store.apply(snapshot(1))

        let adding = Task { @MainActor in try await store.createItem(draft, value: "token-1") }
        await waitForHost(host, toReceive: .createVaultItem, in: store)
        store.connectionLost()
        await #expect(throws: PickyVaultStoreError.disconnected) { try await adding.value }
        let id = try #require(host.sent(.createVaultItem).first?.itemDraftID)
        #expect(try values.read(itemID: id) == "token-1")

        store.connectionStarted()
        store.apply(snapshot(1))
        await store.settleForTesting()
        #expect(try values.read(itemID: id) == nil)
    }

    @Test func anAddThatNeverReachedTheHostLeavesNoValueBehind() async {
        let values = Values()
        let store = PickyVaultStore(environment: .init(send: { _ in throw CancellationError() }, log: { _ in }, values: values, commandTimeout: .seconds(5)))
        await #expect(throws: PickyVaultStoreError.self) { try await store.createItem(draft, value: "token-1") }
        #expect(values.itemIDs.isEmpty)
    }

    // MARK: - Values the Host has no item for

    @Test func theFirstListOfAConnectionClearsValuesOfItemsTheHostDoesNotKnow() async throws {
        let (store, _, values) = makeStore()
        try values.write("kept", itemID: "a")
        try values.write("left-over", itemID: "ghost")
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("a")]))
        await store.settleForTesting()
        #expect(values.itemIDs == ["a"])
    }

    @Test func aValueWrittenForAnAddStillWaitingIsNotTakenForALeftOverWhenAListWithoutTheItemArrives() async throws {
        let (store, host, values) = makeStore()
        store.connectionStarted()
        // The Host's first list reaches the app while its answer to the add has not.
        host.onAnswer = { _ in store.apply(self.snapshot(1)) }

        try await store.createItem(draft, value: "token-1")
        await store.settleForTesting()
        let id = try #require(host.sent(.createVaultItem).first?.itemDraftID)
        #expect(try values.read(itemID: id) == "token-1")

        // The item reaches the list, and the value is its own from then on.
        store.apply(snapshot(2, items: [item(id)]))
        await store.settleForTesting()
        #expect(try values.read(itemID: id) == "token-1")
    }

    @Test func aValueTheKeychainWouldNotDeleteWithTheItemIsDeletedAfterwards() async throws {
        let (store, _, values) = makeStore()
        try values.write("token-1", itemID: "a")
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("a")]))
        values.failsNextDelete = true

        try await store.removeItem("a")
        await store.settleForTesting()
        #expect(values.itemIDs.isEmpty)
    }

    @Test func anItemWhoseValueThisMacLacksIsFlaggedUntilTheValueIsAdded() async throws {
        let (store, _, values) = makeStore()
        try values.write("token-1", itemID: "a")
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("a"), item("b", name: "Other")]))
        await store.settleForTesting()
        #expect(store.itemsWithoutValue == ["b"])

        try store.replaceValue(of: "b", with: "token-2")
        await store.settleForTesting()
        #expect(store.itemsWithoutValue.isEmpty)
        #expect(try values.read(itemID: "b") == "token-2")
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

    @Test func aValueAnswerIsNotHeldBehindACommandThatIsStillBeingSent() async throws {
        // The Host waits a bounded time for a value; a management command stuck in the connection must not use that time up.
        final class Connection { var released = false; var types: [PickyCommandType] = [] }
        let connection = Connection()
        let values = Values()
        try values.write("the-token", itemID: "a")
        let store = PickyVaultStore(environment: .init(send: { command in
            if command.type == .createVaultItem { while !connection.released { try await Task.sleep(for: .milliseconds(5)) } }
            connection.types.append(command.type)
        }, log: { _ in }, values: values, commandTimeout: .seconds(30)))

        let adding = Task { @MainActor in try? await store.createItem(draft, value: "token-1") }
        await Task.yield()
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "a", field: "token")))
        for _ in 0..<200 where !connection.types.contains(.completeVaultValueRequest) { try await Task.sleep(for: .milliseconds(10)) }

        #expect(connection.types == [.completeVaultValueRequest])
        connection.released = true
        store.connectionLost()
        await adding.value
    }

    @Test func aRequestFromAnEarlierConnectionIsNotAnsweredOnTheNextOne() async throws {
        let (store, host, values) = makeStore()
        try values.write("the-token", itemID: "a")
        store.connectionStarted()

        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "a", field: "token")))
        store.connectionLost()
        store.connectionStarted()
        await store.settleForTesting()

        #expect(host.sent(.completeVaultValueRequest).isEmpty)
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

    private func waitingUse(_ id: String = "n1") -> PickyVaultNotice {
        PickyVaultNotice(id: id, itemId: "a", itemName: "Sentry API", requester: PickyVaultRequester(kind: .main, sessionId: "picky"), target: "GET sentry.io/", startedAt: Date(timeIntervalSince1970: 0), firesAt: Date(timeIntervalSince1970: 5))
    }

    @Test func aWaitingUseIsAnsweredWithTheChosenActionAndItsCardLeavesWithTheHostsSnapshot() async throws {
        let (store, host, _) = makeStore()
        store.apply(snapshot(1, notices: [waitingUse()]))

        await store.resolveNotice("n1", action: .useNow)

        let command = try #require(host.sent(.resolveVaultNotice).first)
        #expect(command.noticeId == "n1" && command.action == .useNow)
        // The Host has the answer; the card waits for its snapshot to say the use is settled.
        #expect(store.notices.map(\.id) == ["n1"])
        #expect(store.noticeResolutions["n1"] == .resolving)
        store.apply(snapshot(2))
        #expect(store.notices.isEmpty && store.noticeResolutions.isEmpty)
    }

    @Test func aWaitingUseTheHostDidNotStopKeepsItsCardAndSaysSo() async {
        let (store, host, _) = makeStore()
        store.apply(snapshot(1, notices: [waitingUse()]))
        host.refusals[.resolveVaultNotice] = PickyVaultErrorCode.writeFailed

        await store.resolveNotice("n1", action: .cancel)

        #expect(store.notices.map(\.id) == ["n1"])
        #expect(store.noticeResolutions["n1"] == .failed(.cancel))

        // The user can try again.
        host.refusals[.resolveVaultNotice] = nil
        await store.resolveNotice("n1", action: .cancel)
        #expect(store.noticeResolutions["n1"] == .resolving)
    }

    @Test func aWaitingUseThatWentAheadWhileTheAnswerFailedLeavesNoMessageBehind() async {
        let (store, host, _) = makeStore()
        store.apply(snapshot(1, notices: [waitingUse()]))
        host.refusals[.resolveVaultNotice] = PickyVaultErrorCode.notFound
        host.onAnswer = { _ in store.apply(self.snapshot(2)) }

        await store.resolveNotice("n1", action: .cancel)
        #expect(store.notices.isEmpty && store.noticeResolutions.isEmpty)
    }
}

private extension PickyCommandEnvelope {
    /// The id of the Vault item a `createVaultItem` command carries.
    var itemDraftID: String? {
        if case .vault(let draft)? = item { return draft.id }
        return nil
    }
}
