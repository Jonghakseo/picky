//
//  PickyVaultValueStore.swift
//  Picky
//
//  Where the values of Vault live, by item and slot (docs/vault-implementation.md 2 and 10.3). An item has up to three secrets: an API
//  token (`<itemId>.token`), a login's password (`<itemId>.password`), and its OTP seed (`<itemId>.otp`, the normalized otpauth
//  link). The Keychain store keeps them all in one item (`PickyVaultKeychain`). The app is the only writer and reader. The Host asks
//  for a value each time it uses one and never receives any other way, so nothing here caches a value and nothing logs one.
//

import Foundation
import Security

nonisolated enum PickyVaultValueStoreError: Error, Equatable, Sendable {
    /// The Keychain refused the call. Carries the `OSStatus`, never the value.
    case keychain(OSStatus)
    /// The call was made without asking the user, and the Keychain would have asked (this build is not on the item's access list).
    case needsUser
    /// The item that holds every value lets any program read it: something other than Picky made it. Nothing is read from it or
    /// written to it.
    case bundleOpenToAnyApp
}

/// Which of an item's secrets a value is.
nonisolated enum PickyVaultValueSlot: String, CaseIterable, Hashable, Sendable {
    case token
    case password
    case otp
}

/// One secret an item has on this Mac.
nonisolated struct PickyVaultStoredValue: Hashable, Sendable {
    let itemID: String
    let slot: PickyVaultValueSlot

    init(_ itemID: String, _ slot: PickyVaultValueSlot) {
        self.itemID = itemID
        self.slot = slot
    }

    /// Every slot an item could have, for the removal of the whole item.
    static func all(of itemID: String) -> Set<PickyVaultStoredValue> {
        Set(PickyVaultValueSlot.allCases.map { PickyVaultStoredValue(itemID, $0) })
    }
}

/// The values of Vault's items, by item id and slot.
nonisolated protocol PickyVaultValueStoring: Sendable {
    /// The stored value, or nil when this Mac holds none for the slot.
    func read(itemID: String, slot: PickyVaultValueSlot) throws -> String?
    func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws
    /// Deleting a value that is not there succeeds.
    func delete(itemID: String, slot: PickyVaultValueSlot) throws
    /// Every secret this Mac holds. Never reads a value, so it asks nothing of the user.
    func storedValues() throws -> Set<PickyVaultStoredValue>

    /// The values of these items in `slot` that one read gives, by item id. A value whose read would be a Keychain question of its own
    /// (an item kept before the values were bundled) is left out, so comparing many values never asks the user many times.
    func readMany(itemIDs: [String], slot: PickyVaultValueSlot) throws -> [String: String]
    /// Writes all of them, or throws. A throw may leave some written; the caller deletes what it does not keep.
    func write(_ values: [PickyVaultStoredValue: String]) throws
    /// Deletes all of them. Tries every one before it throws.
    func delete(_ values: Set<PickyVaultStoredValue>) throws
    /// Moves the values kept the older way into the current store, without asking the user anything. What it cannot read without
    /// asking stays where it is and is moved when it is next used or written.
    func migrateLegacyValues()
}

extension PickyVaultValueStoring {
    func readMany(itemIDs: [String], slot: PickyVaultValueSlot) throws -> [String: String] {
        var found: [String: String] = [:]
        for itemID in itemIDs { if let value = try read(itemID: itemID, slot: slot) { found[itemID] = value } }
        return found
    }

    func write(_ values: [PickyVaultStoredValue: String]) throws {
        for (stored, value) in values { try write(value, itemID: stored.itemID, slot: stored.slot) }
    }

    func delete(_ values: Set<PickyVaultStoredValue>) throws {
        var failure: Error?
        for value in values {
            do { try delete(itemID: value.itemID, slot: value.slot) } catch { failure = error }
        }
        if let failure { throw failure }
    }

    func migrateLegacyValues() {}
}

enum PickyVaultValueStore {
    /// A unit-test process keeps the values in memory and never touches the user's Keychain (`allowsUserEnvironmentEffects`);
    /// the app, UI-test runs of it included, uses the Keychain.
    static let shared: PickyVaultValueStoring = PickyRuntimeEnvironment.allowsUserEnvironmentEffects
        ? PickyVaultKeychain(items: PickyVaultSystemKeychainItems())
        : PickyVaultInMemoryValueStore()
}

nonisolated final class PickyVaultInMemoryValueStore: PickyVaultValueStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [PickyVaultStoredValue: String] = [:]

    func read(itemID: String, slot: PickyVaultValueSlot) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        return values[PickyVaultStoredValue(itemID, slot)]
    }

    func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws {
        lock.lock(); defer { lock.unlock() }
        values[PickyVaultStoredValue(itemID, slot)] = value
    }

    func delete(itemID: String, slot: PickyVaultValueSlot) throws {
        lock.lock(); defer { lock.unlock() }
        values[PickyVaultStoredValue(itemID, slot)] = nil
    }

    func storedValues() throws -> Set<PickyVaultStoredValue> {
        lock.lock(); defer { lock.unlock() }
        return Set(values.keys)
    }
}
