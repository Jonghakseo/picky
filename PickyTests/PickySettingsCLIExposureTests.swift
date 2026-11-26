//
//  PickySettingsCLIExposureTests.swift
//  PickyTests
//

import Testing
@testable import Picky

struct PickySettingsCLIExposureTests {
    /// The primary daemon answers for the core settings now, so the app's
    /// catalog must never claim one of them.
    @Test func exposesOnlyTheMacAppKeysAndNoDaemonOwnedKey() {
        let entries = PickySettingsCLIExposure.entries

        #expect(entries.map(\.key) == [
            "hud.dockVisible", "hud.dockSizePreset", "cursor.visible", "appearance", "ui.theme",
            "voice.ttsEnabled", "voice.ttsSkipWhileMuted",
            "notifications.notifyOnFailed", "notifications.notifyOnWaitingForInput",
            "language", "screenContext.scope", "screenContext.screenshotQuality", "screenContext.attachScreenshotsOnlyWhenInked",
            "text.size",
        ])
        #expect(entries.allSatisfy { $0.writable && $0.mainAgentAllowed })
        #expect(Set(entries.map(\.key)).isDisjoint(with: PickyCoreSettingKey.allCases.map(\.rawValue)))
        #expect(entries.first(where: { $0.key == "hud.dockVisible" })?.supportsToggle == true)
        #expect(entries.first(where: { $0.key == "hud.dockSizePreset" })?.choices == ["s", "m", "l"])
    }

    @Test func togglesBooleanCatalogValuesAndPreservesPerDisplayVisibilitySemantics() throws {
        var settings = PickySettings.defaults()
        settings.cursor.showPiCursor = true
        settings.hudDockVisible = true

        let cursorValue = try PickySettingsCLIExposure.apply(
            key: "cursor.visible",
            value: .string("toggle"),
            toggle: true,
            displayId: nil,
            to: &settings
        )
        let displayValue = try PickySettingsCLIExposure.apply(
            key: "hud.dockVisible",
            value: .bool(false),
            toggle: false,
            displayId: "42",
            to: &settings
        )

        #expect(cursorValue == .bool(false))
        #expect(settings.cursor.showPiCursor == false)
        #expect(displayValue == .bool(false))
        #expect(settings.hudDockVisibilityByDisplayID == ["42": false])
    }

    @Test func setsAndTogglesTheAppearanceAndRefusesAnUnknownOne() throws {
        var settings = PickySettings.defaults()
        settings.appearance = .light

        #expect(try PickySettingsCLIExposure.apply(key: "appearance", value: .string("dark"), toggle: false, displayId: nil, to: &settings) == .string("dark"))
        #expect(settings.appearance == .dark)
        #expect(try PickySettingsCLIExposure.apply(key: "appearance", value: .string("toggle"), toggle: true, displayId: nil, to: &settings) == .string("light"))
        #expect(try PickySettingsCLIExposure.currentValue(for: "appearance", in: settings) == .string("light"))
        #expect(try PickySettingsCLIExposure.entry(for: "appearance").choices == ["light", "dark"])

        do {
            _ = try PickySettingsCLIExposure.apply(key: "appearance", value: .string("sepia"), toggle: false, displayId: nil, to: &settings)
            Issue.record("Expected an unknown appearance to be rejected")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_VALUE_INVALID")
        }
        #expect(settings.appearance == .light)
    }

    /// Every key added for `picky settings-*` reads back what was set, so the CLI reports the saved value.
    @Test func theVoiceNotificationLanguageScreenAndTextKeysSetWhatTheyName() throws {
        var settings = PickySettings.defaults()
        settings.ttsEnabled = true
        settings.notifications.notifyOnFailed = false

        let sets: [(key: String, value: JSONValue, toggle: Bool, expected: JSONValue)] = [
            ("voice.ttsEnabled", .bool(false), true, .bool(false)),
            ("voice.ttsSkipWhileMuted", .bool(true), false, .bool(true)),
            ("notifications.notifyOnFailed", .bool(true), false, .bool(true)),
            ("notifications.notifyOnWaitingForInput", .bool(false), false, .bool(false)),
            ("language", .string("ko"), false, .string("ko")),
            ("screenContext.scope", .string("focusedScreen"), false, .string("focusedScreen")),
            ("screenContext.screenshotQuality", .string("double"), false, .string("double")),
            ("screenContext.attachScreenshotsOnlyWhenInked", .bool(true), false, .bool(true)),
            ("text.size", .string("120"), false, .string("120")),
        ]
        for set in sets {
            let answer = try PickySettingsCLIExposure.apply(key: set.key, value: set.value, toggle: set.toggle, displayId: nil, to: &settings)
            #expect(answer == set.expected, "\(set.key)")
            #expect(try PickySettingsCLIExposure.currentValue(for: set.key, in: settings) == set.expected, "\(set.key)")
        }
        #expect(settings.ttsEnabled == false)
        #expect(settings.appLanguage == .korean)
        #expect(settings.screenContextScope == .focusedScreen)
        #expect(settings.screenshotQuality == .double)
        #expect(settings.fontScales.app == 1.2)
        #expect(try PickySettingsCLIExposure.entry(for: "text.size").choices == ["90", "100", "110", "120", "130"])
        #expect(try PickySettingsCLIExposure.entry(for: "language").choices == ["system", "en", "ko"])
    }

    @Test func aTextSizeOrLanguageOutsideTheChoicesIsRefusedAndChangesNothing() throws {
        var settings = PickySettings.defaults()
        let before = settings
        for (key, value) in [("text.size", JSONValue.string("140")), ("text.size", .string("1.1")), ("text.size", .number(110)), ("language", .string("fr")), ("screenContext.scope", .string("everywhere"))] {
            do {
                _ = try PickySettingsCLIExposure.apply(key: key, value: value, toggle: false, displayId: nil, to: &settings)
                Issue.record("Expected \(key) = \(value) to be refused")
            } catch let error as PickySettingsCLIExposureError {
                #expect(error.code == "SETTINGS_VALUE_INVALID")
            }
        }
        #expect(settings == before)
    }

    @Test func rejectsUnknownKeysInvalidValuesAndMainAgentDeniedEntries() throws {
        do {
            _ = try PickySettingsCLIExposure.entry(for: "not.a.setting")
            Issue.record("Expected unknown catalog key to be rejected")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_KEY_UNKNOWN")
        }

        do {
            _ = try PickySettingsCLIExposure.entry(for: "mainAgent.model")
            Issue.record("Expected a daemon-owned key to be unknown to the app catalog")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_KEY_UNKNOWN")
        }

        var settings = PickySettings.defaults()
        do {
            _ = try PickySettingsCLIExposure.apply(
                key: "hud.dockSizePreset",
                value: .string("xl"),
                toggle: false,
                displayId: nil,
                to: &settings
            )
            Issue.record("Expected unsupported enum value to be rejected")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_VALUE_INVALID")
        }

        let mainAgentDenied = PickySettingsCLIEntry(
            key: "test.private",
            type: .bool,
            choices: nil,
            writable: true,
            mainAgentAllowed: false,
            supportsToggle: false,
            restartRequired: false,
            description: "Test-only denied setting."
        )
        do {
            try PickySettingsCLIExposure.validateAccess(for: mainAgentDenied, caller: "mainAgent")
            Issue.record("Expected main-agent policy denial")
        } catch let error as PickySettingsCLIExposureError {
            #expect(error.code == "SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT")
        }
    }
}
