//
//  PickyChromeSourceTests.swift
//  PickyTests
//
//  Reading Chrome's own store (docs/vault-implementation.md 11.2), against a Chrome data folder the test makes: a `Local State`, and
//  a `Login Data` SQLite file whose passwords were encrypted with the secret `TEST-safe-storage-not-a-real-key==`. The expected
//  passwords come from vectors made independently with openssl (PBKDF2-HMAC-SHA1, salt `saltysalt`, 1003 rounds, AES-128-CBC, an IV
//  of 16 spaces), not from the code under test. The user's own Chrome and Keychain are never touched: the secret is injected.
//

import Foundation
import SQLite3
import Testing
@testable import Picky

struct PickyChromeSourceTests {
    private static let secret = "TEST-safe-storage-not-a-real-key=="
    private static let derivedKeyHex = "1c525fca35b68fa136eb572c8efecd0a"
    /// Password -> its `v10` ciphertext under the key above.
    private static let vectors: [(plain: String, hex: String)] = [
        ("Lab-Pass-7391!", "763130cf04cd52e8bb9851b046362fbd324a6e"),
        ("비밀번호-é-16bytes!!", "7631302cdccdd3ee34bb7503c8a176385af304ff44e4939708ddb9f560d883ca974cba"),
        ("0123456789abcdef", "763130757b32bc7edae3bc2d72fc242299b5b99ceea631831ff25a8c78dee8f9a17b4c"),
    ]

    private struct FixedKey: PickyChromeSafeStorageKeyProviding {
        var result: Result<Data, PickyVaultImportFailure>
        func safeStorageSecret() throws -> Data { try result.get() }
        static let right = FixedKey(result: .success(Data(PickyChromeSourceTests.secret.utf8)))
    }

    /// A scratch area for one test: Chrome's data folder and the folder the copy of `Login Data` goes to.
    private struct Sandbox {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("picky-chrome-test-\(UUID().uuidString)", isDirectory: true)
        var chrome: URL { base.appendingPathComponent("Chrome", isDirectory: true) }
        var scratch: URL { base.appendingPathComponent("scratch", isDirectory: true) }

        init() throws {
            try FileManager.default.createDirectory(at: chrome, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        }

        func remove() { try? FileManager.default.removeItem(at: base) }

        func source(_ key: FixedKey = .right) -> PickyChromeSource {
            PickyChromeSource(root: chrome, keyProvider: key, scratchDirectory: scratch)
        }

        var scratchIsEmpty: Bool { ((try? FileManager.default.contentsOfDirectory(atPath: scratch.path)) ?? []).isEmpty }
    }

    private struct Row {
        var origin: String
        var username: String
        var password: Data
        var blacklisted = 0
        var lastUsed: Int64 = 0
        var created: Int64 = 0
    }

    private static func data(hex: String) -> Data {
        var bytes: [UInt8] = []
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            bytes.append(UInt8(hex[index..<next], radix: 16)!)
            index = next
        }
        return Data(bytes)
    }

