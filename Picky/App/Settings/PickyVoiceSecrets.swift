//
//  PickyVoiceSecrets.swift
//  Picky
//
//  The voice API keys typed into Settings live in the Keychain, one
//  `PickySecretStore` item per key (step 1d of docs/multi-platform-plan.md).
//  Their `PickySettings` fields stay for one release, so a settings.json
//  written before the move, or by an older build after a downgrade, still
//  loads. A key found there is moved to the Keychain and cleared from the
//  file only after the Keychain returns it.
//

import Foundation

/// A voice API key and the `PickySettings` field it used to live in.
enum PickyVoiceSecret: CaseIterable {
    case azureOpenAIAPIKey
    case azureOpenAITTSAPIKey
    case openAITTSAPIKey
    case openAISTTAPIKey
    case elevenLabsTTSAPIKey
    case elevenLabsSTTAPIKey

    var account: PickySecretAccount {
        switch self {
        case .azureOpenAIAPIKey: .azureOpenAIAPIKey
        case .azureOpenAITTSAPIKey: .azureOpenAITTSAPIKey
        case .openAITTSAPIKey: .openAITTSAPIKey
        case .openAISTTAPIKey: .openAISTTAPIKey
        case .elevenLabsTTSAPIKey: .elevenLabsTTSAPIKey
        case .elevenLabsSTTAPIKey: .elevenLabsSTTAPIKey
        }
    }

    var field: WritableKeyPath<PickySettings, String> {
        switch self {
        case .azureOpenAIAPIKey: \.azureOpenAIAPIKey
        case .azureOpenAITTSAPIKey: \.azureOpenAITTSAPIKey
        case .openAITTSAPIKey: \.openAITTSAPIKey
        case .openAISTTAPIKey: \.openAISTTAPIKey
        case .elevenLabsTTSAPIKey: \.elevenLabsTTSAPIKey
        case .elevenLabsSTTAPIKey: \.elevenLabsSTTAPIKey
        }
    }
}

enum PickyVoiceSecrets {
    /// The key to use. A value still in settings.json comes first: it is
    /// either waiting to move or one an older build saved after the move,
    /// so it is the newest the user typed. Otherwise the Keychain's.
    static func value(_ secret: PickyVoiceSecret, in settings: PickySettings, store: PickySecretStoring) -> String {
        let leftover = settings[keyPath: secret.field].trimmingCharacters(in: .whitespacesAndNewlines)
        return leftover.isEmpty ? (store.secret(for: secret.account) ?? "") : leftover
    }

    /// `settings` with every key field holding the key to use, for code that
    /// reads the fields, such as the voice provider factories.
    static func resolved(_ settings: PickySettings, store: PickySecretStoring) -> PickySettings {
        var resolved = settings
        for secret in PickyVoiceSecret.allCases {
            resolved[keyPath: secret.field] = value(secret, in: settings, store: store)
        }
        return resolved
    }

    /// Saves a key in the Keychain and clears its field; an empty key deletes
    /// it. When the Keychain refuses, the field keeps the key so it still
    /// works, and the next launch tries to move it again.
    @discardableResult
    static func save(_ key: String, for secret: PickyVoiceSecret, in settings: inout PickySettings, store: PickySecretStoring) -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let saved = store.setSecret(trimmed, for: secret.account)
        settings[keyPath: secret.field] = saved ? "" : trimmed
        return saved
    }

    /// The settings screen's save: writes only a key that differs from the one in use.
    @discardableResult
    static func saveIfChanged(_ key: String, for secret: PickyVoiceSecret, in settings: inout PickySettings, store: PickySecretStoring) -> Bool {
        guard key.trimmingCharacters(in: .whitespacesAndNewlines) != value(secret, in: settings, store: store) else { return true }
        return save(key, for: secret, in: &settings, store: store)
    }

    /// How many keys `settings` still holds in its fields.
    static func keysInSettings(_ settings: PickySettings) -> Int {
        PickyVoiceSecret.allCases.filter { !settings[keyPath: $0.field].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.count
    }

    /// Moves every key still in `settings` to the Keychain.
    static func moveToKeychain(_ settings: inout PickySettings, store: PickySecretStoring) {
        for secret in PickyVoiceSecret.allCases where !settings[keyPath: secret.field].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            save(settings[keyPath: secret.field], for: secret, in: &settings, store: store)
        }
    }

    /// App launch: moves the keys settings.json still holds. Writes the file
    /// only when it has one. Never throws; a key the Keychain refused stays in
    /// the file for the next launch.
    @MainActor
    static func moveKeysOutOfSettingsFile(
        settingsStore: PickySettingsStore,
        persistence: PickySettingsPersistenceCoordinator,
        store: PickySecretStoring
    ) async {
        guard let current = try? settingsStore.loadStrict() else { return }
        let found = keysInSettings(current)
        guard found > 0 else { return }
        do {
            let written = try await persistence.persist(notification: .settingsDidSave) { settings in
                moveToKeychain(&settings, store: store)
            }
            let kept = keysInSettings(written)
            pickySessionLog("voice keys moved to Keychain moved=\(found - kept) kept=\(kept)")
        } catch {
            pickySessionLog("voice keys move to Keychain failed error=\(error)")
        }
    }
}
