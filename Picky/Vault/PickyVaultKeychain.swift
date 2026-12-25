//
//  PickyVaultKeychain.swift
//  Picky
//
//  The Keychain store of Vault's values (docs/vault-implementation.md 2 and 3). One generic-password item, the bundle (service
//  `com.jonghakseo.picky.vault`, account `vault-values`), holds every value as a JSON object by `<itemId>.<slot>`, and keeps the
//  names of those values, never a value, in its generic attribute: that index is read without the secret, so listing what this Mac
//  holds asks nothing of the user.
//
//  Why one item: the file-based Keychain asks before a program that is not on an item's access list reads the item, one item at a
//  time. With an item per value, a build with another signature (the Developer ID release and a team-signed debug build share the
//  service) was asked once per value, and an import that compared every kept password asked hundreds of times in a row. The bundle
//  asks at most once, and "Always Allow" on it covers every value.
//
//  The items of before (one per value, labelled `Picky Vault <slot>`) are moved without asking anyone:
//  - The first start reads each one with the Keychain's prompts off. What it gives moves into the bundle and the old item is
//    deleted; what would ask is noted (`asksUser`) and moved when it is used (that one item asks, as it did before) or written.
//  - A value the bundle took over marks its old item as superseded, by the old item's modification time, in the same write. An old
//    item that is still there with that time is ignored (this build may not delete another signature's item). One with another
//    time was written since by a build of before (a downgrade, or the release running next to a debug build), so it is newer than
//    the bundle and moves again.
//  - A later start tries again only until the first refusal, and reads no old item when the bundle itself would ask, so the prompt
//    switch goes off a bounded number of times per start.
//  - When the bundle itself would ask at the start (another signature made it), the first use or write after the user answers
//    "Always Allow" also takes every old item this build can read, in that one write: one question moves them all, not one item per
//    question. A one-time "Allow" moves only the value in use: the program that made the bundle can read what is put in it. Those
//    old items stay until a later start that opens the bundle without asking.
//

import Foundation
import Security

/// The names the bundle holds, and what it knows of the items of before. Holds no value.
nonisolated struct PickyVaultBundleIndex: Codable, Equatable, Sendable {
    var version = 1
    /// The values in the bundle, `<itemId>.<slot>`.
    var accounts: Set<String> = []
    /// Old items whose value the bundle took over or deleted, by the modification time (whole seconds) they had then. While an old
    /// item keeps that time it is a stale copy; a build that may delete it does so.
    var superseded: [String: Int64] = [:]
    /// Old items newer than the bundle (or not in it) that this build may not read without asking: a use reads them first.
    var asksUser: Set<String> = []

    init() {}

    /// An index another build wrote may lack a field this one has: that field takes its default instead of failing the read.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decodeIfPresent(Int.self, forKey: .version) ?? 1
        accounts = try container.decodeIfPresent(Set<String>.self, forKey: .accounts) ?? []
        superseded = try container.decodeIfPresent([String: Int64].self, forKey: .superseded) ?? [:]
        asksUser = try container.decodeIfPresent(Set<String>.self, forKey: .asksUser) ?? []
    }

    /// Whether the old item under `account`, last modified at `modified`, holds a value the bundle has not taken over.
    func isLive(_ account: String, modified: Int64) -> Bool {
        superseded[account] != modified
    }
}

/// The Keychain calls the bundle needs, apart from its rules so those can be tested without the user's Keychain.
nonisolated protocol PickyVaultKeychainItems: Sendable {
    /// The bundle's index, or nil when there is no bundle. Never asks the user.
    func bundleIndex() throws -> Data?
    /// The bundle's values, or nil when there is no bundle. Without `askingUser` it throws `needsUser` where the Keychain would ask.
    func bundleValues(askingUser: Bool) throws -> Data?
    /// Writes the values and the index in one call, adding the bundle when there is none.
    func saveBundle(values: Data, index: Data) throws
    /// Writes the index alone (adding an empty bundle when there is none). Reads nothing and never asks.
    func saveBundleIndex(_ index: Data) throws
    /// The items of before, by account, with their modification time in whole seconds. Never asks.
    func legacyItems() throws -> [String: Int64]
    /// The value of an item of before, or nil when there is none. Without `askingUser` it throws `needsUser` where the Keychain would ask.
    func readLegacy(_ account: String, askingUser: Bool) throws -> String?
    /// Deletes an item of before without asking. True when it is gone afterwards.
    func deleteLegacy(_ account: String) -> Bool
}

