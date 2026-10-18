//
//  PickyVoiceSecretsTests.swift
//  PickyTests
//
//  Voice API keys moved from settings.json to the Keychain (step 1d of
//  docs/multi-platform-plan.md). Settings persistence is real, in a temp
//  folder; only the Keychain is replaced by an in-memory store.
//

import Foundation
import Testing
@testable import Picky

/// A Keychain that refuses every change, as a locked or denied one would.
private final class RefusingSecretStore: PickySecretStoring {
    func secret(for account: PickySecretAccount) -> String? { nil }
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

    /// A settings.json written before the move, with keys in plain JSON.
    private func writeSettingsWithKeys(_ store: PickySettingsStore, root: URL) throws {
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.sttProvider = .openai
        settings.openAISTTAPIKey = "sk-stt"
        settings.elevenLabsTTSAPIKey = "el-tts"
        try store.save(settings)
    }

    private func moveKeys(_ store: PickySettingsStore, keychain: PickySecretStoring) async {
        await PickyVoiceSecrets.moveKeysOutOfSettingsFile(
            settingsStore: store,
            persistence: PickySettingsPersistenceCoordinator(store: store),
            store: keychain
        )
    }

    private func blankSettings() -> PickySettings {
        PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
    }

    @Test func launchMovesKeysOutOfSettingsJSONAndProvidersStillFindThem() async throws {
        let (settingsStore, root) = try makeSettingsStore()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeSettingsWithKeys(settingsStore, root: root)
        let keychain = PickyInMemorySecretStore()

        await moveKeys(settingsStore, keychain: keychain)

        let file = try String(contentsOf: settingsStore.url, encoding: .utf8)
        #expect(!file.contains("sk-stt"))
        #expect(!file.contains("el-tts"))
        #expect(keychain.secret(for: .openAISTTAPIKey) == "sk-stt")
        #expect(keychain.secret(for: .elevenLabsTTSAPIKey) == "el-tts")

        let settings = try settingsStore.loadStrict()
        let provider = BuddyTranscriptionProviderFactory.makeDefaultProvider(settings: settings, environment: [:], secretStore: keychain)
        #expect(provider.isConfigured)
        #expect(BuddyTranscriptionProviderFactory.makeOpenAISTTConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "sk-stt")
        #expect(PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "el-tts")
    }

    @Test func aKeyTheKeychainRefusesStaysInSettingsJSONAndKeepsWorking() async throws {
        let (settingsStore, root) = try makeSettingsStore()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeSettingsWithKeys(settingsStore, root: root)
        let keychain = RefusingSecretStore()

        await moveKeys(settingsStore, keychain: keychain)

        let settings = try settingsStore.loadStrict()
        #expect(settings.openAISTTAPIKey == "sk-stt")
        #expect(settings.elevenLabsTTSAPIKey == "el-tts")
        #expect(BuddyTranscriptionProviderFactory.makeOpenAISTTConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "sk-stt")
    }

    /// After a downgrade an older build writes a re-entered key to the file;
    /// it is the newest one the user typed.
    @Test func aKeyLeftInSettingsJSONWinsOverTheKeychainUntilItMoves() {
        var settings = blankSettings()
        settings.openAISTTAPIKey = "sk-new"
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("sk-old", for: .openAISTTAPIKey)

        #expect(BuddyTranscriptionProviderFactory.makeOpenAISTTConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "sk-new")

        PickyVoiceSecrets.moveToKeychain(&settings, store: keychain)
        #expect(settings.openAISTTAPIKey.isEmpty)
        #expect(keychain.secret(for: .openAISTTAPIKey) == "sk-new")
    }

    /// Spoken replies fall back to the same provider's transcription key,
    /// wherever that key is stored.
    @Test func speechFallsBackToTheTranscriptionKeyInTheKeychain() {
        let settings = blankSettings()
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("sk-stt", for: .openAISTTAPIKey)
        keychain.setSecret("el-stt", for: .elevenLabsSTTAPIKey)

        #expect(PickySpeechPlaybackProviderFactory.makeOpenAITTSConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "sk-stt")
        #expect(PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == "el-stt")
    }

    /// The settings screen saves through this: clearing a field removes the
    /// key, whether it was still in the file or already in the Keychain.
    @Test func clearingAKeyInSettingsRemovesItEverywhere() {
        var settings = blankSettings()
        settings.openAISTTAPIKey = "sk-plain"
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("sk-old", for: .openAISTTAPIKey)

        PickyVoiceSecrets.saveIfChanged("", for: .openAISTTAPIKey, in: &settings, store: keychain)

        #expect(settings.openAISTTAPIKey.isEmpty)
        #expect(keychain.secret(for: .openAISTTAPIKey) == nil)
        #expect(BuddyTranscriptionProviderFactory.makeOpenAISTTConfiguration(settings: settings, environment: [:], secretStore: keychain).apiKey == nil)
    }

    /// The voice stack is rebuilt when this snapshot changes, so a key saved
    /// only in the Keychain must change it.
    @Test func aKeySavedInTheKeychainChangesTheVoiceProviderSnapshot() {
        var settings = blankSettings()
        let keychain = PickyInMemorySecretStore()
        let before = PickyVoiceProviderSettings(settings, secretStore: keychain)

        PickyVoiceSecrets.save("sk-new", for: .openAISTTAPIKey, in: &settings, store: keychain)

        #expect(settings.openAISTTAPIKey.isEmpty)
        #expect(PickyVoiceProviderSettings(settings, secretStore: keychain) != before)
    }
}
