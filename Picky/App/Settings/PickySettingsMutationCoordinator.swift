//
//  PickySettingsMutationCoordinator.swift
//  Picky
//

import Foundation

/// Serializes external settings mutations so callers never write a stale full
/// settings snapshot over unrelated runtime changes.
@MainActor
final class PickySettingsMutationCoordinator {
    private let persistence: PickySettingsPersistenceCoordinator

    private(set) var revision = 0

    init(
        store: PickySettingsStore = PickySettingsStore(),
        persistence: PickySettingsPersistenceCoordinator? = nil
    ) {
        self.persistence = persistence ?? .shared(for: store)
    }

    /// Applies a narrow mutation to the worker's latest persisted settings,
    /// then notifies runtime owners only after the atomic write succeeds.
    @discardableResult
    func applyPatch(_ mutate: @escaping PickySettingsPersistenceCoordinator.Mutation) async throws -> Int {
        try await applyPatchReturningSettings(mutate).revision
    }

    /// Returns the normalized snapshot actually written by the worker. Callers
    /// must derive response values from this result rather than capture mutable
    /// MainActor state inside the background mutation closure.
    func applyPatchReturningSettings(
        _ mutate: @escaping PickySettingsPersistenceCoordinator.Mutation
    ) async throws -> (settings: PickySettings, revision: Int) {
        let settings = try await persistence.persist(notification: .settingsDidSave, mutation: mutate)
        revision += 1
        return (settings, revision)
    }
}

/// Applies app-owned settings requests one at a time, so each request's
/// persisted value and revision stay stable. Settings the primary daemon owns
/// never reach this handler; the daemon answers them itself.
@MainActor
final class PickySettingsControlHandler {
    typealias DockVisibilityApplier = (Bool, UInt32?) -> Void
    typealias AppearanceApplier = (PickyAppearanceMode) -> Void
    typealias FontScaleApplier = (Double) -> Void

    private let settingsStore: PickySettingsStore
    private let mutationCoordinator: PickySettingsMutationCoordinator
    private let applyDockVisibility: DockVisibilityApplier
    private let applyAppearance: AppearanceApplier
    private let applyFontScale: FontScaleApplier
    private let themeStore: PickyThemeStore
    private var pendingSetOperation: Task<Void, Never>?

    init(
        settingsStore: PickySettingsStore,
        mutationCoordinator: PickySettingsMutationCoordinator,
        themeStore: PickyThemeStore = .shared,
        applyDockVisibility: @escaping DockVisibilityApplier,
        applyAppearance: @escaping AppearanceApplier = { _ in },
        applyFontScale: @escaping FontScaleApplier = { _ in }
    ) {
        self.settingsStore = settingsStore
        self.mutationCoordinator = mutationCoordinator
        self.themeStore = themeStore
        self.applyDockVisibility = applyDockVisibility
        self.applyAppearance = applyAppearance
        self.applyFontScale = applyFontScale
    }

    func handle(_ request: PickySettingsRequest) async throws -> JSONValue {
        switch request.action {
        case .list:
            let settings = settingsStore.load()
            let entries = try PickySettingsCLIExposure.entries.map { entry in
                try PickySettingsCLIExposure.metadataPayload(
                    for: entry,
                    currentValue: PickySettingsCLIExposure.currentValue(for: entry.key, in: settings)
                )
            }
            return .object(["entries": .array(entries)])
        case .get:
            guard let key = request.key else {
                throw PickySettingsCLIExposureError(code: "SETTINGS_KEY_REQUIRED", message: "A Picky setting key is required.")
            }
            var result: [String: JSONValue] = [
                "key": .string(key),
                "value": try PickySettingsCLIExposure.currentValue(for: key, in: settingsStore.load())
            ]
            if key == PickyThemeSettings.key {
                // The theme in use, with the names a theme may set: all `picky ui-theme` needs in one answer.
                let palette = themeStore.palette
                result["theme"] = PickyThemeSettings.json(PickyThemeReport(document: themeStore.document, palette: palette))
                result["tokens"] = PickyThemeSettings.tokensJSON(palette: palette)
                result["imageSlots"] = PickyThemeSettings.imageSlotsJSON(document: themeStore.document)
            }
            return .object(result)
        case .set:
            return try await enqueueSet(request)
        }
    }

