//
//  PickyChromeSource.swift
//  Picky
//
//  Reads the logins Chrome keeps for one profile (docs/vault-implementation.md 11.2): the profile list from `Local State`, then
//  `Login Data` (and `Login Data For Account`, which holds what is saved to the Google Account), a SQLite file Chrome keeps locked
//  while it runs. So the file is copied (with its `-wal` and `-journal`) into a scratch folder, opened read-only there, and the copy
//  is deleted when the read ends, however it ends; the copy's passwords are as encrypted as the original's. Blocking work: the file
//  copy and the Keychain's window wait on the user, so callers run it off the main actor. Where Chrome keeps its data and where the
//  Keychain secret comes from are injected, so a test reads a made-up folder with a made-up key and touches neither the user's
//  Chrome nor the user's Keychain.
//

import Foundation
import SQLite3

nonisolated struct PickyChromeProfile: Equatable, Sendable, Identifiable {
    /// The folder under Chrome's data folder: `Default`, `Profile 1`.
    let folder: String
    /// The name the user gave the profile in Chrome.
    let name: String
    /// The Google account signed in to it, when there is one.
    let email: String?

    var id: String { folder }
}

/// Where a read of Chrome's store stands, for the screen that waits on it.
nonisolated enum PickyChromeReadStage: Sendable {
    /// Copying and opening the profile's login files.
    case findingStore
    /// Asking the Keychain for Chrome's key: macOS shows its window and the read waits for the answer.
    case waitingForKeychain
    case decrypting
}

