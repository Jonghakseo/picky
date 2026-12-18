//
//  PickyVaultStoreTests.swift
//  PickyTests
//
//  What the app does for Vault: it keeps a token's value, a login's password, and an OTP seed in the Keychain and tells the Host
//  only the settings, takes a value back out when the Host does not accept what it was for, hands a value to the Host in one frame
//  when the Host asks for it (an OTP seed only as the code it makes now), and draws the snapshot the Host sends. The Host is
//  played by a closure that answers each command the way the real one does.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyVaultStoreTests {
    /// A Keychain stand-in that can be told to fail.
    private nonisolated final class Values: PickyVaultValueStoring, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [PickyVaultStoredValue: String] = [:]
        var failsWrites = false
        var failsReads = false
        /// The next delete fails, the ones after it succeed.
        var failsNextDelete = false

        func read(itemID: String, slot: PickyVaultValueSlot) throws -> String? {
            lock.lock(); defer { lock.unlock() }
            if failsReads { throw PickyVaultValueStoreError.keychain(-25308) }
            return stored[PickyVaultStoredValue(itemID, slot)]
        }

        func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws {
            lock.lock(); defer { lock.unlock() }
            if failsWrites { throw PickyVaultValueStoreError.keychain(-25308) }
            stored[PickyVaultStoredValue(itemID, slot)] = value
        }

        func delete(itemID: String, slot: PickyVaultValueSlot) throws {
            lock.lock(); defer { lock.unlock() }
            if failsNextDelete {
                failsNextDelete = false
                throw PickyVaultValueStoreError.keychain(-25308)
            }
            stored[PickyVaultStoredValue(itemID, slot)] = nil
        }

        func storedValues() throws -> Set<PickyVaultStoredValue> {
            lock.lock(); defer { lock.unlock() }
            return Set(stored.keys)
        }

        // The token's slot, for the tests that only have tokens.
        func read(itemID: String) throws -> String? { try read(itemID: itemID, slot: .token) }
        func write(_ value: String, itemID: String) throws { try write(value, itemID: itemID, slot: .token) }

        /// Every secret held, by item and slot.
        var all: Set<PickyVaultStoredValue> {
            lock.lock(); defer { lock.unlock() }
            return Set(stored.keys)
        }

        /// The items that hold any secret.
        var itemIDs: Set<String> { Set(all.map(\.itemID)) }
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

    private func makeStore(values: Values = Values(), commandTimeout: Duration = .seconds(5), otpEnrollGrace: Duration = .seconds(10)) -> (PickyVaultStore, Host, Values) {
        let host = Host()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: values, commandTimeout: commandTimeout, otpEnrollGrace: otpEnrollGrace))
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

    /// `picky vault-remove` removes on the Host without this app: the value must not wait in the Keychain for the next launch.
    @Test func anItemThatLeavesTheListWithoutThisAppLosesItsValuesAtOnceAndTheOthersKeepTheirs() async throws {
        let (store, host, values) = makeStore()
        try values.write("kept", itemID: "a")
        try values.write("removed-by-cli", itemID: "b")
        try values.write("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP", itemID: "b", slot: .otp)
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("a"), item("b")]))
        await store.settleForTesting()
        #expect(values.itemIDs == ["a", "b"])

        store.apply(snapshot(2, items: [item("a")]))
        await store.settleForTesting()

        #expect(values.itemIDs == ["a"])
        #expect(try values.read(itemID: "a", slot: .token) == "kept")
        // The Host was told nothing: it had already removed the item.
        #expect(host.sent(.removeVaultItem).isEmpty && host.sent(.removeVaultItems).isEmpty)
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

        try await store.replaceValue(of: "b", with: "token-2")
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

    @Test func replacingAValueChangesOnlyTheKeychain() async throws {
        let (store, host, values) = makeStore()
        try values.write("old", itemID: "a")
        try await store.replaceValue(of: "a", with: " new ")
        #expect(try values.read(itemID: "a") == "new")
        #expect(host.commands.isEmpty)
        await #expect(throws: PickyVaultStoreError.emptyValue) { try await store.replaceValue(of: "a", with: "") }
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

    // MARK: - Logins and OTP

    private let loginDraft = PickyVaultNewItem(name: "GitHub", kind: .login, username: "me@example.com", hosts: ["github.com"])
    private let seedKey = Data("12345678901234567890".utf8)
    private var seedBase32: String { PickyBase32.encode(seedKey) }
    private var totp: PickyTOTP { PickyTOTP(secret: seedKey, issuer: "GitHub", account: "me@example.com") }

    private func login(_ id: String, otp: PickyVaultOtpSettings? = nil) -> PickyVaultItem {
        PickyVaultItem(
            id: id, name: "GitHub", kind: .login, target: PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"),
            otp: otp, createdAt: Date(timeIntervalSince1970: 0)
        )
    }

    private func wire(_ commands: [PickyCommandEnvelope]) throws -> String {
        try commands.map { String(decoding: try JSONEncoder.pickyAgentProtocolEncoder().encode($0), as: UTF8.self) }.joined()
    }

    @Test func addingALoginKeepsThePasswordAsTypedInItsOwnSlotAndTellsTheHostOnlyTheSiteAndUsername() async throws {
        let (store, host, values) = makeStore()
        try await store.createItem(loginDraft, value: " p@ss word ")

        guard case .vault(let draft)? = host.sent(.createVaultItem).first?.item else { Issue.record("no item sent"); return }
        #expect(draft.kind == .login)
        #expect(draft.target == PickyVaultTarget(hosts: ["github.com"], username: "me@example.com"))
        #expect(try values.read(itemID: draft.id, slot: .password) == " p@ss word ")
        #expect(try values.read(itemID: draft.id, slot: .token) == nil)
        #expect(!(try wire(host.commands)).contains("p@ss word"))
    }

    @Test func aLoginTheHostRefusesLeavesNothingBehindAndOneWithoutAPasswordIsNotSent() async {
        let (store, host, values) = makeStore()
        host.refusals[.createVaultItem] = PickyVaultErrorCode.nameTaken
        await #expect(throws: PickyVaultStoreError.self) { try await store.createItem(loginDraft, value: "pw") }
        #expect(values.all.isEmpty)

        await #expect(throws: PickyVaultStoreError.emptyValue) { try await store.createItem(loginDraft, value: "") }
        #expect(host.sent(.createVaultItem).count == 1)
    }

    @Test func registeringAnOtpKeepsTheSeedBeforeTheHostHearsOfItAndSendsTheHostOnlyItsDefaults() async throws {
        let (store, host, values) = makeStore()
        try values.write("pw", itemID: "g", slot: .password)
        store.apply(snapshot(1, items: [login("g")]))
        var heldWhenTheHostAnswered: Set<PickyVaultStoredValue> = []
        host.onAnswer = { _ in heldWhenTheHostAnswered = values.all }

        try await store.registerOtp(itemID: "g", totp: totp)

        #expect(heldWhenTheHostAnswered.contains(PickyVaultStoredValue("g", .otp)))
        #expect(try values.read(itemID: "g", slot: .otp) == totp.normalizedLink)
        let update = try #require(host.sent(.updateVaultItem).first)
        #expect(update.patch == PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .notify, notifySeconds: 5))))
        // The seed never reaches the Host.
        #expect(!(try wire(host.commands)).contains(seedBase32))
        #expect(store.item(id: "g")?.otp == .registrationDefault)
    }

    @Test func anOtpTheHostRefusesTakesBackTheSeedAndLeavesThePassword() async throws {
        let (store, host, values) = makeStore()
        try values.write("pw", itemID: "g", slot: .password)
        store.apply(snapshot(1, items: [login("g")]))
        host.refusals[.updateVaultItem] = PickyVaultErrorCode.notFound

        await #expect(throws: PickyVaultStoreError.self) { try await store.registerOtp(itemID: "g", totp: totp) }
        #expect(values.all == [PickyVaultStoredValue("g", .password)])
        #expect(store.item(id: "g")?.otp == nil)
    }

    @Test func aKeychainThatCannotSaveTheSeedStopsTheRegistrationBeforeTheHostIsAsked() async {
        let values = Values()
        values.failsWrites = true
        let (store, host, _) = makeStore(values: values)
        store.apply(snapshot(1, items: [login("g")]))
        await #expect(throws: PickyVaultStoreError.keychain) { try await store.registerOtp(itemID: "g", totp: totp) }
        #expect(host.commands.isEmpty)
    }

    @Test func anOtpWithNoAnswerKeepsTheSeedUntilTheListShowsItOrALaterConnectionDoesNot() async throws {
        let (store, host, values) = makeStore(commandTimeout: .milliseconds(50))
        host.unanswered = [.updateVaultItem]
        try values.write("pw", itemID: "g", slot: .password)
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g")]))

        await #expect(throws: PickyVaultStoreError.timedOut) { try await store.registerOtp(itemID: "g", totp: totp) }
        // A list of the same connection may only be older than the registration.
        store.apply(snapshot(2, items: [login("g")]))
        await store.settleForTesting()
        #expect(try values.read(itemID: "g", slot: .otp) != nil)

        // After a reconnect the Host's list says everything it did: no OTP on the login, so the seed is nobody's.
        store.connectionLost()
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g")]))
        await store.settleForTesting()
        #expect(values.all == [PickyVaultStoredValue("g", .password)])
    }

    @Test func anOtpTheListShowsKeepsItsSeedAndAnOtpTheHostAcceptedLaterIsConfirmedByTheList() async throws {
        let (store, host, values) = makeStore(commandTimeout: .milliseconds(50))
        host.unanswered = [.updateVaultItem]
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g")]))
        await #expect(throws: PickyVaultStoreError.timedOut) { try await store.registerOtp(itemID: "g", totp: totp) }

        // The Host had taken it after all.
        store.apply(snapshot(2, items: [login("g", otp: .registrationDefault)]))
        store.connectionLost()
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g", otp: .registrationDefault)]))
        await store.settleForTesting()
        #expect(try values.read(itemID: "g", slot: .otp) != nil)
    }

    @Test func aSeedWrittenForARegistrationStillWaitingIsNotTakenForALeftOverWhenAListWithoutItArrives() async throws {
        let (store, host, values) = makeStore()
        store.connectionStarted()
        // The Host's first list reaches the app while its answer to the registration has not.
        host.onAnswer = { _ in store.apply(self.snapshot(1, items: [self.login("g")])) }

        try await store.registerOtp(itemID: "g", totp: totp)
        await store.settleForTesting()
        #expect(try values.read(itemID: "g", slot: .otp) != nil)

        store.apply(snapshot(2, items: [login("g", otp: .registrationDefault)]))
        await store.settleForTesting()
        #expect(try values.read(itemID: "g", slot: .otp) != nil)
    }

    @Test func theFirstListOfAConnectionClearsWhatNobodyOwnsAndKeepsWhatTheListNames() async throws {
        let (store, _, values) = makeStore()
        try values.write("pw", itemID: "g", slot: .password)
        try values.write(totp.normalizedLink, itemID: "g", slot: .otp) // the login has no OTP on the Host: a leftover
        try values.write("pw", itemID: "h", slot: .password)
        try values.write(totp.normalizedLink, itemID: "h", slot: .otp)
        try values.write("t", itemID: "ghost", slot: .token)
        try values.write("pw", itemID: "ghost", slot: .password)
        try values.write(totp.normalizedLink, itemID: "ghost", slot: .otp)
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g"), login("h", otp: .registrationDefault)]))
        await store.settleForTesting()

        #expect(values.all == [
            PickyVaultStoredValue("g", .password), PickyVaultStoredValue("h", .password), PickyVaultStoredValue("h", .otp),
        ])
    }

    @Test func removingTheOtpDeletesTheSeedOnlyAfterTheHostTookTheRemovalAndARefusalKeepsIt() async throws {
        let (store, host, values) = makeStore()
        try values.write("pw", itemID: "g", slot: .password)
        try values.write(totp.normalizedLink, itemID: "g", slot: .otp)
        store.apply(snapshot(1, items: [login("g", otp: .registrationDefault)]))
        var heldWhenTheHostAnswered: Set<PickyVaultStoredValue> = []
        host.onAnswer = { _ in heldWhenTheHostAnswered = values.all }

        host.refusals[.updateVaultItem] = PickyVaultErrorCode.writeFailed
        await #expect(throws: PickyVaultStoreError.self) { try await store.removeOtp(itemID: "g") }
        #expect(values.all.contains(PickyVaultStoredValue("g", .otp)))
        #expect(store.item(id: "g")?.otp != nil)

        host.refusals[.updateVaultItem] = nil
        try await store.removeOtp(itemID: "g")
        #expect(heldWhenTheHostAnswered.contains(PickyVaultStoredValue("g", .otp)))
        #expect(values.all == [PickyVaultStoredValue("g", .password)])
        let removal = try #require(host.sent(.updateVaultItem).last)
        #expect(removal.patch == PickyVaultItemPatch(otp: .remove))
    }

    @Test func removingAnItemDeletesEverySecretItHeld() async throws {
        let (store, _, values) = makeStore()
        try values.write("pw", itemID: "g", slot: .password)
        try values.write(totp.normalizedLink, itemID: "g", slot: .otp)
        try values.write("other", itemID: "a", slot: .token)
        store.apply(snapshot(1, items: [login("g", otp: .registrationDefault), item("a")]))

        try await store.removeItem("g")
        #expect(values.all == [PickyVaultStoredValue("a", .token)])
    }

    @Test func aLoginWhoseSeedThisMacLacksIsFlaggedAndAddingItAgainKeepsTheApprovalItHad() async throws {
        let (store, host, values) = makeStore()
        try values.write("pw", itemID: "g", slot: .password)
        let kept = PickyVaultOtpSettings(approval: .notify, notifySeconds: 10)
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g", otp: kept)]))
        await store.settleForTesting()
        #expect(store.itemsWithoutOtp == ["g"] && store.itemsWithoutValue.isEmpty)

        try await store.registerOtp(itemID: "g", totp: totp, settings: kept)
        await store.settleForTesting()
        #expect(store.itemsWithoutOtp.isEmpty)
        let update = try #require(host.sent(.updateVaultItem).first)
        #expect(update.patch == PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(kept))))
    }

    // MARK: - An OTP an agent asked to register

    private func waitForAnswer(_ store: PickyVaultStore, _ host: Host, _ type: PickyCommandType) async {
        for _ in 0..<300 {
            await store.settleForTesting()
            if !host.sent(type).isEmpty { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    @Test func anOtpAnAgentAskedForIsReadFromTheImageKeptAndAnsweredWithOnlyWhoItIsFor() async throws {
        let (store, host, values) = makeStore()
        let file = try PickyVaultTestQR.writeFile(for: totp.normalizedLink)
        defer { try? FileManager.default.removeItem(at: file) }
        store.connectionStarted()

        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e1", itemId: "g", imagePath: file.path)))
        await waitForAnswer(store, host, .completeVaultOtpEnroll)

        let answer = try #require(host.sent(.completeVaultOtpEnroll).first)
        #expect(answer.requestId == "e1" && answer.issuer == "GitHub" && answer.account == "me@example.com" && answer.errorCode == nil)
        #expect(!(try wire(host.commands)).contains(seedBase32))
        #expect(try values.read(itemID: "g", slot: .otp) == totp.normalizedLink)
        // The image is the Host's: the app only reads it.
        #expect(FileManager.default.fileExists(atPath: file.path))

        // The Host's list arrives before the login shows its OTP: the seed is the item's, not a leftover.
        store.apply(snapshot(1, items: [login("g")]))
        await store.settleForTesting()
        #expect(try values.read(itemID: "g", slot: .otp) != nil)
    }

    @Test func aPageWithoutAQrCodeAndAQrThatIsNotAnOtpKeyAreAnsweredAsSuchAndStoreNothing() async throws {
        let (store, host, values) = makeStore()
        let blank = try PickyVaultTestQR.blankFile()
        let web = try PickyVaultTestQR.writeFile(for: "https://example.com/setup")
        let hotp = try PickyVaultTestQR.writeFile(for: "otpauth://hotp/x?secret=JBSWY3DP&counter=1")
        defer { for url in [blank, web, hotp] { try? FileManager.default.removeItem(at: url) } }

        for (index, file) in [blank, web, hotp].enumerated() {
            store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e\(index)", itemId: "g", imagePath: file.path)))
        }
        for _ in 0..<300 where host.sent(.completeVaultOtpEnroll).count < 3 {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(10))
        }
        let codes = Dictionary(uniqueKeysWithValues: host.sent(.completeVaultOtpEnroll).compactMap { command in command.requestId.map { ($0, command.errorCode) } })
        #expect(codes["e0"] == PickyVaultOtpEnrollErrorCode.noQR)
        #expect(codes["e1"] == PickyVaultOtpEnrollErrorCode.unsupported)
        #expect(codes["e2"] == PickyVaultOtpEnrollErrorCode.unsupported)
        #expect(values.all.isEmpty)
    }

    @Test func aMissingImageIsAnsweredAsNoQrAndAKeychainThatCannotSaveIsAnsweredAsAKeychainFailure() async throws {
        let values = Values()
        let (store, host, _) = makeStore(values: values)
        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "gone", itemId: "g", imagePath: "/nonexistent/enroll.png")))
        await waitForAnswer(store, host, .completeVaultOtpEnroll)
        #expect(host.sent(.completeVaultOtpEnroll).first?.errorCode == PickyVaultOtpEnrollErrorCode.noQR)

        values.failsWrites = true
        let file = try PickyVaultTestQR.writeFile(for: totp.normalizedLink)
        defer { try? FileManager.default.removeItem(at: file) }
        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "locked", itemId: "g", imagePath: file.path)))
        for _ in 0..<300 where host.sent(.completeVaultOtpEnroll).count < 2 {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(host.sent(.completeVaultOtpEnroll).last?.errorCode == PickyVaultOtpEnrollErrorCode.keychainFailed)
    }

    @Test func aRegistrationRequestFromAnEarlierConnectionIsNotAnsweredOnTheNextOne() async throws {
        let (store, host, _) = makeStore()
        let file = try PickyVaultTestQR.writeFile(for: totp.normalizedLink)
        defer { try? FileManager.default.removeItem(at: file) }
        store.connectionStarted()
        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e1", itemId: "g", imagePath: file.path)))
        store.connectionLost()
        store.connectionStarted()
        await store.settleForTesting()
        #expect(host.sent(.completeVaultOtpEnroll).isEmpty)
    }

    @Test func aRegistrationForALoginThatHasAnOtpOrJustGotOneKeepsTheSeedItHasAndIsRefused() async throws {
        let (store, host, values) = makeStore()
        let first = try PickyVaultTestQR.writeFile(for: totp.normalizedLink)
        let other = try PickyVaultTestQR.writeFile(for: "otpauth://totp/Other:x?secret=JBSWY3DPEHPK3PXP&issuer=Other")
        defer { for url in [first, other] { try? FileManager.default.removeItem(at: url) } }
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g", otp: .registrationDefault), login("h")]))
        try values.write("existing-link", itemID: "g", slot: .otp)

        // The list already shows an OTP for g: the seed it has is not overwritten.
        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e1", itemId: "g", imagePath: first.path)))
        await waitForAnswer(store, host, .completeVaultOtpEnroll)
        #expect(host.sent(.completeVaultOtpEnroll).first?.errorCode == PickyVaultOtpEnrollErrorCode.unsupported)
        #expect(try values.read(itemID: "g", slot: .otp) == "existing-link")

        // h takes the first registration; a second one before the list shows the OTP does not replace its seed.
        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e2", itemId: "h", imagePath: first.path)))
        for _ in 0..<300 where host.sent(.completeVaultOtpEnroll).count < 2 {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(10))
        }
        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e3", itemId: "h", imagePath: other.path)))
        for _ in 0..<300 where host.sent(.completeVaultOtpEnroll).count < 3 {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(10))
        }
        let answers = host.sent(.completeVaultOtpEnroll)
        #expect(answers.first { $0.requestId == "e2" }?.issuer == "GitHub")
        #expect(answers.first { $0.requestId == "e3" }?.errorCode == PickyVaultOtpEnrollErrorCode.unsupported)
        #expect(try values.read(itemID: "h", slot: .otp) == totp.normalizedLink)
    }

    @Test func aSeedWrittenForAnAgentsRegistrationTheHostNeverAttachedIsDeletedWithoutAReconnect() async throws {
        let (store, host, values) = makeStore(otpEnrollGrace: .milliseconds(300))
        let file = try PickyVaultTestQR.writeFile(for: totp.normalizedLink)
        defer { try? FileManager.default.removeItem(at: file) }
        try values.write("pw", itemID: "g", slot: .password)
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g")]))

        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e1", itemId: "g", imagePath: file.path)))
        await waitForAnswer(store, host, .completeVaultOtpEnroll)
        // The Host publishes the list when it attaches the OTP; one without it right after the answer is not yet the verdict.
        store.apply(snapshot(2, items: [login("g")]))
        await store.settleForTesting()
        #expect(values.all.contains(PickyVaultStoredValue("g", .otp)))

        // The turn stopped, so the OTP never came: once the wait is over the seed goes, with no new connection and no new list.
        for _ in 0..<300 where values.all.contains(PickyVaultStoredValue("g", .otp)) {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(values.all == [PickyVaultStoredValue("g", .password)])
    }

    @Test func aSeedWrittenForAnAgentsRegistrationTheHostAttachedIsKeptAfterTheWait() async throws {
        let (store, host, values) = makeStore(otpEnrollGrace: .milliseconds(150))
        let file = try PickyVaultTestQR.writeFile(for: totp.normalizedLink)
        defer { try? FileManager.default.removeItem(at: file) }
        store.connectionStarted()
        store.apply(snapshot(1, items: [login("g")]))

        store.apply(.otpEnrollRequested(PickyVaultOtpEnrollRequest(requestId: "e1", itemId: "g", imagePath: file.path)))
        await waitForAnswer(store, host, .completeVaultOtpEnroll)
        store.apply(snapshot(2, items: [login("g", otp: .registrationDefault)]))
        try await Task.sleep(for: .milliseconds(500))
        await store.settleForTesting()

        #expect(try values.read(itemID: "g", slot: .otp) == totp.normalizedLink)
    }

    // MARK: - The Host asks for a password or a code

    // MARK: - Keeping a value the Host hands over (picky vault-add)

    private func storeRequest(_ id: String, item: String, field: String = PickyVaultValueField.token, value: String = "handed-over-value") -> PickyVaultEvent {
        .valueStoreRequested(PickyVaultValueStoreRequest(requestId: id, itemId: item, field: field, value: value))
    }

    @Test func aValueTheHostHandsOverIsKeptInItsSlotAndTheAnswerCarriesNothingOfIt() async throws {
        let (store, host, values) = makeStore()
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("t", enabled: false), item("l", name: "GitHub", enabled: false)]))
        store.apply(storeRequest("r1", item: "t"))
        store.apply(storeRequest("r2", item: "l", field: PickyVaultValueField.password, value: " spaced password "))
        await waitForHost(host, toReceive: .completeVaultValueStore, in: store)
        await store.settleForTesting()

        #expect(try values.read(itemID: "t", slot: .token) == "handed-over-value")
        // A password is kept as it came: a space at its end may be part of it.
        #expect(try values.read(itemID: "l", slot: .password) == " spaced password ")
        let answers = host.sent(.completeVaultValueStore)
        #expect(Set(answers.map(\.requestId)) == ["r1", "r2"])
        #expect(answers.allSatisfy { $0.errorCode == nil && $0.value == nil })
        for command in host.commands {
            let wire = String(decoding: try JSONEncoder.pickyAgentProtocolEncoder().encode(command), as: UTF8.self)
            #expect(!wire.contains("handed-over-value") && !wire.contains("spaced password"))
        }
    }

    @Test func aKeychainThatWillNotTakeTheValueIsAnsweredAsAFailureSoTheHostRemovesTheItem() async throws {
        let values = Values()
        values.failsWrites = true
        let (store, host, _) = makeStore(values: values)
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("t", enabled: false)]))
        store.apply(storeRequest("r1", item: "t"))
        await waitForHost(host, toReceive: .completeVaultValueStore, in: store)

        let answer = try #require(host.sent(.completeVaultValueStore).first)
        #expect(answer.requestId == "r1" && answer.errorCode == PickyVaultValueErrorCode.keychainFailed)
        #expect(values.all.isEmpty)
    }

    /// The Host waits a bounded time. When it gave up and removed the item while the Keychain was being written, the value is nobody's.
    @Test func aValueKeptForAnItemTheHostRemovedMeanwhileIsDeletedAndAnsweredAsAFailure() async throws {
        let (store, host, values) = makeStore()
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("t", enabled: false)]))
        store.apply(storeRequest("r1", item: "t"))
        store.apply(snapshot(2, items: []))
        await waitForHost(host, toReceive: .completeVaultValueStore, in: store)
        await store.settleForTesting()

        #expect(host.sent(.completeVaultValueStore).first?.errorCode == PickyVaultValueErrorCode.keychainFailed)
        #expect(values.all.isEmpty)
    }

    /// The request can reach the app before the list that shows the new item. The cleanup of values without an item must not take it.
    @Test func aValueKeptBeforeTheListShowsItsItemSurvivesTheCleanupAndStaysOnceListed() async throws {
        let (store, host, values) = makeStore()
        try values.write("other", itemID: "a")
        store.connectionStarted()
        store.apply(snapshot(1, items: [item("a")]))
        await store.settleForTesting()
        store.apply(storeRequest("r1", item: "t"))
        await waitForHost(host, toReceive: .completeVaultValueStore, in: store)
        // "a" leaves the list, which runs the cleanup while "t" is still not listed.
        store.apply(snapshot(2, items: []))
        await store.settleForTesting()
        #expect(values.itemIDs == ["t"])
        #expect(host.sent(.completeVaultValueStore).first?.errorCode == nil)

        store.apply(snapshot(3, items: [item("t")]))
        await store.settleForTesting()
        #expect(try values.read(itemID: "t", slot: .token) == "handed-over-value")
        #expect(store.itemsWithoutValue.isEmpty)
    }

    @Test func aLoginsPasswordIsAnsweredFromItsOwnSlot() async throws {
        let (store, host, values) = makeStore()
        try values.write("the-token", itemID: "g", slot: .token)
        try values.write("the-password", itemID: "g", slot: .password)
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "g", field: PickyVaultValueField.password)))
        await settle(store, host, expecting: 1)

        let answer = try #require(host.sent(.completeVaultValueRequest).first)
        #expect(answer.value == .string("the-password") && answer.errorCode == nil && answer.expiresInSeconds == nil)
    }

    @Test func anOtpCodeIsAnsweredAsTheCodeTheSeedMakesNowWithTheSecondsItHoldsAndNeverTheSeed() async throws {
        let (store, host, values) = makeStore()
        try values.write(totp.normalizedLink, itemID: "g", slot: .otp)

        let before = Date()
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "r1", itemId: "g", field: PickyVaultValueField.otpCode)))
        await settle(store, host, expecting: 1)
        let after = Date()

        let answer = try #require(host.sent(.completeVaultValueRequest).first)
        guard case .string(let code)? = answer.value else { Issue.record("no code"); return }
        #expect(code.count == 6 && code.allSatisfy(\.isNumber))
        #expect([totp.code(at: before), totp.code(at: after)].contains(code))
        #expect((1...30).contains(try #require(answer.expiresInSeconds)))
        let frame = String(decoding: try JSONEncoder.pickyAgentProtocolEncoder().encode(answer), as: UTF8.self)
        #expect(!frame.contains(seedBase32) && !frame.contains("otpauth"))
    }

    @Test func anOtpWithoutASeedOrWithOneThatIsNoKeyIsAnsweredAsMissingAndAnUnreadableKeychainAsAFailure() async throws {
        let values = Values()
        let (store, host, _) = makeStore(values: values)
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "none", itemId: "g", field: PickyVaultValueField.otpCode)))
        try values.write("otpauth://hotp/x?secret=JBSWY3DP&counter=1", itemID: "broken", slot: .otp)
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "broken", itemId: "broken", field: PickyVaultValueField.otpCode)))
        await settle(store, host, expecting: 2)
        let answers = Dictionary(uniqueKeysWithValues: host.sent(.completeVaultValueRequest).compactMap { command in command.requestId.map { ($0, command.errorCode) } })
        #expect(answers["none"] == PickyVaultValueErrorCode.missing && answers["broken"] == PickyVaultValueErrorCode.missing)

        values.failsReads = true
        store.apply(.valueRequested(PickyVaultValueRequest(requestId: "locked", itemId: "g", field: PickyVaultValueField.otpCode)))
        await settle(store, host, expecting: 3)
        #expect(host.sent(.completeVaultValueRequest).last?.errorCode == PickyVaultValueErrorCode.keychainFailed)
    }

    // MARK: - The user reads their own value

    @Test func theUserCanReadTheirOwnTokenOrPasswordAndAnItemWithoutOneReadsAsNone() async throws {
        let (store, _, values) = makeStore()
        try values.write("the-password", itemID: "g", slot: .password)
        try values.write("the-token", itemID: "a", slot: .token)
        store.apply(snapshot(1, items: [login("g"), item("a"), item("b")]))

        #expect(try await store.readValue(of: "g") == "the-password")
        #expect(try await store.readValue(of: "a") == "the-token")
        #expect(try await store.readValue(of: "b") == nil)
        values.failsReads = true
        await #expect(throws: PickyVaultStoreError.keychain) { try await store.readValue(of: "a") }
    }

    @Test func theOtpSetupOfALoginIsReadForItsCodeAndNoSeedMeansNone() async throws {
        let (store, _, values) = makeStore()
        try values.write(totp.normalizedLink, itemID: "g", slot: .otp)
        #expect(await store.otpSetup(of: "g") == totp)
        #expect(await store.otpSetup(of: "none") == nil)
    }

    // MARK: - Remembered permissions of a login

    @Test func takingBackOnePermissionLeavesTheOtherOfTheSameSession() async throws {
        let (store, host, _) = makeStore()
        let when = Date(timeIntervalSince1970: 0)
        store.apply(PickyVaultSnapshot(revision: 1, items: [login("g", otp: .registrationDefault)], grants: [
            PickyVaultGrant(itemId: "g", sessionId: "s", secret: .primary, createdAt: when),
            PickyVaultGrant(itemId: "g", sessionId: "s", secret: .otp, createdAt: when),
        ], notices: []))

        try await store.revokeGrant(itemID: "g", sessionID: "s", secret: .otp)
        #expect(host.sent(.revokeVaultGrant).first?.secret == .otp)
        #expect(store.grants.map(\.secret) == [.primary])

        try await store.revokeGrant(itemID: "g", sessionID: "s")
        #expect(host.sent(.revokeVaultGrant).last?.secret == nil)
        #expect(store.grants.isEmpty)
    }
}

private extension PickyCommandEnvelope {
    /// The id of the Vault item a `createVaultItem` command carries.
    var itemDraftID: String? {
        if case .vault(let draft)? = item { return draft.id }
        return nil
    }
}
