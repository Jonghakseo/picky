//
//  PickyVaultKeychainTests.swift
//  PickyTests
//
//  The bundle of Vault's values (PickyVaultKeychain): it asks the user at most what one item asks, and the values kept one item each
//  before move into it without a question. The Keychain is a fake that counts the questions the real one would put to the user: a
//  read of an item this build is not on the access list of asks (and is allowed once); without asking it fails; such an item cannot
//  be deleted by this build.
//

import Foundation
import Security
import Testing
@testable import Picky

nonisolated final class PickyVaultFakeKeychainItems: PickyVaultKeychainItems, @unchecked Sendable {
    private struct Item {
        var data: Data
        var index: Data?
        /// Whether this build is on the item's access list.
        var trusted: Bool
        var modified: Int64 = 0
    }

    private let lock = NSLock()
    private var bundle: Item?
    private var legacy: [String: Item] = [:]
    private var asked = 0
    private var quiet = 0
    private var clock: Int64 = 1_000

    /// How many times the Keychain asked the user.
    var questions: Int { locked { asked } }
    /// How many calls ran with the Keychain's prompts turned off.
    var callsWithoutPrompts: Int { locked { quiet } }
    var legacyLeft: Set<String> { locked { Set(legacy.keys) } }

    /// An item of before, made (or written again) by this build (`trusted`) or by one with another signature.
    func addLegacy(_ account: String, _ value: String, trusted: Bool) {
        locked {
            clock += 1
            legacy[account] = Item(data: Data(value.utf8), trusted: trusted, modified: clock)
        }
    }

    /// Whether the user answers the bundle's question with "Always Allow", which puts this build on its access list.
    var alwaysAllowsBundle = false

    /// Whether the Keychain refuses to delete old items, even ones this build may read.
    var refusesLegacyDeletes = false
    /// Runs once, after the next listing of the old items and before the caller gets it: another call in between.
    var afterNextLegacyListing: (() throws -> Void)?
    /// The names in the bundle.
    var bundled: Set<String> {
        get throws { try JSONDecoder().decode(PickyVaultBundleIndex.self, from: bundleIndex() ?? Data("{}".utf8)).accounts }
    }

    /// Whether the Keychain refuses to write the bundle.
    var refusesBundleWrites = false

    /// The bundle as another build left it.
    func distrustBundle() {
        locked { bundle?.trusted = false }
    }

    func bundleIndex() throws -> Data? {
        locked { bundle.map { $0.index ?? Data() } }
    }

    func bundleValues(askingUser: Bool) throws -> Data? {
        try locked {
            if !askingUser { quiet += 1 }
            guard let bundle else { return nil }
            try ask(trusted: bundle.trusted, askingUser: askingUser)
            if alwaysAllowsBundle { self.bundle?.trusted = true }
            return bundle.data
        }
    }

    func saveBundle(values: Data, index: Data) throws {
        try locked {
            if refusesBundleWrites { throw PickyVaultValueStoreError.keychain(errSecIO) }
            bundle = Item(data: values, index: index, trusted: bundle?.trusted ?? true)
        }
    }

    func saveBundleIndex(_ index: Data) throws {
        locked {
            if bundle == nil { bundle = Item(data: Data("{}".utf8), trusted: true) }
            bundle?.index = index
        }
    }

    func legacyItems() throws -> [String: Int64] {
        let listed = locked { legacy.mapValues(\.modified) }
        if let between = afterNextLegacyListing {
            afterNextLegacyListing = nil
            try between()
        }
        return listed
    }

    func readLegacy(_ account: String, askingUser: Bool) throws -> String? {
        try locked {
            if !askingUser { quiet += 1 }
            guard let item = legacy[account] else { return nil }
            try ask(trusted: item.trusted, askingUser: askingUser)
            return String(decoding: item.data, as: UTF8.self)
        }
    }

    func deleteLegacy(_ account: String) -> Bool {
        locked {
            quiet += 1
            guard let item = legacy[account] else { return true }
            guard item.trusted, !refusesLegacyDeletes else { return false }
            legacy[account] = nil
            return true
        }
    }

    private func ask(trusted: Bool, askingUser: Bool) throws {
        guard !trusted else { return }
        guard askingUser else { throw PickyVaultValueStoreError.needsUser }
        asked += 1
    }

    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }
}

