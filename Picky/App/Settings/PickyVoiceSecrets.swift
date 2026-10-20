//
//  PickyVoiceSecrets.swift
//  Picky
//
//  The voice API keys typed into Settings live in the Keychain, one
//  `PickySecretStore` item per key (step 1d of docs/multi-platform-plan.md).
//  Builds before 0.18.0 kept them in settings.json, and an older build still
//  does after a downgrade. `PickySettings` has no field for them, so any
//  settings write drops them; the launch move below reads them first.
//

import Foundation

enum PickyVoiceSecrets {
    /// The settings.json key that held each voice key before the move.
    static let legacySettingsKeys: [PickySecretAccount: String] = [
        .azureOpenAIAPIKey: "azureOpenAIAPIKey",
        .azureOpenAITTSAPIKey: "azureOpenAITTSAPIKey",
        .openAITTSAPIKey: "openAITTSAPIKey",
        .openAISTTAPIKey: "openAISTTAPIKey",
        .elevenLabsTTSAPIKey: "elevenLabsTTSAPIKey",
        .elevenLabsSTTAPIKey: "elevenLabsSTTAPIKey",
    ]

    /// The settings screen's save: writes only a key that differs from the
    /// saved one, and an empty key deletes it. False when the Keychain refused.
    @discardableResult
    static func saveIfChanged(_ key: String, for account: PickySecretAccount, store: PickySecretStoring) -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != (store.secret(for: account) ?? "") else { return true }
        return store.setSecret(trimmed, for: account)
    }

    /// The non-empty voice keys a settings.json holds.
    static func legacyKeys(inSettingsJSON data: Data) -> [PickySecretAccount: String] {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
        var keys: [PickySecretAccount: String] = [:]
        for (account, settingsKey) in legacySettingsKeys {
            let key = (object[settingsKey] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !key.isEmpty { keys[account] = key }
        }
        return keys
    }

    /// App launch, before anything else writes settings.json: moves the keys
    /// it holds to the Keychain, replacing the Keychain's (a key still in the
    /// file was typed into an older build, so it is the newest), then rewrites
    /// the file without them. A key the Keychain refuses is dropped too, and
    /// the user types it again. When the rewrite fails, the next launch moves
    /// the same keys again.
    @MainActor
    static func moveKeysOutOfSettingsFile(
        settingsStore: PickySettingsStore,
        persistence: PickySettingsPersistenceCoordinator,
        store: PickySecretStoring
    ) {
        guard let data = try? Data(contentsOf: settingsStore.url) else { return }
        let found = legacyKeys(inSettingsJSON: data)
        guard !found.isEmpty else { return }
        let dropped = found.filter { !store.setSecret($0.value, for: $0.key) }.keys.map(\.rawValue).sorted()
        // `PickySettings` encodes no voice keys, so writing it back removes them.
        let moved = found.count - dropped.count
        persistence.enqueue(notification: .settingsDidSave, mutation: { _ in }) { result in
            switch result {
            case .success:
                pickySessionLog("voice keys moved out of settings.json moved=\(moved) dropped=\(dropped)")
            case .failure(let error):
                pickySessionLog("settings.json was not rewritten and still holds the voice keys, the next launch moves them again moved=\(moved) dropped=\(dropped) error=\(error)")
            }
        }
    }
}
