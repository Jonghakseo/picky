//
//  PickyThemeController.swift
//  Picky
//
//  The steps that follow a theme change, in the one order that is safe.
//

import Foundation

/// Changes the theme Picky draws with from inside the app (the Hub's Theme row), and holds the step every
/// change ends with, whoever asked for it.
@MainActor
final class PickyThemeController {
    private let settingsStore: PickySettingsStore
    private let themeStore: PickyThemeStore
    private let persistence: PickySettingsPersistenceCoordinator

    init(
        settingsStore: PickySettingsStore,
        themeStore: PickyThemeStore = .shared,
        persistence: PickySettingsPersistenceCoordinator? = nil
    ) {
        self.settingsStore = settingsStore
        self.themeStore = themeStore
        self.persistence = persistence ?? .shared(for: settingsStore)
    }

    /// Picky's own look again. The saved theme and Picky's copies of its images are deleted; there is no
    /// undo. Throws when the settings could not be saved, and the theme then stays as it was.
    func reset() async throws {
        _ = try await persistence.persist(notification: .settingsDidSave) { $0.uiTheme = nil }
        show(nil)
    }

    /// Draws a theme that has just been saved, then deletes the image copies no saved theme uses.
    /// Saved first, drawn second: a theme on screen that the next launch does not have would mislead.
    func show(_ theme: PickyThemeDocument?) {
        themeStore.apply(theme)
        // A copy that could not be deleted costs disk space, not correctness.
        try? PickyThemeImageLibrary(appSupportRoot: settingsStore.appSupportRoot).removeUnreferenced(by: theme)
    }
}