struct PickyVaultKeychainTests {
    private func makeStore() -> (PickyVaultKeychain, PickyVaultFakeKeychainItems) {
        let items = PickyVaultFakeKeychainItems()
        return (PickyVaultKeychain(items: items), items)
    }

    @Test func manyValuesAnotherSignatureKeptAskNothingWhenComparedOrMoved() throws {
        let (store, keychain) = makeStore()
        let ids = (0..<300).map { "item-\($0)" }
        for id in ids { keychain.addLegacy("\(id).password", "value-\(id)", trusted: false) }

        store.migrateLegacyValues()
        #expect(try store.readMany(itemIDs: ids, slot: .password).isEmpty)
        // Still listed, so the Hub does not flag them as having no value.
        #expect(try store.storedValues() == Set(ids.map { PickyVaultStoredValue($0, .password) }))
        #expect(keychain.questions == 0)
    }

    @Test func theStartMovesWhatItCanReadWithoutAskingAndLeavesTheRest() throws {
        let (store, keychain) = makeStore()
        keychain.addLegacy("a.password", "value-a", trusted: true)
        keychain.addLegacy("a.otp", "otpauth://totp/x?issuer=Example", trusted: true)
        keychain.addLegacy("b.token", "tok-b", trusted: false)

        store.migrateLegacyValues()

        #expect(keychain.questions == 0)
        #expect(keychain.legacyLeft == ["b.token"])
        #expect(try store.readMany(itemIDs: ["a", "b"], slot: .password) == ["a": "value-a"])
        #expect(try store.read(itemID: "a", slot: .otp) == "otpauth://totp/x?issuer=Example")
        #expect(try store.storedValues() == [PickyVaultStoredValue("a", .password), PickyVaultStoredValue("a", .otp), PickyVaultStoredValue("b", .token)])
        #expect(keychain.questions == 0)
    }

    @Test func aValueOnlyAnotherSignatureCanReadAsksOnceWhenUsedAndNeverAgain() throws {
        let (store, keychain) = makeStore()
        keychain.addLegacy("b.token", "tok-b", trusted: false)
        store.migrateLegacyValues()

        #expect(try store.read(itemID: "b", slot: .token) == "tok-b")
        #expect(keychain.questions == 1)
        #expect(try store.read(itemID: "b", slot: .token) == "tok-b")
        store.migrateLegacyValues()
        #expect(try store.read(itemID: "b", slot: .token) == "tok-b")
        #expect(keychain.questions == 1)
    }

    @Test func aDeletedValueDoesNotComeBackFromAnOldItemThisBuildCannotDelete() throws {
        let (store, keychain) = makeStore()
        keychain.addLegacy("b.password", "old", trusted: false)

        // An import's update writes without reading the old value.
        try store.write("new", itemID: "b", slot: .password)
        #expect(try store.read(itemID: "b", slot: .password) == "new")
        try store.delete([PickyVaultStoredValue("b", .password)])

        #expect(try store.read(itemID: "b", slot: .password) == nil)
        #expect(try store.storedValues().isEmpty)
        store.migrateLegacyValues()
        #expect(try store.storedValues().isEmpty)
        #expect(keychain.questions == 0)
    }

    /// After a downgrade (or with the release running next to a debug build) a build of before writes the value as its own item again.
    @Test func aValueABuildOfBeforeWroteAgainWinsOverTheBundle() throws {
        let (store, keychain) = makeStore()
        keychain.addLegacy("a.token", "first", trusted: true)
        store.migrateLegacyValues()
        #expect(keychain.legacyLeft.isEmpty)

        keychain.addLegacy("a.token", "typed-again", trusted: true)
        #expect(try store.read(itemID: "a", slot: .token) == "typed-again")
        #expect(keychain.legacyLeft.isEmpty)

        // One this build may not read waits for a use, which asks for that one item; a comparison leaves it out.
        keychain.addLegacy("a.token", "typed-once-more", trusted: false)
        store.migrateLegacyValues()
        #expect(try store.readMany(itemIDs: ["a"], slot: .token).isEmpty)
        #expect(keychain.questions == 0)
        #expect(try store.read(itemID: "a", slot: .token) == "typed-once-more")
        #expect(keychain.questions == 1)
        #expect(try store.read(itemID: "a", slot: .token) == "typed-once-more")
        #expect(keychain.questions == 1)
    }

