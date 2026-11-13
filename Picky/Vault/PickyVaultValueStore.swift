//
//  PickyVaultValueStore.swift
//  Picky
//
//  Where the values of Vault live: one generic-password Keychain item per secret under the Vault service
//  (docs/vault-implementation.md 2 and 10.3). An item has up to three, by slot: an API token (`<itemId>.token`), a login's password
//  (`<itemId>.password`), and its OTP seed (`<itemId>.otp`, the normalized otpauth link). The app is the only writer and reader. The
//  Host asks for a value each time it uses one and never receives any other way, so nothing here caches a value and nothing logs one.
//

import Foundation
import Security

nonisolated enum PickyVaultValueStoreError: Error, Equatable, Sendable {
    /// The Keychain refused the call. Carries the `OSStatus`, never the value.
    case keychain(OSStatus)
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
}

enum PickyVaultValueStore {
    /// A unit-test process keeps the values in memory and never touches the user's Keychain (`allowsUserEnvironmentEffects`);
    /// the app, UI-test runs of it included, uses the Keychain.
    static let shared: PickyVaultValueStoring = PickyRuntimeEnvironment.allowsUserEnvironmentEffects
        ? PickyVaultKeychain()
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

/// The file-based Keychain, written the way `PickyKeychainSecretStore` writes (no data protection keychain: Picky's entitlements
/// have no keychain access group). Another program's read of one of these items hits the Keychain's own access control.
nonisolated struct PickyVaultKeychain: PickyVaultValueStoring {
    static let service = "com.jonghakseo.picky.vault"

    /// `<itemId>.token`, `<itemId>.password`, or `<itemId>.otp`, the accounts the Host's design names (docs/vault-implementation.md 10.3).
    static func account(itemID: String, slot: PickyVaultValueSlot) -> String { "\(itemID).\(slot.rawValue)" }

    private func baseQuery(_ itemID: String, _ slot: PickyVaultValueSlot) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: Self.account(itemID: itemID, slot: slot),
        ]
    }

    func read(itemID: String, slot: PickyVaultValueSlot) throws -> String? {
        var query = baseQuery(itemID, slot)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
        guard let data = item as? Data, let value = String(data: data, encoding: .utf8), !value.isEmpty else { return nil }
        return value
    }

    func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws {
        try save(value, itemID: itemID, slot: slot)
        // Read the item back: a write that reports success must leave this value in the Keychain, because the Host
        // only learns of the item after this and a missing or different value would fail its first use.
        guard try read(itemID: itemID, slot: slot) == value else { throw PickyVaultValueStoreError.keychain(errSecInternalError) }
    }

    private func save(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws {
        let data = Data(value.utf8)
        let update = SecItemUpdate(baseQuery(itemID, slot) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw PickyVaultValueStoreError.keychain(update) }
        var attributes = baseQuery(itemID, slot)
        attributes[kSecValueData as String] = data
        // A scheduled job may use a token while the Mac is locked, so the item stays readable after the first unlock.
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        attributes[kSecAttrLabel as String] = "Picky Vault \(slot.rawValue)"
        let add = SecItemAdd(attributes as CFDictionary, nil)
        guard add == errSecSuccess else { throw PickyVaultValueStoreError.keychain(add) }
    }

    func delete(itemID: String, slot: PickyVaultValueSlot) throws {
        let status = SecItemDelete(baseQuery(itemID, slot) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PickyVaultValueStoreError.keychain(status) }
    }

    func storedValues() throws -> Set<PickyVaultStoredValue> {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
        var values: Set<PickyVaultStoredValue> = []
        for attributes in found as? [[String: Any]] ?? [] {
            guard let account = attributes[kSecAttrAccount as String] as? String else { continue }
            for slot in PickyVaultValueSlot.allCases where account.hasSuffix(".\(slot.rawValue)") {
                values.insert(PickyVaultStoredValue(String(account.dropLast(slot.rawValue.count + 1)), slot))
            }
        }
        return values
    }
}
