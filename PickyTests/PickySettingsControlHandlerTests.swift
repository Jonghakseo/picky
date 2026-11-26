//
//  PickySettingsControlHandlerTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickySettingsControlHandlerTests {
    @MainActor
    @Test func returnsCommittedDisplaySpecificDockVisibility() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-control-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)

        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var initialSettings = PickySettings.defaults(appSupportRoot: root, seedDefaultWorkspace: false)
        initialSettings.defaultCwd = project.path
        initialSettings.mainAgentCwd = project.path
        initialSettings.worktreeParent = project.path
        initialSettings.hudDockVisible = true
        try settingsStore.save(initialSettings)

        let handler = PickySettingsControlHandler(
            settingsStore: settingsStore,
            mutationCoordinator: PickySettingsMutationCoordinator(store: settingsStore),
            applyDockVisibility: { _, _ in }
        )
        let result = try await handler.handle(PickySettingsRequest(
            requestId: "display-visibility",
            action: .set,
            key: "hud.dockVisible",
            value: .bool(false),
            toggle: false,
            displayId: "42",
            caller: nil
        ))

        let payload = try #require(result.objectValue)
        #expect(payload["value"] == .bool(false))
        #expect(settingsStore.load().hudDockVisible)
        #expect(settingsStore.load().hudDockVisibilityByDisplayID["42"] == false)
    }

    /// `picky settings-set appearance dark`: saved, then handed to the store every Picky window follows,
    /// so a dark theme can be shown without the user opening Settings.
    @MainActor
    @Test func settingTheAppearanceSavesItAndFlipsTheLiveStore() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-appearance-control-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var initialSettings = PickySettings.defaults(appSupportRoot: root, seedDefaultWorkspace: false)
        initialSettings.defaultCwd = project.path
        initialSettings.mainAgentCwd = project.path
        initialSettings.worktreeParent = project.path
        initialSettings.appearance = .light
        try settingsStore.save(initialSettings)
        let appearanceStore = PickyAppearanceStore(settingsStore: settingsStore)
        #expect(appearanceStore.mode == .light)

        let handler = PickySettingsControlHandler(
            settingsStore: settingsStore,
            mutationCoordinator: PickySettingsMutationCoordinator(store: settingsStore),
            applyDockVisibility: { _, _ in },
            applyAppearance: { appearanceStore.adopt($0) }
        )
        let result = try await handler.handle(PickySettingsRequest(
            requestId: "appearance", action: .set, key: "appearance", value: .string("dark"), toggle: false, displayId: nil, caller: "mainAgent"))

        #expect(try #require(result.objectValue)["value"] == .string("dark"))
        #expect(settingsStore.load().appearance == .dark)
        #expect(appearanceStore.mode == .dark)

        // A value Picky does not have is refused and nothing moves.
        do {
            _ = try await handler.handle(PickySettingsRequest(
                requestId: "appearance", action: .set, key: "appearance", value: .string("sepia"), toggle: false, displayId: nil, caller: nil))
            Issue.record("Expected an unknown appearance to be refused")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_VALUE_INVALID")
        }
        #expect(settingsStore.load().appearance == .dark)
        #expect(appearanceStore.mode == .dark)
    }

    /// `picky settings-set text.size 120`: saved, then handed to the scale every window follows,
    /// whose store does not listen for the save notification. A size the Hub's menu lacks changes nothing.
    @MainActor
    @Test func settingTheTextSizeSavesItAndScalesTheLiveStore() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-text-size-control-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var initialSettings = PickySettings.defaults(appSupportRoot: root, seedDefaultWorkspace: false)
        initialSettings.defaultCwd = project.path
        initialSettings.mainAgentCwd = project.path
        initialSettings.worktreeParent = project.path
        initialSettings.fontScales.app = 1.0
        try settingsStore.save(initialSettings)
        // A recorder, not the app's store: its scale is shared by every view, including other tests' renders.
        var shownScales: [Double] = []

        let handler = PickySettingsControlHandler(
            settingsStore: settingsStore,
            mutationCoordinator: PickySettingsMutationCoordinator(store: settingsStore),
            applyDockVisibility: { _, _ in },
            applyFontScale: { shownScales.append($0) }
        )
        let result = try await handler.handle(PickySettingsRequest(
            requestId: "text-size", action: .set, key: "text.size", value: .string("120"), toggle: false, displayId: nil, caller: "mainAgent"))

        #expect(try #require(result.objectValue)["value"] == .string("120"))
        #expect(settingsStore.load().fontScales.app == 1.2)
        #expect(shownScales == [1.2])

        do {
            _ = try await handler.handle(PickySettingsRequest(
                requestId: "text-size", action: .set, key: "text.size", value: .string("150"), toggle: false, displayId: nil, caller: nil))
            Issue.record("Expected a text size outside the menu to be refused")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_VALUE_INVALID")
        }
        #expect(settingsStore.load().fontScales.app == 1.2)
        #expect(shownScales == [1.2])

        // A key that is not the text size leaves the scale alone, and is saved like the rest.
        _ = try await handler.handle(PickySettingsRequest(
            requestId: "notify", action: .set, key: "notifications.notifyOnFailed", value: .string("toggle"), toggle: true, displayId: nil, caller: "mainAgent"))
        #expect(settingsStore.load().notifications.notifyOnFailed == !initialSettings.notifications.notifyOnFailed)
        #expect(shownScales == [1.2])
    }

    // MARK: - ui.theme

    @MainActor
    private static func themeHandler() throws -> (handler: PickySettingsControlHandler, settings: PickySettingsStore, theme: PickyThemeStore, root: URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-theme-control-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var initialSettings = PickySettings.defaults(appSupportRoot: root, seedDefaultWorkspace: false)
        initialSettings.defaultCwd = project.path
        initialSettings.mainAgentCwd = project.path
        initialSettings.worktreeParent = project.path
        try settingsStore.save(initialSettings)
        // A store of its own: the app's windows keep the colors they have.
        let themeStore = PickyThemeStore()
        let handler = PickySettingsControlHandler(
            settingsStore: settingsStore,
            mutationCoordinator: PickySettingsMutationCoordinator(store: settingsStore),
            themeStore: themeStore,
            applyDockVisibility: { _, _ in }
        )
        return (handler, settingsStore, themeStore, root)
    }

    private static func themeRequest(_ action: PickySettingsRequestAction, value: JSONValue? = nil) -> PickySettingsRequest {
        PickySettingsRequest(requestId: "theme", action: action, key: "ui.theme", value: value, toggle: false, displayId: nil, caller: "mainAgent")
    }

    @MainActor
    @Test func imageApplyCopiesPersistsReportsAndResetRemovesCopies() async throws {
        let (handler, settings, theme, root) = try Self.themeHandler()
        defer { try? FileManager.default.removeItem(at: root) }
        let source = root.appendingPathComponent("source.png")
        try PickyThemeImageLibraryTests.writeImage(to: source)
        let value: JSONValue = .object(["images": .object(["pickle": .string(source.path)])])
        let answer = try #require(try await handler.handle(Self.themeRequest(.set, value: value)).objectValue)
        let path = try #require(settings.load().uiTheme?.images["pickle"]?.file)
        #expect(path != source.path)
        #expect(FileManager.default.fileExists(atPath: path))
        #expect(theme.image(.pickle) != nil)
        let report = try #require(answer["theme"]?.objectValue)
        #expect(report["images"] == .array([.object(["slot": .string("pickle"), "kind": .string("file"), "rendering": .string("template")])]))
        let read = try #require(try await handler.handle(Self.themeRequest(.get)).objectValue)
        #expect(read["imageSlots"] != nil)
        // The theme as it is read back can be applied again: it keeps pointing at the same stored copy.
        _ = try await handler.handle(Self.themeRequest(.set, value: try #require(read["value"])))
        #expect(settings.load().uiTheme?.images["pickle"]?.file == path)
        #expect(FileManager.default.fileExists(atPath: path))
        do {
            _ = try await handler.handle(Self.themeRequest(.set, value: .object(["images": .object(["pickle": .string("/missing.png")])])))
            Issue.record("Missing image accepted")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "UI_THEME_INVALID")
        }
        #expect(settings.load().uiTheme?.images["pickle"]?.file == path)
        #expect(theme.image(.pickle) != nil)
        _ = try await handler.handle(Self.themeRequest(.set, value: .string("default")))
        #expect(settings.load().uiTheme == nil)
        #expect(theme.image(.pickle) == nil)
        #expect(!FileManager.default.fileExists(atPath: path))
        #expect(FileManager.default.fileExists(atPath: source.path))
    }

    @MainActor
    @Test func settingAThemeSavesItDrawsItAndAnswersWithWhatChanged() async throws {
        let (handler, settings, theme, root) = try Self.themeHandler()
        defer { try? FileManager.default.removeItem(at: root) }
        let paper: JSONValue = .object([
            "name": .string("Paper"),
            "colors": .object([
                "accent": .string("#B45309"),
                "borderSubtle": .object(["dark": .string("#3A3F3D")]),
            ]),
        ])

        let applied = try #require(try await handler.handle(Self.themeRequest(.set, value: paper)).objectValue)

        // Saved, so the next launch draws it; drawn, so this launch does not need one.
        #expect(settings.load().uiTheme?.name == "Paper")
        #expect(theme.document?.name == "Paper")
        #expect(theme.palette.color(.accent, dark: true).hex == "#B45309")
        #expect(applied["applied"] == .bool(true))
        #expect(applied["restartRequired"] == .bool(false))
        let report = try #require(applied["theme"]?.objectValue)
        #expect(report["customized"] == .array([.string("borderSubtle"), .string("accent")]))
        // The button fill changed and its hover, text, and tint did not: the answer says so.
        #expect(report["partlyChanged"] == .array([.object([
            "changed": .array([.string("accent")]),
            "unchanged": .array([.string("accentHover"), .string("accentText"), .string("accentSubtle")]),
        ])]))

        let read = try #require(try await handler.handle(Self.themeRequest(.get)).objectValue)
        #expect(read["value"]?.objectValue?["name"] == .string("Paper"))
        let tokenList = try #require(read["tokens"]?.arrayValue)
        let tokens = tokenList.compactMap { $0.objectValue }
        #expect(tokens.count == PickyColorToken.allCases.count)
        let accent = try #require(tokens.first { $0["token"] == .string("accent") })
        #expect(accent["dark"] == .string("#B45309"))
        #expect(accent["defaultDark"] == .string("#2563EB"))
        #expect(accent["customized"] == .bool(true))

        _ = try await handler.handle(Self.themeRequest(.set, value: .string("default")))
        #expect(settings.load().uiTheme == nil)
        #expect(theme.document == nil)
        #expect(theme.palette == .standard)
    }

    /// The Theme row of Settings > General: its reset is the same change as `picky ui-theme-reset`.
    @MainActor
    @Test func resettingInSettingsRemovesTheSavedThemeItsImageCopiesAndTheLook() async throws {
        let (handler, settings, theme, root) = try Self.themeHandler()
        defer { try? FileManager.default.removeItem(at: root) }
        let source = root.appendingPathComponent("pickle.png")
        try PickyThemeImageLibraryTests.writeImage(to: source)
        _ = try await handler.handle(Self.themeRequest(.set, value: .object([
            "name": .string("Paper"),
            "colors": .object(["accent": .string("#B45309")]),
            "images": .object(["pickle": .string(source.path)]),
        ])))
        let copy = try #require(settings.load().uiTheme?.images["pickle"]?.file)
        #expect(FileManager.default.fileExists(atPath: copy))
        #expect(theme.image(.pickle) != nil)

        try await PickyThemeController(settingsStore: settings, themeStore: theme).reset()

        // The next launch draws Picky's own look, and so does this one.
        #expect(settings.load().uiTheme == nil)
        #expect(theme.document == nil)
        #expect(theme.palette == .standard)
        #expect(theme.image(.pickle) == nil)
        // Picky's copy is gone; the file the theme was made from is not Picky's to delete.
        #expect(!FileManager.default.fileExists(atPath: copy))
        #expect(FileManager.default.fileExists(atPath: source.path))
    }

    @MainActor
    @Test func aThemeThatCannotBeReadIsRefusedAndTheCurrentOneStays() async throws {
        let (handler, settings, theme, root) = try Self.themeHandler()
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try await handler.handle(Self.themeRequest(.set, value: .object(["name": .string("Kept"), "colors": .object(["accent": .string("#B45309")])])))

        // A color name that does not exist: nothing of this theme may be drawn.
        let misspelled: JSONValue = .object(["colors": .object(["sufrace1": .string("#000000")])])
        let error = await #expect(throws: PickySettingsCLIExposureError.self) {
            _ = try await handler.handle(Self.themeRequest(.set, value: misspelled))
        }

        #expect(error?.code == "UI_THEME_INVALID")
        #expect(error?.message.contains("colors.sufrace1: Unknown color. Did you mean surface1?") == true)
        #expect(settings.load().uiTheme?.name == "Kept")
        #expect(theme.document?.name == "Kept")
    }
}

private extension JSONValue {
    var objectValue: [String: JSONValue]? {
        guard case .object(let value) = self else { return nil }
        return value
    }

    var arrayValue: [JSONValue]? {
        guard case .array(let value) = self else { return nil }
        return value
    }
}