    private func enqueueSet(_ request: PickySettingsRequest) async throws -> JSONValue {
        let precedingOperation = pendingSetOperation
        return try await withCheckedThrowingContinuation { continuation in
            let operation = Task { @MainActor [weak self] in
                _ = await precedingOperation?.result
                guard let self else {
                    continuation.resume(throwing: PickyAgentClientRouterError.routerUnavailable)
                    return
                }
                do {
                    continuation.resume(returning: try await self.applySet(request))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
            pendingSetOperation = operation
        }
    }

    private func applySet(_ request: PickySettingsRequest) async throws -> JSONValue {
        guard let key = request.key, let value = request.value else {
            throw PickySettingsCLIExposureError(code: "SETTINGS_KEY_AND_VALUE_REQUIRED", message: "A Picky setting key and value are required.")
        }
        let entry = try PickySettingsCLIExposure.entry(for: key)
        try PickySettingsCLIExposure.validateAccess(for: entry, caller: request.caller)
        if let displayId = request.displayId {
            guard key == "hud.dockVisible", UInt32(displayId) != nil else {
                throw PickySettingsCLIExposureError(code: "SETTINGS_INVALID_DISPLAY_ID", message: "hud.dockVisible display IDs must be unsigned integers.")
            }
        }

        let imageLibrary = PickyThemeImageLibrary(
            appSupportRoot: settingsStore.appSupportRoot)
        let importedValue: JSONValue
        if key == PickyThemeSettings.key {
            do {
                importedValue = PickyThemeSettings.json(try imageLibrary.importing(PickyThemeSettings.document(from: value)))
            } catch let error as PickyThemeValidationError {
                throw PickySettingsCLIExposureError(code: "UI_THEME_INVALID", message: "The theme was not applied.\n" + (error.errorDescription ?? ""))
            }
        } else {
            importedValue = value
        }
        let committed = try await mutationCoordinator.applyPatchReturningSettings { settings in
            _ = try PickySettingsCLIExposure.apply(
                key: key,
                value: importedValue,
                toggle: request.toggle ?? false,
                displayId: request.displayId,
                to: &settings
            )
        }
        let persistedValue = try PickySettingsCLIExposure.currentValue(
            for: key,
            in: committed.settings,
            displayId: request.displayId
        )
        let revision = committed.revision

        if key == "hud.dockVisible", case .bool(let visible) = persistedValue {
            applyDockVisibility(visible, request.displayId.flatMap(UInt32.init))
        }
        // Saved first, then shown: the store that owns the mode adopts it, and every window follows.
        if key == "appearance", case .string(let rawValue) = persistedValue, let mode = PickyAppearanceMode(rawValue: rawValue) {
            applyAppearance(mode)
        }
        // The text scale store does not follow the save notification, so it is told like the appearance.
        if key == PickySettingsCLIExposure.textSizeKey {
            applyFontScale(committed.settings.fontScales.app)
        }

        var result: [String: JSONValue] = [
            "key": .string(key),
            "value": persistedValue,
            "persisted": .bool(true),
            "applied": .bool(true),
            "restartRequired": .bool(entry.restartRequired),
            "revision": .number(Double(revision))
        ]
        if key == PickyThemeSettings.key {
            // Saved first, then drawn: every open window repaints here, without a restart.
            let theme = committed.settings.uiTheme
            PickyThemeController(settingsStore: settingsStore, themeStore: themeStore).show(theme)
            result["theme"] = PickyThemeSettings.json(PickyThemeReport(document: theme, palette: themeStore.palette))
        }
        return .object(result)
    }

}