    /// The prompt switch is the whole process's, so a start with hundreds of old items it can neither read nor delete must not turn
    /// it off hundreds of times.
    @Test func laterStartsDoNotRetryEveryOldItemThisBuildWasRefused() throws {
        let (store, keychain) = makeStore()
        let ids = (0..<200).map { "item-\($0)" }
        for id in ids { keychain.addLegacy("\(id).password", "value-\(id)", trusted: false) }
        store.migrateLegacyValues()
        // An import's updates take them over; the old items stay, this build may not delete them.
        let takenOver = ids.map { PickyVaultStoredValue($0, .password) }
        try store.write(Dictionary(uniqueKeysWithValues: takenOver.map { ($0, "new-\($0.itemID)") }))
        #expect(keychain.legacyLeft.count == 200)

        // Each start: one look at the bundle and one refused delete.
        let before = keychain.callsWithoutPrompts
        store.migrateLegacyValues()
        store.migrateLegacyValues()
        #expect(keychain.callsWithoutPrompts - before <= 4)
        // A write reads the bundle back once without asking, and does not try the refused delete again.
        let beforeWrite = keychain.callsWithoutPrompts
        try store.write("again", itemID: "item-0", slot: .password)
        #expect(keychain.callsWithoutPrompts - beforeWrite <= 1)
        #expect(try store.read(itemID: "item-0", slot: .password) == "again")
        #expect(keychain.questions == 0)
    }

    /// The release and a debug build on one Mac: the bundle one made, the other may not read without asking. Old items that build
    /// could read are not read on every start only to be dropped because the bundle would not take them.
    @Test func aBundleThisBuildMayNotReadLeavesOldItemsForAUse() throws {
        let (store, keychain) = makeStore()
        try store.write("tok-a", itemID: "a", slot: .token)
        keychain.distrustBundle()
        let ids = (0..<100).map { "item-\($0)" }
        for id in ids { keychain.addLegacy("\(id).token", "value-\(id)", trusted: true) }

        let before = keychain.callsWithoutPrompts
        store.migrateLegacyValues()
        store.migrateLegacyValues()
        #expect(keychain.callsWithoutPrompts - before <= 2)
        #expect(keychain.questions == 0)
        #expect(keychain.legacyLeft.count == 100)
        #expect(try store.storedValues().count == 101)

        // A use asks for the bundle once ("Always Allow") and moves every old item with it.
        keychain.alwaysAllowsBundle = true
        #expect(try store.read(itemID: "item-7", slot: .token) == "value-item-7")
        #expect(keychain.questions == 1)
        #expect(try store.readMany(itemIDs: ids, slot: .token).count == 100)
        #expect(keychain.questions == 1)

        // The old items go at the next start, which sees the bundle holds their values.
        let next = PickyVaultKeychain(items: keychain)
        next.migrateLegacyValues()
        #expect(keychain.legacyLeft.isEmpty)
        #expect(try next.read(itemID: "item-42", slot: .token) == "value-item-42")
        #expect(keychain.questions == 1)
    }

    /// Two signatures on one Mac: the bundle is the debug build's, the old items are the release's.
    private func makeReleaseWithADebugBundle(oldItems: Int) throws -> (PickyVaultKeychain, PickyVaultFakeKeychainItems) {
        let (store, keychain) = makeStore()
        try store.write("tok-a", itemID: "a", slot: .token)
        keychain.distrustBundle()
        for number in 0..<oldItems { keychain.addLegacy("item-\(number).password", "value-\(number)", trusted: true) }
        store.migrateLegacyValues()
        return (store, keychain)
    }

    @Test func usingAValueOfTheBundleMovesTheOldItemsAndSkipsTheOnesThatWouldAsk() throws {
        let (store, keychain) = try makeReleaseWithADebugBundle(oldItems: 20)
        keychain.addLegacy("foreign.password", "value-foreign", trusted: false)
        keychain.alwaysAllowsBundle = true

        #expect(try store.read(itemID: "a", slot: .token) == "tok-a")
        #expect(try store.readMany(itemIDs: (0..<20).map { "item-\($0)" } + ["foreign"], slot: .password).count == 20)
        #expect(keychain.questions == 1)
        #expect(try store.read(itemID: "foreign", slot: .password) == "value-foreign")
        #expect(keychain.questions == 2)
    }

