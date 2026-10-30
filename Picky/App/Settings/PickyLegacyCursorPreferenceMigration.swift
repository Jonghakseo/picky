//
//  PickyLegacyCursorPreferenceMigration.swift
//  Picky
//

import Foundation

/// One-shot migration: older builds gated the overlay *windows* behind a
/// separate `isPickyCursorEnabled` UserDefaults key while Settings'
/// `cursor.showPiCursor` only gated the *rendering*. Fold a legacy
/// "disabled" value into the settings file (preserving what the user
/// actually saw) and delete the key so `cursor.showPiCursor` becomes the
/// single source of truth.
@MainActor
enum PickyLegacyCursorPreferenceMigration {
    static func applyIfNeeded(
        store: PickySettingsStore,
        defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults
    ) -> PickySettings {
        var settings = store.load()
        guard defaults.object(forKey: "isPickyCursorEnabled") != nil else {
            return settings
        }
        if !defaults.bool(forKey: "isPickyCursorEnabled") && settings.cursor.showPiCursor {
            settings.cursor.showPiCursor = false
            PickySettingsPersistenceCoordinator.shared(for: store).enqueue(
                mutation: { $0.cursor.showPiCursor = false },
                completion: { result in
                    if case .success = result {
                        defaults.removeObject(forKey: "isPickyCursorEnabled")
                    }
                }
            )
        } else {
            defaults.removeObject(forKey: "isPickyCursorEnabled")
        }
        return settings
    }
}
