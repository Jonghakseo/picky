//
//  PickyVaultImportModelTests.swift
//  PickyTests
//
//  What the import window sends and where it opens (docs/vault-implementation.md 11.7): the items an import makes carry their
//  source (the Chrome profile it read, or the file), and importing again from a group opens the window on that source. Chrome is a
//  data folder the test makes, with the password encrypted under an injected secret; the user's own Chrome and Keychain are not read.
//

import Foundation
import SQLite3
import Testing
@testable import Picky

@MainActor
struct PickyVaultImportModelTests {
    /// `Lab-Pass-7391!` under the key derived from `secret` (made independently with openssl; see `PickyChromeSourceTests`).
    private static let secret = "TEST-safe-storage-not-a-real-key=="
    private static let passwordHex = "763130cf04cd52e8bb9851b046362fbd324a6e"

    private struct FixedKey: PickyChromeSafeStorageKeyProviding {
        func safeStorageSecret() throws -> Data { Data(PickyVaultImportModelTests.secret.utf8) }
    }

    private final class Host {
        var commands: [PickyCommandEnvelope] = []
        weak var store: PickyVaultStore?

        func receive(_ command: PickyCommandEnvelope) {
            commands.append(command)
            Task { @MainActor [weak self] in
                guard let store = self?.store, command.type == .createVaultItems else { return }
                store.apply(.commandResult(PickyVaultCommandResult(
                    commandId: command.id, item: nil, uses: nil, created: (command.items ?? []).map(\.id), rejected: []
                )))
            }
        }

        var drafts: [PickyVaultItemDraft] { commands.flatMap { $0.items ?? [] } }
    }

