//
//  PickyVaultValueStore.swift
//  Picky
//
//  Where the values of Vault's API tokens live: one generic-password Keychain item per token under the Vault service
//  (docs/vault-implementation.md 2). The app is the only writer and reader. The Host asks for a value each time it uses one
//  and never receives it any other way, so nothing here caches a value and nothing logs one.
//

import Foundation
import Security

nonisolated enum PickyVaultValueStoreError: Error, Equatable, Sendable {
    /// The Keychain refused the call. Carries the `OSStatus`, never the value.
    case keychain(OSStatus)
}

/// The values of Vault's tokens, by item id.
nonisolated protocol PickyVaultValueStoring: Sendable {
    /// The stored value, or nil when this Mac holds none for the item.
    func read(itemID: String) throws -> String?
    func write(_ value: String, itemID: String) throws
    /// Deleting a value that is not there succeeds.
    func delete(itemID: String) throws
    /// The ids of every item this Mac holds a value for. Never reads a value, so it asks nothing of the user.
    func storedItemIDs() throws -> Set<String>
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
    private var values: [String: String] = [:]

    func read(itemID: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        return values[itemID]
    }

    func write(_ value: String, itemID: String) throws {
        lock.lock(); defer { lock.unlock() }
        values[itemID] = value
    }

    func delete(itemID: String) throws {
        lock.lock(); defer { lock.unlock() }
        values[itemID] = nil
    }

    func storedItemIDs() throws -> Set<String> {
        lock.lock(); defer { lock.unlock() }
        return Set(values.keys)
    }
}

/// The file-based Keychain, written the way `PickyKeychainSecretStore` writes (no data protection keychain: Picky's entitlements
/// have no keychain access group). Another program's read of one of these items hits the Keychain's own access control.
nonisolated struct PickyVaultKeychain: PickyVaultValueStoring {
    static let service = "com.jonghakseo.picky.vault"

    /// `<itemId>.token`, the account the Host's design names (docs/vault-implementation.md 2).
    static func account(itemID: String) -> String { "\(itemID).token" }

    private func baseQuery(_ itemID: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: Self.account(itemID: itemID),
        ]
    }

    func read(itemID: String) throws -> String? {
        var query = baseQuery(itemID)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
        guard let data = item as? Data, let value = String(data: data, encoding: .utf8), !value.isEmpty else { return nil }
        return value
    }

    func write(_ value: String, itemID: String) throws {
        try save(value, itemID: itemID)
        // Read the item back: a write that reports success must leave this value in the Keychain, because the Host
        // only learns of the item after this and a missing or different value would fail its first use.
        guard try read(itemID: itemID) == value else { throw PickyVaultValueStoreError.keychain(errSecInternalError) }
    }

    private func save(_ value: String, itemID: String) throws {
        let data = Data(value.utf8)
        let update = SecItemUpdate(baseQuery(itemID) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw PickyVaultValueStoreError.keychain(update) }
        var attributes = baseQuery(itemID)
        attributes[kSecValueData as String] = data
        // A scheduled job may use a token while the Mac is locked, so the item stays readable after the first unlock.
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        attributes[kSecAttrLabel as String] = "Picky Vault token"
        let add = SecItemAdd(attributes as CFDictionary, nil)
        guard add == errSecSuccess else { throw PickyVaultValueStoreError.keychain(add) }
    }

    func delete(itemID: String) throws {
        let status = SecItemDelete(baseQuery(itemID) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PickyVaultValueStoreError.keychain(status) }
    }

    func storedItemIDs() throws -> Set<String> {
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
        let suffix = ".token"
        var ids: Set<String> = []
        for attributes in found as? [[String: Any]] ?? [] {
            guard let account = attributes[kSecAttrAccount as String] as? String, account.hasSuffix(suffix) else { continue }
            ids.insert(String(account.dropLast(suffix.count)))
        }
        return ids
    }
}