nonisolated struct PickyChromeSource: Sendable {
    /// Chrome's data folder (`~/Library/Application Support/Google/Chrome`).
    var root: URL
    var keyProvider: any PickyChromeSafeStorageKeyProviding
    /// Where the copy of `Login Data` lives while it is read.
    var scratchDirectory: URL = FileManager.default.temporaryDirectory

    static var defaultRoot: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Google/Chrome", isDirectory: true)
    }

    private static let databaseNames = ["Login Data", "Login Data For Account"]

    // MARK: - Profiles

    /// The profiles on this Mac, `Default` first. Throws `chromeNotFound` when Chrome's data folder is not there or holds none.
    func profiles() throws -> [PickyChromeProfile] {
        let fileManager = FileManager.default
        var isFolder: ObjCBool = false
        guard fileManager.fileExists(atPath: root.path, isDirectory: &isFolder), isFolder.boolValue else { throw PickyVaultImportFailure.chromeNotFound }
        var profiles = listedProfiles(fileManager)
        if profiles.isEmpty { profiles = foundProfiles(fileManager) }
        guard !profiles.isEmpty else { throw PickyVaultImportFailure.chromeNotFound }
        return profiles.sorted { lhs, rhs in
            if (lhs.folder == "Default") != (rhs.folder == "Default") { return lhs.folder == "Default" }
            return lhs.folder.localizedStandardCompare(rhs.folder) == .orderedAscending
        }
    }

    /// `Local State`'s `profile.info_cache`, the profiles Chrome lists, whose folders are still there.
    private func listedProfiles(_ fileManager: FileManager) -> [PickyChromeProfile] {
        guard let data = try? Data(contentsOf: root.appendingPathComponent("Local State")),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cache = (json["profile"] as? [String: Any])?["info_cache"] as? [String: Any] else { return [] }
        return cache.compactMap { folder, entry in
            guard fileManager.fileExists(atPath: root.appendingPathComponent(folder).path) else { return nil }
            let info = entry as? [String: Any]
            let name = (info?["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? folder
            let email = (info?["user_name"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            return PickyChromeProfile(folder: folder, name: name, email: email)
        }
    }

    /// Without a readable `Local State`: the folders that hold a login file.
    private func foundProfiles(_ fileManager: FileManager) -> [PickyChromeProfile] {
        let folders = (try? fileManager.contentsOfDirectory(atPath: root.path)) ?? []
        return folders.compactMap { folder in
            let hasLogins = Self.databaseNames.contains { fileManager.fileExists(atPath: root.appendingPathComponent(folder).appendingPathComponent($0).path) }
            return hasLogins ? PickyChromeProfile(folder: folder, name: folder, email: nil) : nil
        }
    }

    // MARK: - Logins

    private struct StoredLogin {
        var url: String
        var username: String
        var encrypted: Data
        var recency: Int64
    }

    /// The logins of `profile`, passwords decrypted. Asks for the Keychain secret only when the profile has a password to read.
    func read(_ profile: PickyChromeProfile, stage: @Sendable (PickyChromeReadStage) -> Void = { _ in }) throws -> PickyVaultChromeReadResult {
        stage(.findingStore)
        let fileManager = FileManager.default
        let folder = root.appendingPathComponent(profile.folder, isDirectory: true)
        guard fileManager.fileExists(atPath: folder.path) else { throw PickyVaultImportFailure.chromeNotFound }
        let sources = Self.databaseNames.map { folder.appendingPathComponent($0) }.filter { fileManager.fileExists(atPath: $0.path) }
        guard !sources.isEmpty else { throw PickyVaultImportFailure.databaseUnreadable }

        var stored: [StoredLogin] = []
        for source in sources { stored += try storedLogins(in: source) }
        guard !stored.isEmpty else { return PickyVaultChromeReadResult(candidates: [], unreadable: 0) }

        stage(.waitingForKeychain)
        let secret = try keyProvider.safeStorageSecret()
        stage(.decrypting)
        guard let key = PickyChromeSafeStorageCrypto.derivedKey(from: secret) else { throw PickyVaultImportFailure.formatChanged }
        var candidates: [PickyVaultImportCandidate] = []
        var unreadable = 0
        for login in stored {
            guard let password = PickyChromeSafeStorageCrypto.decrypt(login.encrypted, key: key) else {
                unreadable += 1
                continue
            }
            candidates.append(PickyVaultImportCandidate(url: login.url, username: login.username, password: password, recency: login.recency))
        }
        // Passwords were there and none could be read: the key is not the one they were made with, or Chrome stores them another way.
        if candidates.isEmpty { throw PickyVaultImportFailure.formatChanged }
        return PickyVaultChromeReadResult(candidates: candidates, unreadable: unreadable)
    }

    /// The saved logins of one database file, read from a copy that is deleted before this returns.
    private func storedLogins(in source: URL) throws -> [StoredLogin] {
        let fileManager = FileManager.default
        let scratch = scratchDirectory.appendingPathComponent("picky-chrome-import-\(UUID().uuidString)", isDirectory: true)
        do {
            try fileManager.createDirectory(at: scratch, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch {
            throw PickyVaultImportFailure.databaseUnreadable
        }
        defer { try? fileManager.removeItem(at: scratch) }
        let copy = scratch.appendingPathComponent(source.lastPathComponent)
        do {
            try fileManager.copyItem(at: source, to: copy)
            for suffix in ["-wal", "-journal"] {
                let companion = URL(fileURLWithPath: source.path + suffix)
                if fileManager.fileExists(atPath: companion.path) { try fileManager.copyItem(at: companion, to: URL(fileURLWithPath: copy.path + suffix)) }
            }
        } catch {
            throw PickyVaultImportFailure.databaseUnreadable
        }
        return try Self.query(copy)
    }

    /// The `logins` table by column name, so Chrome's other columns, and the ones a version lacks, do not matter.
    private static func query(_ database: URL) throws -> [StoredLogin] {
        var handle: OpaquePointer?
        guard sqlite3_open_v2(database.path, &handle, SQLITE_OPEN_READONLY, nil) == SQLITE_OK, let db = handle else {
            sqlite3_close(handle)
            throw PickyVaultImportFailure.databaseUnreadable
        }
        defer { sqlite3_close(db) }

        let present = try columnNames(of: "logins", in: db)
        guard present.contains("password_value"), present.contains("username_value"),
              present.contains("origin_url") || present.contains("signon_realm") else { throw PickyVaultImportFailure.databaseUnreadable }
        let wanted = ["origin_url", "signon_realm", "username_value", "password_value", "blacklisted_by_user", "date_last_used", "date_created"].filter(present.contains)
        let slot = Dictionary(uniqueKeysWithValues: wanted.enumerated().map { ($1, Int32($0)) })

        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT \(wanted.joined(separator: ", ")) FROM logins", -1, &statement, nil) == SQLITE_OK else {
            throw PickyVaultImportFailure.databaseUnreadable
        }
        defer { sqlite3_finalize(statement) }

        func text(_ name: String, _ statement: OpaquePointer?) -> String {
            guard let column = slot[name], let raw = sqlite3_column_text(statement, column) else { return "" }
            return String(cString: raw)
        }
        func number(_ name: String, _ statement: OpaquePointer?) -> Int64 {
            guard let column = slot[name] else { return 0 }
            return sqlite3_column_int64(statement, column)
        }
        var logins: [StoredLogin] = []
        while true {
            let step = sqlite3_step(statement)
            if step == SQLITE_DONE { break }
            guard step == SQLITE_ROW else { throw PickyVaultImportFailure.databaseUnreadable }
            // "Never save for this site" is a row of this table too, with no password.
            if number("blacklisted_by_user", statement) == 1 { continue }
            guard let column = slot["password_value"], sqlite3_column_bytes(statement, column) > 0, let bytes = sqlite3_column_blob(statement, column) else { continue }
            let encrypted = Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, column)))
            let origin = text("origin_url", statement)
            let lastUsed = number("date_last_used", statement)
            logins.append(StoredLogin(
                url: origin.isEmpty ? text("signon_realm", statement) : origin,
                username: text("username_value", statement),
                encrypted: encrypted,
                recency: lastUsed > 0 ? lastUsed : number("date_created", statement)
            ))
        }
        return logins
    }

    private static func columnNames(of table: String, in db: OpaquePointer) throws -> Set<String> {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, "PRAGMA table_info(\(table))", -1, &statement, nil) == SQLITE_OK else {
            throw PickyVaultImportFailure.databaseUnreadable
        }
        defer { sqlite3_finalize(statement) }
        var names: Set<String> = []
        while sqlite3_step(statement) == SQLITE_ROW {
            if let raw = sqlite3_column_text(statement, 1) { names.insert(String(cString: raw)) }
        }
        return names
    }
}