    private func makeStore() -> (PickyVaultStore, Host) {
        let host = Host()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: PickyVaultInMemoryValueStore(), commandTimeout: .seconds(5)))
        host.store = store
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: [], grants: [], notices: []))
        return (store, host)
    }

    /// A Chrome data folder with the profiles `names` (folder `Default`, `Profile 1`, ...), the first holding one saved login.
    private func chromeSandbox(profileNames names: [String]) throws -> (PickyChromeSource, URL) {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("picky-import-model-test-\(UUID().uuidString)", isDirectory: true)
        let root = base.appendingPathComponent("Chrome", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var cache: [String] = []
        for (index, name) in names.enumerated() {
            let folder = index == 0 ? "Default" : "Profile \(index)"
            try FileManager.default.createDirectory(at: root.appendingPathComponent(folder), withIntermediateDirectories: true)
            cache.append("\"\(folder)\": {\"name\": \"\(name)\"}")
        }
        try Data("{\"profile\": {\"info_cache\": {\(cache.joined(separator: ","))}}}".utf8).write(to: root.appendingPathComponent("Local State"))
        try writeLogin(to: root.appendingPathComponent("Default/Login Data"))
        return (PickyChromeSource(root: root, keyProvider: FixedKey(), scratchDirectory: base), base)
    }

    private func writeLogin(to url: URL) throws {
        var db: OpaquePointer?
        guard sqlite3_open(url.path, &db) == SQLITE_OK, let db else { throw CocoaError(.fileWriteUnknown) }
        defer { sqlite3_close(db) }
        let create = "CREATE TABLE logins (origin_url VARCHAR NOT NULL, username_value VARCHAR, password_value BLOB, signon_realm VARCHAR NOT NULL, date_created INTEGER NOT NULL, blacklisted_by_user INTEGER NOT NULL, date_last_used INTEGER)"
        guard sqlite3_exec(db, create, nil, nil, nil) == SQLITE_OK else { throw CocoaError(.fileWriteUnknown) }
        var bytes: [UInt8] = []
        var index = Self.passwordHex.startIndex
        while index < Self.passwordHex.endIndex {
            let next = Self.passwordHex.index(index, offsetBy: 2)
            bytes.append(UInt8(Self.passwordHex[index..<next], radix: 16)!)
            index = next
        }
        var statement: OpaquePointer?
        let insert = "INSERT INTO logins (origin_url, signon_realm, username_value, password_value, blacklisted_by_user, date_created, date_last_used) VALUES ('https://github.com/login', 'https://github.com/', 'me', ?, 0, 1, 1)"
        guard sqlite3_prepare_v2(db, insert, -1, &statement, nil) == SQLITE_OK else { throw CocoaError(.fileWriteUnknown) }
        _ = bytes.withUnsafeBytes { sqlite3_bind_blob(statement, 1, $0.baseAddress, Int32(bytes.count), unsafeBitCast(-1, to: sqlite3_destructor_type.self)) }
        let step = sqlite3_step(statement)
        sqlite3_finalize(statement)
        guard step == SQLITE_DONE else { throw CocoaError(.fileWriteUnknown) }
    }

    private func wait(for model: PickyVaultImportModel, until reached: (PickyVaultImportModel.Phase) -> Bool) async {
        for _ in 0..<600 where !reached(model.phase) { try? await Task.sleep(for: .milliseconds(10)) }
    }

    private func isReview(_ phase: PickyVaultImportModel.Phase) -> Bool { if case .review = phase { true } else { false } }
    private func isFinished(_ phase: PickyVaultImportModel.Phase) -> Bool { if case .finished = phase { true } else { false } }

    // MARK: - What the items carry

    @Test func loginsReadFromAChromeProfileCarryTheProfileNameAsTheirSource() async throws {
        let (store, host) = makeStore()
        let (chrome, base) = try chromeSandbox(profileNames: ["개인", "Work"])
        defer { try? FileManager.default.removeItem(at: base) }
        var finished: [(PickyVaultImportOutcome, PickyVaultSource)] = []
        let model = PickyVaultImportModel(
            store: store,
            environment: .init(chrome: chrome, readFile: { _ in nil }, trash: { _ in false }),
            onFinished: { finished.append(($0, $1)) }
        )
        model.loadProfiles()
        for _ in 0..<600 where model.profilesState == .loading { try? await Task.sleep(for: .milliseconds(10)) }

        model.readChrome()
        await wait(for: model) { isReview($0) }
        model.startImport()
        await wait(for: model) { isFinished($0) }
        await store.settleForTesting()

        let expected = PickyVaultSource(kind: .chrome, label: "개인")
        #expect(host.drafts.count == 1)
        #expect(host.drafts.first?.source == expected)
        #expect(finished.count == 1 && finished[0].0.created == 1 && finished[0].1 == expected)
    }

    @Test func loginsReadFromAFileCarryNoLabelAndTheFileKind() async throws {
        let (store, host) = makeStore()
        let csv = Data("name,url,username,password\nGitHub,https://github.com/login,me,pw\n".utf8)
        var finished: [PickyVaultSource] = []
        let model = PickyVaultImportModel(
            store: store,
            environment: .init(chrome: PickyChromeSource(root: URL(fileURLWithPath: "/nonexistent"), keyProvider: FixedKey()), readFile: { _ in csv }, trash: { _ in true }),
            onFinished: { _, source in finished.append(source) }
        )
        model.source = .file
        model.movesFileToTrash = false

        model.readFile(at: URL(fileURLWithPath: "/tmp/export.csv"))
        await wait(for: model) { isReview($0) }
        model.startImport()
        await wait(for: model) { isFinished($0) }
        await store.settleForTesting()

        #expect(host.drafts.map(\.source) == [.file])
        #expect(finished == [.file])
    }

    @Test func theSettingsChosenOnTheReviewScreenAreNotKeptForTheNextRead() async throws {
        let (store, _) = makeStore()
        let csv = Data("name,url,username,password\nGitHub,https://github.com/login,me,pw\n".utf8)
        let model = PickyVaultImportModel(
            store: store,
            environment: .init(chrome: PickyChromeSource(root: URL(fileURLWithPath: "/nonexistent"), keyProvider: FixedKey()), readFile: { _ in csv }, trash: { _ in true })
        )
        model.source = .file
        model.readFile(at: URL(fileURLWithPath: "/tmp/export.csv"))
        await wait(for: model) { isReview($0) }

        model.settings = PickyVaultImportSettings(subject: .main, approval: .direct)
        model.reset()

        #expect(model.settings == PickyVaultImportSettings())
    }

    // MARK: - Importing again

    @Test func importingAgainFromAChromeGroupOpensOnThatProfileAndFallsBackToTheFirstOne() async throws {
        let (store, _) = makeStore()
        let (chrome, base) = try chromeSandbox(profileNames: ["개인", "Work"])
        defer { try? FileManager.default.removeItem(at: base) }
        let environment = PickyVaultImportModel.Environment(chrome: chrome, readFile: { _ in nil }, trash: { _ in false })

        let again = PickyVaultImportModel(store: store, environment: environment, startingWith: PickyVaultSource(kind: .chrome, label: "Work"))
        again.loadProfiles()
        for _ in 0..<600 where again.profilesState == .loading { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(again.source == .chrome)
        #expect(again.selectedProfile?.name == "Work")

        let gone = PickyVaultImportModel(store: store, environment: environment, startingWith: PickyVaultSource(kind: .chrome, label: "Deleted profile"))
        gone.loadProfiles()
        for _ in 0..<600 where gone.profilesState == .loading { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(gone.selectedProfile?.name == "개인")
    }

    @Test func importingAgainFromAFileGroupOpensOnTheFileTab() {
        let (store, _) = makeStore()
        let model = PickyVaultImportModel(store: store, startingWith: .file)
        #expect(model.source == .file)
        #expect(PickyVaultImportModel(store: store).source == .chrome)
    }
}