    /// Writes a `Login Data` with the `logins` table of Chrome, which has more columns than the import reads.
    private func writeLoginData(_ rows: [Row], to url: URL) throws {
        var db: OpaquePointer?
        guard sqlite3_open(url.path, &db) == SQLITE_OK, let db else { throw CocoaError(.fileWriteUnknown) }
        defer { sqlite3_close(db) }
        let create = """
        CREATE TABLE logins (origin_url VARCHAR NOT NULL, action_url VARCHAR, username_element VARCHAR, username_value VARCHAR,
        password_element VARCHAR, password_value BLOB, submit_element VARCHAR, signon_realm VARCHAR NOT NULL, date_created INTEGER NOT NULL,
        blacklisted_by_user INTEGER NOT NULL, times_used INTEGER, date_last_used INTEGER)
        """
        guard sqlite3_exec(db, create, nil, nil, nil) == SQLITE_OK else { throw CocoaError(.fileWriteUnknown) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for row in rows {
            var statement: OpaquePointer?
            let insert = "INSERT INTO logins (origin_url, signon_realm, username_value, password_value, blacklisted_by_user, date_created, date_last_used, times_used) VALUES (?, ?, ?, ?, ?, ?, ?, 1)"
            guard sqlite3_prepare_v2(db, insert, -1, &statement, nil) == SQLITE_OK else { throw CocoaError(.fileWriteUnknown) }
            sqlite3_bind_text(statement, 1, row.origin, -1, transient)
            sqlite3_bind_text(statement, 2, row.origin, -1, transient)
            sqlite3_bind_text(statement, 3, row.username, -1, transient)
            _ = row.password.withUnsafeBytes { sqlite3_bind_blob(statement, 4, $0.baseAddress, Int32(row.password.count), transient) }
            sqlite3_bind_int(statement, 5, Int32(row.blacklisted))
            sqlite3_bind_int64(statement, 6, row.created)
            sqlite3_bind_int64(statement, 7, row.lastUsed)
            let step = sqlite3_step(statement)
            sqlite3_finalize(statement)
            guard step == SQLITE_DONE else { throw CocoaError(.fileWriteUnknown) }
        }
    }

    private func addProfile(_ folder: String, rows: [Row], in sandbox: Sandbox) throws {
        let directory = sandbox.chrome.appendingPathComponent(folder, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try writeLoginData(rows, to: directory.appendingPathComponent("Login Data"))
    }

    private var sampleRows: [Row] {
        [
            Row(origin: "https://github.com/login", username: "me", password: Self.data(hex: Self.vectors[0].hex), lastUsed: 300),
            Row(origin: "https://example.org/", username: "사용자", password: Self.data(hex: Self.vectors[1].hex), created: 200),
            Row(origin: "https://a.example/", username: "", password: Self.data(hex: Self.vectors[2].hex), lastUsed: 100),
        ]
    }

    // MARK: - Crypto

    @Test func theKeyChromeDerivesMatchesAnIndependentDerivation() throws {
        let key = try #require(PickyChromeSafeStorageCrypto.derivedKey(from: Data(Self.secret.utf8)))
        #expect(key.map { String(format: "%02x", $0) }.joined() == Self.derivedKeyHex)
    }

    @Test func eachVectorDecryptsToItsPasswordAndAnotherKeyDoesNot() throws {
        let key = try #require(PickyChromeSafeStorageCrypto.derivedKey(from: Data(Self.secret.utf8)))
        for vector in Self.vectors {
            #expect(PickyChromeSafeStorageCrypto.decrypt(Self.data(hex: vector.hex), key: key) == vector.plain)
        }
        let other = try #require(PickyChromeSafeStorageCrypto.derivedKey(from: Data("another-secret".utf8)))
        for vector in Self.vectors {
            #expect(PickyChromeSafeStorageCrypto.decrypt(Self.data(hex: vector.hex), key: other) != vector.plain)
        }
    }

    // MARK: - Reading

    @Test func readsTheLoginsOfAProfileAndDecryptsTheirPasswords() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        try addProfile("Default", rows: sampleRows, in: sandbox)
        let profile = PickyChromeProfile(folder: "Default", name: "Person", email: nil)

        let result = try sandbox.source().read(profile)

        #expect(result.unreadable == 0)
        let byURL = Dictionary(uniqueKeysWithValues: result.candidates.map { ($0.url, $0) })
        #expect(byURL["https://github.com/login"]?.password == Self.vectors[0].plain)
        #expect(byURL["https://github.com/login"]?.username == "me")
        #expect(byURL["https://example.org/"]?.password == Self.vectors[1].plain)
        #expect(byURL["https://example.org/"]?.username == "사용자")
        #expect(byURL["https://a.example/"]?.password == Self.vectors[2].plain)
        // The last use is the recency; a login never used falls back to when it was created.
        #expect(byURL["https://github.com/login"]?.recency == 300)
        #expect(byURL["https://example.org/"]?.recency == 200)
        #expect(result.candidates.count == 3)
    }

    @Test func aSiteMarkedNeverSaveAndAnEmptyPasswordAreLeftOut() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        var rows = sampleRows
        rows.append(Row(origin: "https://never.example/", username: "", password: Data(), blacklisted: 1))
        rows.append(Row(origin: "https://blank.example/", username: "u", password: Data()))
        try addProfile("Default", rows: rows, in: sandbox)

        let result = try sandbox.source().read(PickyChromeProfile(folder: "Default", name: "P", email: nil))

        #expect(Set(result.candidates.map(\.url)) == ["https://github.com/login", "https://example.org/", "https://a.example/"])
        #expect(result.unreadable == 0)
    }

    @Test func aPasswordInAnotherStorageVersionIsCountedAsNotReadAndTheRestStillComes() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        var rows = sampleRows
        rows.append(Row(origin: "https://future.example/", username: "u", password: Data("v11".utf8) + Data(repeating: 7, count: 32)))
        try addProfile("Default", rows: rows, in: sandbox)

        let result = try sandbox.source().read(PickyChromeProfile(folder: "Default", name: "P", email: nil))