    /// The bundle is read by the program that made it, so one "Allow" for one value must not put every old value there.
    @Test func allowingTheBundleOnceMovesOnlyTheValueInUseAndKeepsTheOldItems() throws {
        let (store, keychain) = try makeReleaseWithADebugBundle(oldItems: 5)

        #expect(try store.read(itemID: "item-3", slot: .password) == "value-3")
        #expect(keychain.questions == 1)
        #expect(try keychain.bundled == ["a.token", "item-3.password"])
        #expect(keychain.legacyLeft.count == 5)
        PickyVaultKeychain(items: keychain).migrateLegacyValues()
        #expect(keychain.legacyLeft.count == 5)

        try store.write("new", itemID: "item-4", slot: .password)
        #expect(keychain.questions == 2)
        #expect(try keychain.bundled == ["a.token", "item-3.password", "item-4.password"])
        #expect(try store.read(itemID: "item-4", slot: .password) == "new")

        // "Always Allow" later in the same run still moves the rest.
        keychain.alwaysAllowsBundle = true
        #expect(try store.read(itemID: "a", slot: .token) == "tok-a")
        #expect(try keychain.bundled.count == 6)
    }

    @Test func aValueDeletedWhileAReadMovesTheOldItemsDoesNotComeBack() throws {
        let (store, keychain) = try makeReleaseWithADebugBundle(oldItems: 5)
        keychain.alwaysAllowsBundle = true
        keychain.refusesLegacyDeletes = true
        keychain.afterNextLegacyListing = { try store.delete([PickyVaultStoredValue("item-2", .password)]) }

        #expect(try store.read(itemID: "a", slot: .token) == "tok-a")
        #expect(try keychain.bundled == ["a.token", "item-0.password", "item-1.password", "item-3.password", "item-4.password"])
        #expect(try store.read(itemID: "item-2", slot: .password) == nil)
        #expect(try !store.storedValues().contains(PickyVaultStoredValue("item-2", .password)))
    }

    @Test func aWriteThatOpensTheBundleKeepsTheNewValueOverTheOldItem() throws {
        let (store, keychain) = try makeReleaseWithADebugBundle(oldItems: 5)
        keychain.alwaysAllowsBundle = true

        try store.write("new", itemID: "item-0", slot: .password)
        #expect(keychain.questions == 1)
        #expect(try store.read(itemID: "item-0", slot: .password) == "new")
        #expect(try store.read(itemID: "item-1", slot: .password) == "value-1")
        #expect(keychain.questions == 1)
    }

    @Test func aMoveTheKeychainRefusesKeepsTheOldItemsAndStillGivesTheValue() throws {
        let (store, keychain) = try makeReleaseWithADebugBundle(oldItems: 5)
        keychain.alwaysAllowsBundle = true
        keychain.refusesBundleWrites = true

        #expect(try store.read(itemID: "a", slot: .token) == "tok-a")
        #expect(try store.read(itemID: "item-2", slot: .password) == "value-2")
        #expect(keychain.legacyLeft.count == 5)

        // The next start moves them once the Keychain takes the write.
        keychain.refusesBundleWrites = false
        let next = PickyVaultKeychain(items: keychain)
        next.migrateLegacyValues()
        #expect(keychain.legacyLeft.isEmpty)
        #expect(try next.read(itemID: "item-2", slot: .password) == "value-2")
        #expect(try next.read(itemID: "a", slot: .token) == "tok-a")
        #expect(keychain.questions == 1)
    }

    @Test func listingAndCleaningUpNeverAskEvenWhenAnotherBuildMadeTheBundle() throws {
        let (store, keychain) = makeStore()
        try store.write([PickyVaultStoredValue("a", .token): "tok-a", PickyVaultStoredValue("b", .token): "tok-b"])
        keychain.distrustBundle()

        #expect(try store.storedValues() == [PickyVaultStoredValue("a", .token), PickyVaultStoredValue("b", .token)])
        #expect(throws: PickyVaultValueStoreError.needsUser) { try store.delete([PickyVaultStoredValue("a", .token)]) }
        // A value that is not in the bundle is deleted without opening it.
        try store.delete([PickyVaultStoredValue("c", .token)])
        #expect(keychain.questions == 0)

        // A use asks the one question of the bundle, whichever value it needs.
        #expect(try store.read(itemID: "b", slot: .token) == "tok-b")
        #expect(keychain.questions == 1)
    }
}
