//
//  PickyVoiceSecretsTests.swift
//  PickyTests
//
//  Voice API keys live in the Keychain (step 1d of docs/multi-platform-plan.md);
//  settings.json files that older builds wrote still hold them. Settings
//  persistence is real, in a temp folder; only the Keychain is replaced by an
//  in-memory store.
//

import Foundation
import Testing
@testable import Picky

/// A Keychain that refuses every change, as a locked or denied one would.
private final class RefusingSecretStore: PickySecretStoring {
    private let stored: [PickySecretAccount: String]

    init(stored: [PickySecretAccount: String] = [:]) { self.stored = stored }

    func secret(for account: PickySecretAccount) -> String? { stored[account] }
    func setSecret(_ value: String, for account: PickySecretAccount) -> Bool { false }
}

@MainActor
struct PickyVoiceSecretsTests {
    private func makeSettingsStore() throws -> (store: PickySettingsStore, root: URL) {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-voice-secrets-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return (PickySettingsStore(appSupportRoot: root), root)
    }

    /// A settings.json that an older build wrote, with keys in plain JSON.
    private func writeSettingsWithKeys(
        _ store: PickySettingsStore,
        root: URL,
        keys: [String: String] = ["openAISTTAPIKey": "sk-stt", "elevenLabsTTSAPIKey": "el-tts"]
    ) throws {
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.sttProvider = .openai
        try store.save(settings)
        var object = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: store.url)) as? [String: Any])
        object.merge(keys) { _, key in key }
        try JSONSerialization.data(withJSONObject: object).write(to: store.url)
    }

    /// The launch move, then its settings.json rewrite.
    private func moveKeys(_ store: PickySettingsStore, keychain: PickySecretStoring) async {
        let persistence = PickySettingsPersistenceCoordinator(store: store)
        PickyVoiceSecrets.moveKeysOutOfSettingsFile(settingsStore: store, persistence: persistence, store: keychain)
        await persistence.flush()
    }

    private func settingsFile(_ store: PickySettingsStore) throws -> String {
        try String(contentsOf: store.url, encoding: .utf8)
    }

    @Test func launchMovesKeysOutOfSettingsJSONAndProvidersFindThem() async throws {
        let (settingsStore, root) = try makeSettingsStore()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeSettingsWithKeys(settingsStore, root: root)
        let keychain = PickyInMemorySecretStore()

        await moveKeys(settingsStore, keychain: keychain)

        let file = try settingsFile(settingsStore)
        #expect(!file.contains("sk-stt"))
        #expect(!file.contains("el-tts"))
        #expect(keychain.secret(for: .openAISTTAPIKey) == "sk-stt")
        #expect(keychain.secret(for: .elevenLabsTTSAPIKey) == "el-tts")

        let settings = try settingsStore.loadStrict()
        #expect(settings.sttProvider == .openai)
        let provider = BuddyTranscriptionProviderFactory.makeDefaultProvider(settings: settings, environment: [:], secretStore: keychain)
        #expect(provider.isConfigured)
        #expect(PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "el-tts")
    }

    /// Nothing keeps a key the Keychain refused: the user types it again.
    @Test func aKeyTheKeychainRefusesLeavesSettingsJSONToo() async throws {
        let (settingsStore, root) = try makeSettingsStore()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeSettingsWithKeys(settingsStore, root: root)
        let keychain = RefusingSecretStore()

        await moveKeys(settingsStore, keychain: keychain)

        let file = try settingsFile(settingsStore)
        #expect(!file.contains("sk-stt"))
        let settings = try settingsStore.loadStrict()
        #expect(BuddyTranscriptionProviderFactory.makeOpenAISTTConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == nil)
    }

    /// The Keychain is the one source of truth: a key left in settings.json (a
    /// rewrite that failed, a restored backup) never replaces one saved since,
    /// and only fills an account the Keychain has no key for.
    @Test func aKeyInTheKeychainWinsOverOneLeftInSettingsJSON() async throws {
        let (settingsStore, root) = try makeSettingsStore()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeSettingsWithKeys(settingsStore, root: root, keys: ["openAISTTAPIKey": "sk-stale", "elevenLabsTTSAPIKey": "el-tts"])
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("sk-saved", for: .openAISTTAPIKey)

        await moveKeys(settingsStore, keychain: keychain)

        let file = try settingsFile(settingsStore)
        #expect(keychain.secret(for: .openAISTTAPIKey) == "sk-saved")
        #expect(keychain.secret(for: .elevenLabsTTSAPIKey) == "el-tts")
        #expect(!file.contains("sk-stale"))
    }

    /// Any settings write drops the keys, since `PickySettings` has no field
    /// for them, so the launch move must have them before a later write runs.
    @Test func aSettingsWriteRightAfterTheLaunchMoveDoesNotLoseTheKeys() async throws {
        let (settingsStore, root) = try makeSettingsStore()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeSettingsWithKeys(settingsStore, root: root)
        let keychain = PickyInMemorySecretStore()
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore)

        PickyVoiceSecrets.moveKeysOutOfSettingsFile(settingsStore: settingsStore, persistence: persistence, store: keychain)
        persistence.enqueue { $0.ttsEnabled = false }
        await persistence.flush()

        #expect(keychain.secret(for: .openAISTTAPIKey) == "sk-stt")
        #expect(keychain.secret(for: .elevenLabsTTSAPIKey) == "el-tts")
        #expect(try settingsStore.loadStrict().ttsEnabled == false)
    }

    /// The settings screen keeps a key's Save button only when `saveIfChanged` is false: a refused write, never an untouched or cleared key.
    @Test func saveIfChangedReportsOnlyARefusedWriteAsUnsaved() {
        let refusing = RefusingSecretStore(stored: [.openAISTTAPIKey: "sk-saved"])
        #expect(PickyVoiceSecrets.saveIfChanged("sk-changed", for: .openAISTTAPIKey, store: refusing) == false)
        #expect(PickyVoiceSecrets.saveIfChanged("  sk-saved\n", for: .openAISTTAPIKey, store: refusing) == true)

        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("sk-saved", for: .openAISTTAPIKey)
        #expect(PickyVoiceSecrets.saveIfChanged("", for: .openAISTTAPIKey, store: keychain) == true)
        #expect(keychain.secret(for: .openAISTTAPIKey) == nil)
    }

    /// The voice stack is rebuilt when this snapshot changes, so a key saved
    /// in the Keychain alone must change it.
    @Test func aKeySavedInTheKeychainChangesTheVoiceProviderSnapshot() {
        let settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        let keychain = PickyInMemorySecretStore()
        let before = PickyVoiceProviderSettings(settings, secretStore: keychain)

        keychain.setSecret("sk-new", for: .openAISTTAPIKey)

        #expect(PickyVoiceProviderSettings(settings, secretStore: keychain) != before)
    }
}