        #expect(result.candidates.count == 3)
        #expect(result.unreadable == 1)
    }

    @Test func aKeyThatDoesNotMatchEndsAsAChangedFormatAndImportsNothing() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        try addProfile("Default", rows: sampleRows, in: sandbox)
        let wrong = FixedKey(result: .success(Data("some-other-chrome-secret".utf8)))

        #expect(throws: PickyVaultImportFailure.formatChanged) {
            try sandbox.source(wrong).read(PickyChromeProfile(folder: "Default", name: "P", email: nil))
        }
    }

    @Test func aRefusedKeychainWindowAndAMissingKeyAreToldApart() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        try addProfile("Default", rows: sampleRows, in: sandbox)
        let profile = PickyChromeProfile(folder: "Default", name: "P", email: nil)

        #expect(throws: PickyVaultImportFailure.keychainDenied) { try sandbox.source(FixedKey(result: .failure(.keychainDenied))).read(profile) }
        #expect(throws: PickyVaultImportFailure.keychainKeyMissing) { try sandbox.source(FixedKey(result: .failure(.keychainKeyMissing))).read(profile) }
    }

    @Test func theKeychainIsNotAskedWhenThereIsNoPasswordToRead() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        try addProfile("Default", rows: [Row(origin: "https://never.example/", username: "", password: Data(), blacklisted: 1)], in: sandbox)

        let result = try sandbox.source(FixedKey(result: .failure(.keychainDenied))).read(PickyChromeProfile(folder: "Default", name: "P", email: nil))

        #expect(result.candidates.isEmpty && result.unreadable == 0)
    }

    @Test func missingFoldersAndFilesAndANonDatabaseEndTheReadWithTheirOwnFailure() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let profile = PickyChromeProfile(folder: "Default", name: "P", email: nil)
        // No such profile folder.
        #expect(throws: PickyVaultImportFailure.chromeNotFound) { try sandbox.source().read(profile) }
        // The folder is there, the login file is not.
        try FileManager.default.createDirectory(at: sandbox.chrome.appendingPathComponent("Default"), withIntermediateDirectories: true)
        #expect(throws: PickyVaultImportFailure.databaseUnreadable) { try sandbox.source().read(profile) }
        // The file is there and is not a database.
        try Data("this is not sqlite".utf8).write(to: sandbox.chrome.appendingPathComponent("Default/Login Data"))
        #expect(throws: PickyVaultImportFailure.databaseUnreadable) { try sandbox.source().read(profile) }
        // Chrome's data folder itself is not there.
        let missing = PickyChromeSource(root: sandbox.base.appendingPathComponent("no-chrome"), keyProvider: FixedKey.right, scratchDirectory: sandbox.scratch)
        #expect(throws: PickyVaultImportFailure.chromeNotFound) { try missing.profiles() }
    }

    @Test func theCopyOfTheLoginFileIsGoneWhateverTheOutcomeAndTheOriginalIsUntouched() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        try addProfile("Default", rows: sampleRows, in: sandbox)
        let original = sandbox.chrome.appendingPathComponent("Default/Login Data")
        let before = try Data(contentsOf: original)
        let profile = PickyChromeProfile(folder: "Default", name: "P", email: nil)

        _ = try sandbox.source().read(profile)
        #expect(sandbox.scratchIsEmpty)
        _ = try? sandbox.source(FixedKey(result: .failure(.keychainDenied))).read(profile)
        #expect(sandbox.scratchIsEmpty)
        _ = try? sandbox.source(FixedKey(result: .success(Data("wrong".utf8)))).read(profile)
        #expect(sandbox.scratchIsEmpty)
        #expect(try Data(contentsOf: original) == before)
    }

    @Test func theLoginsSavedToTheGoogleAccountAreReadWithTheOthers() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let directory = sandbox.chrome.appendingPathComponent("Default", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try writeLoginData([sampleRows[0]], to: directory.appendingPathComponent("Login Data"))
        try writeLoginData([sampleRows[1]], to: directory.appendingPathComponent("Login Data For Account"))

        let result = try sandbox.source().read(PickyChromeProfile(folder: "Default", name: "P", email: nil))

        #expect(Set(result.candidates.map(\.url)) == ["https://github.com/login", "https://example.org/"])
    }

    // MARK: - Profiles

    @Test func profilesComeFromLocalStateWithDefaultFirstAndSkipOnesWhoseFolderIsGone() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        for folder in ["Default", "Profile 2", "Profile 10"] {
            try FileManager.default.createDirectory(at: sandbox.chrome.appendingPathComponent(folder), withIntermediateDirectories: true)
        }
        let state = """
        {"profile": {"info_cache": {
          "Profile 10": {"name": "Ten"},
          "Profile 2": {"name": "Work", "user_name": "me@work.example"},
          "Default": {"name": "Person 1", "user_name": "me@example.com"},
          "Profile 7": {"name": "Deleted"}
        }}}
        """
        try Data(state.utf8).write(to: sandbox.chrome.appendingPathComponent("Local State"))

        let profiles = try sandbox.source().profiles()

        #expect(profiles.map(\.folder) == ["Default", "Profile 2", "Profile 10"])
        #expect(profiles[0] == PickyChromeProfile(folder: "Default", name: "Person 1", email: "me@example.com"))
        #expect(profiles[1].email == "me@work.example")
        #expect(profiles[2].email == nil)
    }

    @Test func withoutLocalStateTheFoldersThatHoldLoginsAreTheProfiles() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        try addProfile("Default", rows: [], in: sandbox)
        try addProfile("Profile 1", rows: [], in: sandbox)
        try FileManager.default.createDirectory(at: sandbox.chrome.appendingPathComponent("Crashpad"), withIntermediateDirectories: true)

        let profiles = try sandbox.source().profiles()

        #expect(profiles.map(\.folder) == ["Default", "Profile 1"])
    }

    @Test func aChromeFolderWithNoProfilesIsNotAChromeToRead() throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }

        #expect(throws: PickyVaultImportFailure.chromeNotFound) { try sandbox.source().profiles() }
    }
}