nonisolated final class PickyVaultKeychain: PickyVaultValueStoring, @unchecked Sendable {
    static let service = "com.jonghakseo.picky.vault"
    /// Ends in no slot name, so it is never taken for a value of before.
    static let bundleAccount = "vault-values"

    /// `<itemId>.token`, `<itemId>.password`, or `<itemId>.otp`: a value's name in the bundle, and the account of its item of before.
    static func account(itemID: String, slot: PickyVaultValueSlot) -> String { "\(itemID).\(slot.rawValue)" }

    static func storedValue(account: String) -> PickyVaultStoredValue? {
        for slot in PickyVaultValueSlot.allCases where account.hasSuffix(".\(slot.rawValue)") {
            return PickyVaultStoredValue(String(account.dropLast(slot.rawValue.count + 1)), slot)
        }
        return nil
    }

    private let items: any PickyVaultKeychainItems
    /// One read-modify-write of the bundle at a time in this app. A call holding it may wait on the Keychain's prompt for the bundle,
    /// so every caller is off the main actor.
    private let lock = NSLock()
    /// Set by a start that found the bundle closed to this build, so its old items were not moved. Guarded by `lock`.
    private var movesLegacyWhenOpened = false

    init(items: any PickyVaultKeychainItems) {
        self.items = items
    }

    func read(itemID: String, slot: PickyVaultValueSlot) throws -> String? {
        let account = Self.account(itemID: itemID, slot: slot)
        let index = try locked { try loadIndex() }
        let legacy = try items.legacyItems()
        // An old item the bundle has not taken over is newer than the bundle, or was never moved: the Keychain may ask for that one item.
        if let modified = legacy[account], index.isLive(account, modified: modified) {
            if let value = try items.readLegacy(account, askingUser: true), !value.isEmpty {
                try? adopt([account: (value, modified)], askingUser: true)
                return value
            }
        }
        guard index.accounts.contains(account) else { return nil }
        let value = try locked { () -> String? in
            let values = try loadValues(askingUser: true)
            // The value is in hand: a move that fails leaves the old items as they are and does not fail the use.
            let waiting = takeWaitingLegacy(legacy, except: [])
            if !waiting.isEmpty { try? save(values, adding: waiting, legacy: legacy) }
            return values[account]
        }
        return value.flatMap { $0.isEmpty ? nil : $0 }
    }

    func readMany(itemIDs: [String], slot: PickyVaultValueSlot) throws -> [String: String] {
        let accounts = Dictionary(itemIDs.map { (Self.account(itemID: $0, slot: slot), $0) }, uniquingKeysWith: { first, _ in first })
        let legacy = try items.legacyItems()
        return try locked {
            let index = try loadIndex()
            // Nothing to compare: the values are not read, so the Keychain has nothing to ask.
            guard !Set(accounts.keys).isDisjoint(with: index.accounts) else { return [:] }
            var found: [String: String] = [:]
            for (account, value) in try loadValues(askingUser: true) where !value.isEmpty {
                // A newer old item holds the value that counts; reading it could ask, so it is left out.
                if let modified = legacy[account], index.isLive(account, modified: modified) { continue }
                if let itemID = accounts[account] { found[itemID] = value }
            }
            return found
        }
    }

    func write(_ value: String, itemID: String, slot: PickyVaultValueSlot) throws {
        try write([PickyVaultStoredValue(itemID, slot): value])
    }

    func write(_ newValues: [PickyVaultStoredValue: String]) throws {
        guard !newValues.isEmpty else { return }
        let written = Dictionary(newValues.map { (Self.account(itemID: $0.key.itemID, slot: $0.key.slot), $0.value) }, uniquingKeysWith: { _, new in new })
        let legacy = try items.legacyItems()
        let stale = try locked { () -> [String] in
            var values = try loadValues(askingUser: true)
            var index = try loadIndex()
            let waiting = takeWaitingLegacy(legacy, except: Set(written.keys))
            values.merge(waiting) { _, old in old }
            values.merge(written) { _, new in new }
            _ = Self.supersede(Set(waiting.keys), legacy: legacy, in: &index)
            let stale = Self.supersede(Set(written.keys), legacy: legacy, in: &index)
            return try save(values, index: index) ? stale : []
        }
        deleteSuperseded(stale)
    }

    func delete(itemID: String, slot: PickyVaultValueSlot) throws {
        try delete([PickyVaultStoredValue(itemID, slot)])
    }

    /// Never asks: a cleanup runs on its own, and a bundle this build may not read yet keeps the values until a use lets it in.
    func delete(_ targets: Set<PickyVaultStoredValue>) throws {
        guard !targets.isEmpty else { return }
        let accounts = Set(targets.map { Self.account(itemID: $0.itemID, slot: $0.slot) })
        let legacy = try items.legacyItems()
        let stale = try locked { () -> [String] in
            var index = try loadIndex()
            let before = index
            let inBundle = !accounts.isDisjoint(with: index.accounts)
            var values = inBundle ? try loadValues(askingUser: false) : [:]
            let stale = Self.supersede(accounts, legacy: legacy, in: &index)
            if inBundle {
                for account in accounts { values[account] = nil }
                guard try save(values, index: index) else { return [] }
            } else if index != before {
                try items.saveBundleIndex(try Self.encode(index))
            }
            return stale
        }
        deleteSuperseded(stale)
    }

    func storedValues() throws -> Set<PickyVaultStoredValue> {
        let index = try locked { try loadIndex() }
        let legacy = try items.legacyItems().filter { index.isLive($0.key, modified: $0.value) }.keys
        return Set(index.accounts.union(legacy).compactMap(Self.storedValue(account:)))
    }

    func migrateLegacyValues() {
        guard let legacy = try? items.legacyItems(), !legacy.isEmpty, let index = try? locked({ try loadIndex() }) else { return }
        // Moving needs the bundle's values. When this build would be asked for them (another signature made the bundle, or it is
        // refused), no old item is read this start: what was read could not be kept, and the next start would read it all again.
        // The first opening after "Always Allow" moves them (`takeWaitingLegacy`).
        let canMove = locked { () -> Bool in
            let opens = (try? loadValues(askingUser: false)) != nil
            movesLegacyWhenOpened = !opens
            return opens
        }
        var moved: [String: (String, Int64)] = [:]
        var asking: Set<String> = []
        // Each old item not seen before is tried once. One this build was refused before is tried only until the first refusal
        // of this start, so a start with hundreds of them turns the prompt switch off once more than it moves.
        var retries = true
        for (account, modified) in legacy.sorted(by: { $0.key < $1.key }) where canMove && index.isLive(account, modified: modified) {
            let triedBefore = index.asksUser.contains(account)
            if triedBefore, !retries { continue }
            do {
                if let value = try items.readLegacy(account, askingUser: false), !value.isEmpty { moved[account] = (value, modified) }
            } catch PickyVaultValueStoreError.needsUser {
                if triedBefore { retries = false } else { asking.insert(account) }
            } catch {
                continue
            }
        }
        // Moving needs the bundle's values; when this build would be asked for them, the move waits for a use or the next start.
        if !moved.isEmpty { try? adopt(moved, askingUser: false) }
        if !asking.isEmpty {
            try? locked {
                var index = try loadIndex()
                index.asksUser.formUnion(asking)
                try items.saveBundleIndex(try Self.encode(index))
            }
        }
        // Stale copies are deleted until the first refusal, the rest wait for a build that may. Not while the bundle is closed to
        // this build: it cannot see that the values it took over are there.
        guard canMove else { return }
        let stale = legacy.filter { !index.isLive($0.key, modified: $0.value) }.keys.sorted()
        deleteSuperseded(stale, stopAtRefusal: true)
    }

    // MARK: - The bundle

    /// Puts values read from items of before into the bundle, over what it holds (an old item still live is newer), then deletes
    /// those items.
    private func adopt(_ legacy: [String: (value: String, modified: Int64)], askingUser: Bool) throws {
        let stale = try locked { () -> [String] in
            var values = try loadValues(askingUser: askingUser)
            var index = try loadIndex()
            if askingUser, movesLegacyWhenOpened, let others = try? items.legacyItems() {
                let waiting = takeWaitingLegacy(others, except: Set(legacy.keys))
                values.merge(waiting) { _, old in old }
                _ = Self.supersede(Set(waiting.keys), legacy: others, in: &index)
            }
            for (account, entry) in legacy { values[account] = entry.value }
            let stale = Self.supersede(Set(legacy.keys), legacy: legacy.mapValues(\.modified), in: &index)
            return try save(values, index: index) ? stale : []
        }
        deleteSuperseded(stale)
    }

    /// The old items a start left because the bundle was closed to this build, now that the user always lets it in: every one this
    /// build can read without asking. After a one-time "Allow" the bundle still would ask, and nothing is taken: another signature
    /// made the bundle, and one answer about one value must not hand it all of them. Taken once per start, trying every item, since
    /// one another signature made says nothing about the next. The index is read here, under the lock, so a value deleted since the
    /// caller listed the old items does not come back. Must be called holding the lock, with the bundle's values already read.
    private func takeWaitingLegacy(_ legacy: [String: Int64], except: Set<String>) -> [String: String] {
        guard movesLegacyWhenOpened, (try? loadValues(askingUser: false)) != nil, let index = try? loadIndex() else { return [:] }
        movesLegacyWhenOpened = false
        var found: [String: String] = [:]
        for (account, modified) in legacy where !except.contains(account) && index.isLive(account, modified: modified) {
            if let value = try? items.readLegacy(account, askingUser: false), !value.isEmpty { found[account] = value }
        }
        return found
    }

    /// Must be called holding the lock.
    private func save(_ values: [String: String], adding waiting: [String: String], legacy: [String: Int64]) throws {
        var index = try loadIndex()
        _ = Self.supersede(Set(waiting.keys), legacy: legacy, in: &index)
        _ = try save(values.merging(waiting) { _, old in old }, index: index)
    }

    /// Marks the old items under these names as taken over, in the index about to be saved with the new values. Returns the ones newly
    /// marked: the ones a delete was not tried for yet.
    private static func supersede(_ accounts: Set<String>, legacy: [String: Int64], in index: inout PickyVaultBundleIndex) -> [String] {
        index.asksUser.subtract(accounts)
        var stale: [String] = []
        for account in accounts.sorted() {
            guard let modified = legacy[account] else { continue }
            if index.superseded[account] != modified { stale.append(account) }
            index.superseded[account] = modified
        }
        return stale
    }

    /// Deletes stale old items without asking and forgets the mark of the ones that went. One this build may not delete keeps its mark.
    private func deleteSuperseded(_ accounts: [String], stopAtRefusal: Bool = false) {
        var gone: Set<String> = []
        for account in accounts {
            if items.deleteLegacy(account) { gone.insert(account) } else if stopAtRefusal { break }
        }
        guard !gone.isEmpty else { return }
        try? locked {
            var index = try loadIndex()
            for account in gone { index.superseded[account] = nil }
            try items.saveBundleIndex(try Self.encode(index))
        }
    }

    /// Writes the bundle and checks that it holds these values: the Host learns of an item only after its value is written, and a
    /// missing or different value would fail its first use. Never asks. True when the values were read back; false when this build
    /// may not read them without asking (the user allowed one read, not every one). Then the names, written in the same call, are
    /// what is checked, and the caller must not delete the old items. Must be called holding the lock.
    private func save(_ values: [String: String], index: PickyVaultBundleIndex) throws -> Bool {
        var index = index
        index.accounts = Set(values.keys)
        try items.saveBundle(values: try Self.encode(values), index: try Self.encode(index))
        do {
            guard try loadValues(askingUser: false) == values else { throw PickyVaultValueStoreError.keychain(errSecInternalError) }
            return true
        } catch PickyVaultValueStoreError.needsUser {
            guard try loadIndex() == index else { throw PickyVaultValueStoreError.keychain(errSecInternalError) }
            return false
        }
    }

    private func loadValues(askingUser: Bool) throws -> [String: String] {
        guard let data = try items.bundleValues(askingUser: askingUser) else { return [:] }
        do { return try JSONDecoder().decode([String: String].self, from: data) } catch { throw PickyVaultValueStoreError.keychain(errSecDecode) }
    }

    private func loadIndex() throws -> PickyVaultBundleIndex {
        guard let data = try items.bundleIndex(), !data.isEmpty else { return PickyVaultBundleIndex() }
        do { return try JSONDecoder().decode(PickyVaultBundleIndex.self, from: data) } catch { throw PickyVaultValueStoreError.keychain(errSecDecode) }
    }

    private static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        do { return try encoder.encode(value) } catch { throw PickyVaultValueStoreError.keychain(errSecParam) }
    }

    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }
}

