//
//  PickyVaultImportStoreTests.swift
//  PickyTests
//
//  Writing an import (docs/vault-implementation.md 11.4): a new login's password goes to the Keychain first and the Host is sent
//  the items in batches of 500; what the Host rejects loses its value again; an update changes only the Keychain; the cleanup of
//  values the Host has no item for leaves an import under way alone; and an import that is stopped or loses its connection leaves
//  no value behind that a cleanup would not take. The Host is a closure that answers like the real one, or holds its answer.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyVaultImportStoreTests {
    private nonisolated final class Values: PickyVaultValueStoring, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [PickyVaultStoredValue: String] = [:]

        func read(itemID: String, slot: PickyVaultValueSlot) throws -> String? {
            lock.lock(); defer { lock.unlock() }
            return stored[PickyVaultStoredValue(itemID, slot)]
        }

        func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws {
            lock.lock(); defer { lock.unlock() }
            stored[PickyVaultStoredValue(itemID, slot)] = value
        }

        func delete(itemID: String, slot: PickyVaultValueSlot) throws {
            lock.lock(); defer { lock.unlock() }
            stored[PickyVaultStoredValue(itemID, slot)] = nil
        }

        func storedValues() throws -> Set<PickyVaultStoredValue> {
            lock.lock(); defer { lock.unlock() }
            return Set(stored.keys)
        }
    }

    /// A Keychain that takes no value.
    private nonisolated final class BrokenValues: PickyVaultValueStoring, @unchecked Sendable {
        func read(itemID: String, slot: PickyVaultValueSlot) throws -> String? { nil }
        func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws { throw PickyVaultValueStoreError.keychain(-25308) }
        func delete(itemID: String, slot: PickyVaultValueSlot) throws {}
        func storedValues() throws -> Set<PickyVaultStoredValue> { [] }
    }

    /// The Host's side: records the commands and answers them, or keeps the answer of `createVaultItems` until the test gives it.
    private final class Host {
        var commands: [PickyCommandEnvelope] = []
        var holdsCreates = false
        /// Indices (in each batch) the Host rejects.
        var rejectedIndices: Set<Int> = []
        /// A code that refuses a whole `createVaultItems`.
        var refusesCreatesWith: String?
        /// Ids the Host does not have, which a `removeVaultItems` skips.
        var absentIDs: Set<String> = []
        /// After this many `removeVaultItems` the Host refuses the next ones.
        var refusesRemovesAfter: Int?
        private(set) var held: [PickyCommandEnvelope] = []
        weak var store: PickyVaultStore?

        func receive(_ command: PickyCommandEnvelope) {
            commands.append(command)
            guard PickyVaultCommandID.owns(command.id) else { return }
            if command.type == .createVaultItems, holdsCreates {
                held.append(command)
                return
            }
            answer(command)
        }

        func answer(_ command: PickyCommandEnvelope) {
            Task { @MainActor [weak self] in
                guard let self, let store = self.store else { return }
                if command.type == .removeVaultItems {
                    if let after = self.refusesRemovesAfter, self.removes().count > after {
                        _ = store.handleError(commandID: command.id, code: PickyVaultErrorCode.writeFailed, message: "refused")
                        return
                    }
                    var result = PickyVaultCommandResult(commandId: command.id, item: nil, uses: nil)
                    result.removed = (command.itemIds ?? []).filter { !self.absentIDs.contains($0) }
                    store.apply(.commandResult(result))
                } else if command.type == .createVaultItems {
                    if let code = self.refusesCreatesWith {
                        _ = store.handleError(commandID: command.id, code: code, message: "refused")
                        return
                    }
                    let drafts = command.items ?? []
                    let rejected = drafts.indices.filter { self.rejectedIndices.contains($0) }
                    let created = drafts.indices.filter { !self.rejectedIndices.contains($0) }.map { drafts[$0].id }
                    store.apply(.commandResult(PickyVaultCommandResult(
                        commandId: command.id, item: nil, uses: nil, created: created,
                        rejected: rejected.map { PickyVaultRejectedItem(index: $0, code: "vaultNameTaken") }
                    )))
                } else {
                    store.apply(.commandResult(PickyVaultCommandResult(commandId: command.id, item: nil, uses: nil)))
                }
            }
        }

        func releaseHeld() {
            let batch = held
            held = []
            for command in batch { answer(command) }
        }

        func creates() -> [PickyCommandEnvelope] { commands.filter { $0.type == .createVaultItems } }
        func removes() -> [PickyCommandEnvelope] { commands.filter { $0.type == .removeVaultItems } }
        var createdDrafts: [PickyVaultItemDraft] { creates().flatMap { $0.items ?? [] } }
    }

    private func makeStore() -> (PickyVaultStore, Host, Values) {
        let host = Host()
        let values = Values()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: values, commandTimeout: .seconds(5)))
        host.store = store
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: [], grants: [], notices: []))
        return (store, host, values)
    }

    private func plan(new count: Int, updates: [PickyVaultImportPlan.Update] = []) -> PickyVaultImportPlan {
        var plan = PickyVaultImportPlan()
        plan.new = (0..<count).map { PickyVaultImportPlan.NewLogin(name: "site\($0).example", host: "site\($0).example", username: "me", password: "import-secret-\($0)") }
        plan.updates = updates
        plan.read = count + updates.count
        return plan
    }

    private func waitForHost(_ host: Host, toHoldCreates count: Int, in store: PickyVaultStore) async {
        for _ in 0..<400 where host.creates().count < count {
            await store.settleForTesting()
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    // MARK: - Writing

    @Test func newLoginsAreSentOffWithTheirPasswordsKeptOnlyInTheKeychain() async throws {
        let (store, host, values) = makeStore()
        let outcome = await store.importLogins(plan(new: 3))
        await store.settleForTesting()

        #expect(outcome == PickyVaultImportOutcome(created: 3, updated: 0, failed: 0))
        let drafts = host.createdDrafts
        #expect(drafts.count == 3)
        #expect(drafts.allSatisfy { $0.kind == .login && $0.enabled == false })
        #expect(drafts.map(\.name) == ["site0.example", "site1.example", "site2.example"])
        // Each password is in the Keychain under the id the Host was given, and in no frame the Host got.
        for (index, draft) in drafts.enumerated() {
            #expect(try values.read(itemID: draft.id, slot: .password) == "import-secret-\(index)")
        }
        for command in host.commands {
            let wire = String(decoding: try JSONEncoder.pickyAgentProtocolEncoder().encode(command), as: UTF8.self)
            #expect(!wire.contains("import-secret"))
        }
    }

    /// The review's two menus are chosen once for the whole import, so a few hundred logins need no change row by row afterwards.
    @Test func newLoginsCarryTheSettingsChosenInTheReviewAndStillStartOff() async throws {
        let (store, host, _) = makeStore()
        _ = await store.importLogins(plan(new: 2), settings: PickyVaultImportSettings(subject: .main, approval: .askThenDeny(seconds: 60)))
        await store.settleForTesting()

        let drafts = host.createdDrafts
        #expect(drafts.count == 2)
        #expect(drafts.allSatisfy { $0.enabled == false && $0.subject == .main && $0.approval == .ask && $0.askTimeoutSeconds == 60 })

        // Left alone, the menus read what the Host would have chosen itself.
        _ = await store.importLogins(plan(new: 1))
        await store.settleForTesting()
        let plain = try #require(host.createdDrafts.last)
        #expect(plain.enabled == false && plain.subject == .both && plain.approval == .notify && plain.notifySeconds == 5 && plain.askTimeoutSeconds == nil)
    }

    @Test func aRejectedLoginLosesItsKeychainValueAndTheRestStay() async throws {
        let (store, host, values) = makeStore()
        host.rejectedIndices = [1]
        let outcome = await store.importLogins(plan(new: 3))
        await store.settleForTesting()

        #expect(outcome == PickyVaultImportOutcome(created: 2, updated: 0, failed: 1))
        let drafts = host.createdDrafts
        #expect(try values.read(itemID: drafts[0].id, slot: .password) != nil)
        #expect(try values.read(itemID: drafts[1].id, slot: .password) == nil)
        #expect(try values.read(itemID: drafts[2].id, slot: .password) != nil)
    }

    @Test func aWholeBatchTheHostRefusesLeavesNoValueAndStopsTheBatchesAfterIt() async throws {
        let (store, host, values) = makeStore()
        host.refusesCreatesWith = PickyVaultErrorCode.writeFailed
        let outcome = await store.importLogins(plan(new: PickyVaultStore.hostBatchLimit + 10))
        await store.settleForTesting()

        #expect(outcome.created == 0 && outcome.failed == PickyVaultStore.hostBatchLimit + 10)
        // The second batch was never sent, so nothing of it was written either.
        #expect(host.creates().count == 1)
        #expect(try values.storedValues().isEmpty)
    }

    @Test func manyLoginsGoInBatchesOfFiveHundred() async throws {
        let (store, host, _) = makeStore()
        var seen: [(Int, Int)] = []
        let outcome = await store.importLogins(plan(new: 1_203)) { done, total in seen.append((done, total)) }

        #expect(host.creates().map { $0.items?.count } == [500, 500, 203])
        #expect(outcome.created == 1_203 && outcome.failed == 0)
        #expect(seen.last.map { $0 == (1_203, 1_203) } == true)
        #expect(seen.first.map { $0 == (0, 1_203) } == true)
    }

    @Test func aPasswordTheKeychainWouldNotTakeKeepsThatLoginOutOfTheBatch() async throws {
        let host = Host()
        let broken = BrokenValues()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: broken, commandTimeout: .seconds(5)))
        host.store = store
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: [], grants: [], notices: []))

        let outcome = await store.importLogins(plan(new: 2))

        #expect(outcome == PickyVaultImportOutcome(created: 0, updated: 0, failed: 2))
        #expect(host.creates().isEmpty)
    }

    /// The reported loop: importing again from Chrome while the logins' passwords sat one Keychain item each, made by a build with
    /// another signature, asked for the login Keychain password once per kept login.
    @Test func importingAgainOverPasswordsAnotherSignatureKeptAsksTheUserNothing() async throws {
        let host = Host()
        let keychain = PickyVaultFakeKeychainItems()
        let values = PickyVaultKeychain(items: keychain)
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: values, commandTimeout: .seconds(5)))
        host.store = store
        let kept = (0..<300).map { index in
            PickyVaultItem(
                id: "kept-\(index)", name: "site\(index).example", kind: .login,
                target: PickyVaultTarget(hosts: ["site\(index).example"], username: "me"), enabled: false, createdAt: Date(timeIntervalSince1970: 0)
            )
        }
        // Half of them changed in Chrome since.
        for item in kept { keychain.addLegacy("\(item.id).password", "value-\(item.id)", trusted: false) }
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: kept, grants: [], notices: []))
        await store.settleForTesting()
        let candidates = kept.enumerated().map { index, item in
            PickyVaultImportCandidate(url: "https://site\(index).example/login", username: "me", password: index.isMultiple(of: 2) ? "value-\(item.id)" : "changed-\(index)")
        }

        let plan = await store.importPlan(for: candidates)
        #expect(plan.new.isEmpty && plan.updates.count + plan.unchanged.count == 300)
        let outcome = await store.importLogins(plan)
        await store.settleForTesting()

        #expect(outcome.failed == 0)
        #expect(keychain.questions == 0)
        #expect(host.creates().isEmpty)
        #expect(try values.read(itemID: "kept-1", slot: .password) == "changed-1")
        #expect(try values.read(itemID: "kept-2", slot: .password) == "value-kept-2")
        #expect(keychain.questions == 0)
        #expect(store.itemsWithoutValue.isEmpty)

        // The passwords are bundled now: the next import compares them all, still without a question.
        let again = await store.importPlan(for: candidates)
        #expect(again.unchanged.count == 300 && again.updates.isEmpty)
        #expect(keychain.questions == 0)
    }

    @Test func newLoginsCarryTheSourceTheyCameFromAndAnUpdateLeavesTheItemsOwn() async throws {
        let (store, host, values) = makeStore()
        let source = PickyVaultSource(kind: .chrome, label: "Personal")
        let listed = PickyVaultItem(id: "kept", name: "GitHub", kind: .login, target: PickyVaultTarget(hosts: ["github.com"], username: "me"), enabled: true, createdAt: Date(timeIntervalSince1970: 0))
        store.apply(PickyVaultSnapshot(revision: 2, items: [listed], grants: [], notices: []))
        try values.write("old", itemID: "kept", slot: .password)
        var mixed = plan(new: 2)
        mixed.updates = [PickyVaultImportPlan.Update(itemID: "kept", name: "GitHub", host: "github.com", username: "me", password: "new")]

        _ = await store.importLogins(mixed, source: source)
        await store.settleForTesting()

        #expect(host.createdDrafts.map(\.source) == [source, source])
        // The update touched the Keychain only: no command named the listed item, so it has no source.
        #expect(host.commands.allSatisfy { $0.type == .createVaultItems })
        #expect(store.item(id: "kept")?.source == nil)

        let (otherStore, otherHost, _) = makeStore()
        _ = await otherStore.importLogins(plan(new: 1), source: .file)
        _ = await otherStore.importLogins(plan(new: 1))
        #expect(otherHost.createdDrafts.map(\.source) == [.file, nil])
    }

    // MARK: - Removing the turned-off items of a source

    private let personal = PickyVaultSource(kind: .chrome, label: "Personal")

    /// `count` imported items of `personal` that are off, each with a password and an OTP seed in the Keychain, and one item in use.
    private func listImported(_ count: Int, in store: PickyVaultStore, values: Values, turnedOn: Set<String> = []) throws {
        var items = (0..<count).map { index in
            PickyVaultItem(
                id: "p\(index)", name: "site\(index).example", kind: .login,
                target: PickyVaultTarget(hosts: ["site\(index).example"], username: "me"),
                enabled: turnedOn.contains("p\(index)"), createdAt: Date(timeIntervalSince1970: 0), source: personal
            )
        }
        items.append(PickyVaultItem(id: "other-source", name: "Other", kind: .login, target: PickyVaultTarget(hosts: ["o.example"], username: "me"), enabled: false, createdAt: Date(timeIntervalSince1970: 0), source: .file))
        items.append(PickyVaultItem(id: "by-hand", name: "By hand", kind: .login, target: PickyVaultTarget(hosts: ["h.example"], username: "me"), enabled: false, createdAt: Date(timeIntervalSince1970: 0)))
        store.apply(PickyVaultSnapshot(revision: 2, items: items, grants: [], notices: []))
        for item in items {
            try values.write("secret-\(item.id)", itemID: item.id, slot: .password)
            try values.write("otpauth://totp/x?secret=ABC-\(item.id)", itemID: item.id, slot: .otp)
        }
    }

    @Test func removingAGroupSendsTheTurnedOffItemsOfThatSourceAndDeletesTheirKeychainValues() async throws {
        let (store, host, values) = makeStore()
        try listImported(3, in: store, values: values)

        let outcome = await store.removeDisabledItems(from: personal)
        await store.settleForTesting()

        #expect(outcome == PickyVaultStore.RemoveOutcome(removed: 3, failed: 0))
        #expect(host.removes().map { $0.itemIds ?? [] } == [["p0", "p1", "p2"]])
        // Their password and OTP seed are gone; another source's item and one added by hand keep theirs.
        let kept = Set(try values.storedValues().map(\.itemID))
        #expect(kept == ["other-source", "by-hand"])
        #expect(Set(store.items.map(\.id)) == ["other-source", "by-hand"])
    }

    @Test func anItemTurnedOnWhileTheConfirmationWasOpenIsNotRemoved() async throws {
        let (store, host, values) = makeStore()
        try listImported(3, in: store, values: values)
        // The list the user confirmed had three; before the removal runs the Host's list has p1 on.
        let turnedOn = store.items.map { item -> PickyVaultItem in
            var copy = item
            if item.id == "p1" { copy.enabled = true }
            return copy
        }
        store.apply(PickyVaultSnapshot(revision: 3, items: turnedOn, grants: [], notices: []))

        let outcome = await store.removeDisabledItems(from: personal)
        await store.settleForTesting()

        #expect(outcome == PickyVaultStore.RemoveOutcome(removed: 2, failed: 0))
        #expect(host.removes().map { $0.itemIds ?? [] } == [["p0", "p2"]])
        #expect(try values.read(itemID: "p1", slot: .password) == "secret-p1")
        #expect(store.item(id: "p1")?.enabled == true)
    }

    @Test func manyItemsGoInBatchesOfFiveHundredAndAnIdTheHostDoesNotHaveIsNotAFailure() async throws {
        let (store, host, values) = makeStore()
        try listImported(1_203, in: store, values: values)
        host.absentIDs = ["p7"]

        let outcome = await store.removeDisabledItems(from: personal)
        await store.settleForTesting()

        #expect(host.removes().map { $0.itemIds?.count } == [500, 500, 203])
        #expect(outcome == PickyVaultStore.RemoveOutcome(removed: 1_202, failed: 0))
    }

    @Test func aRefusedBatchStopsTheOnesAfterItAndKeepsTheValuesOfWhatWasNotRemoved() async throws {
        let (store, host, values) = makeStore()
        try listImported(1_203, in: store, values: values)
        host.refusesRemovesAfter = 1

        let outcome = await store.removeDisabledItems(from: personal)
        await store.settleForTesting()

        // The first batch went; the second was refused, and the third was never sent.
        #expect(host.removes().count == 2)
        #expect(outcome == PickyVaultStore.RemoveOutcome(removed: 500, failed: 703))
        #expect(try values.read(itemID: "p0", slot: .password) == nil)
        #expect(try values.read(itemID: "p1000", slot: .password) == "secret-p1000")
        #expect(store.visibleItems.filter { $0.source == personal }.count == 703)
    }

    @Test func aRemovalWithNothingToRemoveSendsNothing() async throws {
        let (store, host, values) = makeStore()
        try listImported(2, in: store, values: values, turnedOn: ["p0", "p1"])

        let outcome = await store.removeDisabledItems(from: personal)

        #expect(outcome == PickyVaultStore.RemoveOutcome())
        #expect(host.removes().isEmpty)
    }

    // MARK: - Updates

    @Test func anUpdateChangesOnlyTheKeychainValueOfAnItemThatIsStillListed() async throws {
        let (store, host, values) = makeStore()
        let listed = PickyVaultItem(id: "kept", name: "GitHub", kind: .login, target: PickyVaultTarget(hosts: ["github.com"], username: "me"), enabled: true, createdAt: Date(timeIntervalSince1970: 0))
        store.apply(PickyVaultSnapshot(revision: 2, items: [listed], grants: [], notices: []))
        try values.write("old-password", itemID: "kept", slot: .password)

        var plan = PickyVaultImportPlan()
        plan.updates = [
            PickyVaultImportPlan.Update(itemID: "kept", name: "GitHub", host: "github.com", username: "me", password: "new-password"),
            PickyVaultImportPlan.Update(itemID: "removed-meanwhile", name: "Gone", host: "gone.example", username: "me", password: "x"),
        ]
        let outcome = await store.importLogins(plan)
        await store.settleForTesting()

        #expect(outcome == PickyVaultImportOutcome(created: 0, updated: 1, failed: 1))
        #expect(try values.read(itemID: "kept", slot: .password) == "new-password")
        // The Host is told nothing, the item keeps its settings, and nothing was written for the item that is gone.
        #expect(host.commands.isEmpty)
        #expect(store.item(id: "kept") == listed)
        #expect(try values.read(itemID: "removed-meanwhile", slot: .password) == nil)
    }

    // MARK: - While it runs

    @Test func theCleanupOfValuesTheHostHasNoItemForLeavesAnImportUnderWayAlone() async throws {
        let (store, host, values) = makeStore()
        let other = PickyVaultItem(id: "other", name: "Other", kind: .login, target: PickyVaultTarget(hosts: ["o.example"], username: "me"), createdAt: Date(timeIntervalSince1970: 0))
        store.apply(PickyVaultSnapshot(revision: 2, items: [other], grants: [], notices: []))
        host.holdsCreates = true

        let running = Task { @MainActor in await store.importLogins(plan(new: 4)) }
        await waitForHost(host, toHoldCreates: 1, in: store)
        let ids = host.createdDrafts.map(\.id)
        #expect(ids.count == 4)
        #expect(try ids.allSatisfy { try values.read(itemID: $0, slot: .password) != nil })

        // Removing an item runs the cleanup that deletes the values of items the Host does not list.
        host.holdsCreates = true
        try await store.removeItem("other")
        await store.settleForTesting()
        #expect(try ids.allSatisfy { try values.read(itemID: $0, slot: .password) != nil })

        host.releaseHeld()
        let outcome = await running.value
        #expect(outcome.created == 4)
        await store.settleForTesting()
        #expect(try ids.allSatisfy { try values.read(itemID: $0, slot: .password) != nil })
    }

    @Test func closingTheWindowStopsBeforeTheNextBatchAndLeavesNothingBehindForTheRest() async throws {
        let (store, host, values) = makeStore()
        host.holdsCreates = true
        let total = PickyVaultStore.hostBatchLimit * 2 + 5

        let running = Task { @MainActor in await store.importLogins(plan(new: total)) }
        await waitForHost(host, toHoldCreates: 1, in: store)
        running.cancel()
        host.holdsCreates = false
        host.releaseHeld()
        let outcome = await running.value
        await store.settleForTesting()

        // The batch the Host had is made; the rest was never written to the Keychain or sent.
        #expect(host.creates().count == 1)
        #expect(outcome.created == PickyVaultStore.hostBatchLimit)
        #expect(outcome.failed == total - PickyVaultStore.hostBatchLimit)
        #expect(try values.storedValues().count == PickyVaultStore.hostBatchLimit)
        #expect(Set(try values.storedValues().map(\.itemID)) == Set(host.createdDrafts.map(\.id)))
    }

    @Test func aConnectionThatEndsBeforeTheHostAnswersLeavesValuesTheNextConnectionsFirstListClears() async throws {
        let (store, host, values) = makeStore()
        host.holdsCreates = true

        let running = Task { @MainActor in await store.importLogins(plan(new: 3)) }
        await waitForHost(host, toHoldCreates: 1, in: store)
        store.connectionLost()
        let outcome = await running.value

        // No answer came: the Host may have the items, so the values wait for its next list.
        #expect(outcome.created == 0 && outcome.failed == 3)
        #expect(try values.storedValues().count == 3)

        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: [], grants: [], notices: []))
        await store.settleForTesting()
        #expect(try values.storedValues().isEmpty)
    }

    @Test func valuesWrittenByAnAppThatQuitMidImportAreCleanedByTheFirstListOfTheNextRun() async throws {
        // A new process has no memory of the import; the Keychain still holds what the batch wrote.
        let values = Values()
        try values.write("orphan", itemID: "a1000000-0000-4000-8000-000000000009", slot: .password)
        let store = PickyVaultStore(environment: .init(send: { _ in }, log: { _ in }, values: values))
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: [], grants: [], notices: []))
        await store.settleForTesting()

        #expect(try values.storedValues().isEmpty)
    }
}