/// The user's login Keychain (the file-based one, written the way `PickyKeychainSecretStore` writes: Picky's entitlements have no
/// keychain access group, so the data protection keychain is out of reach, docs/vault-implementation.md 3).
nonisolated struct PickyVaultSystemKeychainItems: PickyVaultKeychainItems {
    private static let label = "Picky Vault"

    private func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: PickyVaultKeychain.service,
            kSecAttrAccount as String: account,
        ]
    }

    func bundleIndex() throws -> Data? {
        var query = query(PickyVaultKeychain.bundleAccount)
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
        return (found as? [String: Any])?[kSecAttrGeneric as String] as? Data ?? Data()
    }

    func bundleValues(askingUser: Bool) throws -> Data? {
        try refuseOpenBundle()
        return try readData(PickyVaultKeychain.bundleAccount, askingUser: askingUser)
    }

    func saveBundle(values: Data, index: Data) throws {
        try refuseOpenBundle()
        try PickyKeychainPromptGate.shared.call(askingUser: true) {
            let update = SecItemUpdate(
                query(PickyVaultKeychain.bundleAccount) as CFDictionary,
                [kSecValueData as String: values, kSecAttrGeneric as String: index] as CFDictionary
            )
            if update == errSecSuccess { return }
            guard update == errSecItemNotFound else { throw PickyVaultValueStoreError.keychain(update) }
            try add(values: values, index: index)
        }
    }

    func saveBundleIndex(_ index: Data) throws {
        try refuseOpenBundle()
        try PickyKeychainPromptGate.shared.call(askingUser: false) {
            let update = SecItemUpdate(query(PickyVaultKeychain.bundleAccount) as CFDictionary, [kSecAttrGeneric as String: index] as CFDictionary)
            if update == errSecSuccess { return }
            guard update == errSecItemNotFound else { throw PickyVaultValueStoreError.keychain(update) }
            try add(values: Data("{}".utf8), index: index)
        }
    }

    private func add(values: Data, index: Data) throws {
        var attributes = query(PickyVaultKeychain.bundleAccount)
        attributes[kSecValueData as String] = values
        attributes[kSecAttrGeneric as String] = index
        // A scheduled job may use a token while the Mac is locked, so the item stays readable after the first unlock.
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        attributes[kSecAttrLabel as String] = Self.label
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
    }

    /// The bundle's name is fixed and public, so another program could make it first with an access list open to every app; values
    /// moved into it would then be readable without a prompt. Such an item is neither read nor written. The access list is read
    /// without the secret, so this never asks.
    private func refuseOpenBundle() throws {
        var query = query(PickyVaultKeychain.bundleAccount)
        query[kSecReturnRef as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return }
        guard status == errSecSuccess, let found, CFGetTypeID(found) == SecKeychainItemGetTypeID() else {
            throw PickyVaultValueStoreError.keychain(status == errSecSuccess ? errSecInternalError : status)
        }
        if try PickyKeychainAccessList.isOpenToAnyApp(found as! SecKeychainItem) { throw PickyVaultValueStoreError.bundleOpenToAnyApp }
    }

    func legacyItems() throws -> [String: Int64] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: PickyVaultKeychain.service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
        var items: [String: Int64] = [:]
        for attributes in found as? [[String: Any]] ?? [] {
            guard let account = attributes[kSecAttrAccount as String] as? String, PickyVaultKeychain.storedValue(account: account) != nil else { continue }
            let modified = (attributes[kSecAttrModificationDate as String] as? Date) ?? .distantPast
            items[account] = Int64(modified.timeIntervalSince1970.rounded(.down))
        }
        return items
    }

    func readLegacy(_ account: String, askingUser: Bool) throws -> String? {
        guard PickyVaultKeychain.storedValue(account: account) != nil, let data = try readData(account, askingUser: askingUser) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func deleteLegacy(_ account: String) -> Bool {
        guard PickyVaultKeychain.storedValue(account: account) != nil else { return false }
        let status = PickyKeychainPromptGate.shared.call(askingUser: false) { SecItemDelete(query(account) as CFDictionary) }
        return status == errSecSuccess || status == errSecItemNotFound
    }

    private func readData(_ account: String, askingUser: Bool) throws -> Data? {
        var query = query(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = PickyKeychainPromptGate.shared.call(askingUser: askingUser) { SecItemCopyMatching(query as CFDictionary, &item) }
        if status == errSecItemNotFound { return nil }
        if !askingUser, status == errSecInteractionNotAllowed || status == errSecAuthFailed { throw PickyVaultValueStoreError.needsUser }
        guard status == errSecSuccess else { throw PickyVaultValueStoreError.keychain(status) }
        return item as? Data
    }
}

/// The file-based Keychain ignores `kSecUseAuthenticationUIFail`; only `SecKeychainSetUserInteractionAllowed` (deprecated with the
/// rest of `SecKeychain`) keeps a call from asking, and it is the whole process's switch. Calls that may ask hold the gate shared,
/// so they run side by side and none of them runs while the switch is off; a call that must not ask holds it alone. Keychain reads
/// elsewhere in the app that may ask (Chrome's key for an import) go through it too. Wait on it only off the main actor: a shared
/// holder can wait on a prompt for as long as the user takes.
nonisolated final class PickyKeychainPromptGate: @unchecked Sendable {
    static let shared = PickyKeychainPromptGate()

    private let lock: UnsafeMutablePointer<pthread_rwlock_t>

    private init() {
        lock = .allocate(capacity: 1)
        pthread_rwlock_init(lock, nil)
    }

    func call<T>(askingUser: Bool, _ body: () throws -> T) rethrows -> T {
        if askingUser {
            pthread_rwlock_rdlock(lock)
            defer { pthread_rwlock_unlock(lock) }
            return try body()
        }
        pthread_rwlock_wrlock(lock)
        defer { pthread_rwlock_unlock(lock) }
        // 2026-12-18: with it off, a read of another program's item returned errSecAuthFailed at once and showed no window.
        SecKeychainSetUserInteractionAllowed(false)
        defer { SecKeychainSetUserInteractionAllowed(true) }
        return try body()
    }
}

/// Reads a file-based Keychain item's access list. Never asks: the list is not the secret.
private nonisolated enum PickyKeychainAccessList {
    /// Whether some entry that allows decrypting names no application, which means any application.
    static func isOpenToAnyApp(_ item: SecKeychainItem) throws -> Bool {
        var access: SecAccess?
        let status = SecKeychainItemCopyAccess(item, &access)
        guard status == errSecSuccess, let access else { throw PickyVaultValueStoreError.keychain(status) }
        guard let entries = SecAccessCopyMatchingACLList(access, kSecACLAuthorizationDecrypt) as? [SecACL] else { return false }
        for entry in entries {
            var applications: CFArray?
            var description: CFString?
            var prompt = SecKeychainPromptSelector()
            guard SecACLCopyContents(entry, &applications, &description, &prompt) == errSecSuccess else { continue }
            if applications == nil { return true }
        }
        return false
    }
}
