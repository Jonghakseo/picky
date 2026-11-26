//
//  PickySettingsCLIExposure.swift
//  Picky
//

import Foundation

enum PickySettingsCLIValueType: String, Equatable {
    case bool
    case string
    case `enum`
    /// A JSON object, such as a theme.
    case json
}

struct PickySettingsCLIEntry: Equatable {
    let key: String
    let type: PickySettingsCLIValueType
    let choices: [String]?
    let writable: Bool
    let mainAgentAllowed: Bool
    let supportsToggle: Bool
    let restartRequired: Bool
    let description: String
}

struct PickySettingsCLIExposureError: LocalizedError, Equatable {
    let code: String
    let message: String

    var errorDescription: String? { message }
}

/// The app-owned catalog for settings that the local `picky` CLI may expose.
/// Only this Mac app's own settings live here; settings the primary daemon owns
/// (`PickyCoreSettingKey`) are answered by the daemon itself
/// (docs/multi-platform-plan.md section 5.3). Keep this intentionally small:
/// adding a key requires declaring its wire metadata, typed validation,
/// current-value projection, and narrow patch.
enum PickySettingsCLIExposure {
    static let entries: [PickySettingsCLIEntry] = [
        .init(key: "hud.dockVisible", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Show or hide the Pickle dock."),
        .init(key: "hud.dockSizePreset", type: .enum, choices: PickyHUDDockSizePreset.allCases.map(\.rawValue), writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Default dock size for displays without a saved size. Resize a dock directly to save its display-specific size."),
        .init(key: "cursor.visible", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Show or hide the Picky cursor."),
        .init(key: "appearance", type: .enum, choices: PickyAppearanceMode.cliChoices, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Light or dark appearance of Picky's windows. A theme's light colors show in light and its dark colors in dark."),
        .init(key: PickyThemeSettings.key, type: .json, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Colors Picky draws with: a theme object, or \"default\" for Picky's own look. picky ui-theme-tokens lists the color names and picky ui-theme-apply takes a theme file."),
        .init(key: "voice.ttsEnabled", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Read Picky's replies aloud."),
        .init(key: "voice.ttsSkipWhileMuted", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Skip reading replies aloud while the Mac's sound is muted."),
        .init(key: "notifications.notifyOnFailed", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Show a macOS notification when a Pickle fails."),
        .init(key: "notifications.notifyOnWaitingForInput", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Show a macOS notification when a Pickle is waiting for an answer."),
        .init(key: "language", type: .enum, choices: PickyLanguage.allCases.map(\.rawValue), writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Language of Picky's windows: system follows the Mac's language."),
        .init(key: "screenContext.scope", type: .enum, choices: PickyScreenContextScope.allCases.map(\.rawValue), writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Which screens Picky captures with a voice or Quick Input request: every screen or only the focused one."),
        .init(key: "screenContext.screenshotQuality", type: .enum, choices: PickyScreenshotQuality.allCases.map(\.rawValue), writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Resolution of the screenshots Picky attaches to a request."),
        .init(key: "screenContext.attachScreenshotsOnlyWhenInked", type: .bool, choices: nil, writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Attach screenshots only when something was drawn on the screen for the request."),
        .init(key: textSizeKey, type: .enum, choices: textSizeChoices, writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Text size of Picky's windows in percent, the same as App text size in Settings.")
    ]

    static let textSizeKey = "text.size"
    /// Percent values of the Hub's App text size menu (`PickyFontScales.app` from 0.9 to 1.3).
    static let textSizeChoices = ["90", "100", "110", "120", "130"]

    static func entry(for key: String) throws -> PickySettingsCLIEntry {
        guard let entry = entries.first(where: { $0.key == key }) else {
            throw error("SETTINGS_KEY_UNKNOWN", "Unknown Picky setting key: \(key)")
        }
        return entry
    }

    static func validateAccess(for entry: PickySettingsCLIEntry, caller: String?) throws {
        guard entry.writable else {
            throw error("SETTINGS_KEY_NOT_WRITABLE", "Picky setting is read-only: \(entry.key)")
        }
        // `caller` originates from a best-effort CLI environment marker. It is
        // policy context, not an authorization boundary.
        if caller == "mainAgent", !entry.mainAgentAllowed {
            throw error("SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT", "Picky setting is not available to the main agent: \(entry.key)")
        }
    }

    static func currentValue(for key: String, in settings: PickySettings, displayId: String? = nil) throws -> JSONValue {
        _ = try entry(for: key)
        switch key {
        case "hud.dockVisible":
            if let displayId {
                return .bool(settings.hudDockVisibilityByDisplayID[displayId] ?? settings.hudDockVisible)
            }
            return .bool(settings.hudDockVisible)
        case "hud.dockSizePreset": return .string(settings.hudDockSizePreset.rawValue)
        case "cursor.visible": return .bool(settings.cursor.showPiCursor)
        case "appearance": return .string(settings.appearance.rawValue)
        case PickyThemeSettings.key: return PickyThemeSettings.json(settings.uiTheme)
        case "voice.ttsEnabled": return .bool(settings.ttsEnabled)
        case "voice.ttsSkipWhileMuted": return .bool(settings.ttsSkipWhileMuted)
        case "notifications.notifyOnFailed": return .bool(settings.notifications.notifyOnFailed)
        case "notifications.notifyOnWaitingForInput": return .bool(settings.notifications.notifyOnWaitingForInput)
        case "language": return .string(settings.appLanguage.rawValue)
        case "screenContext.scope": return .string(settings.screenContextScope.rawValue)
        case "screenContext.screenshotQuality": return .string(settings.screenshotQuality.rawValue)
        case "screenContext.attachScreenshotsOnlyWhenInked": return .bool(settings.attachScreenshotsOnlyWhenInked)
        case textSizeKey: return .string(String(Int((settings.fontScales.app * 100).rounded())))
        default:
            throw error("SETTINGS_KEY_UNKNOWN", "Unknown Picky setting key: \(key)")
        }
    }

    /// Applies one validated catalog value to an in-memory settings snapshot.
    /// The caller persists this mutation through `PickySettingsMutationCoordinator`.
    @discardableResult
    static func apply(
        key: String,
        value: JSONValue,
        toggle: Bool,
        displayId: String?,
        to settings: inout PickySettings
    ) throws -> JSONValue {
        let entry = try entry(for: key)
        guard entry.writable else {
            throw error("SETTINGS_KEY_NOT_WRITABLE", "Picky setting is read-only: \(key)")
        }
        if toggle, !entry.supportsToggle {
            throw error("SETTINGS_TOGGLE_NOT_SUPPORTED", "Picky setting does not support toggle: \(key)")
        }
        if displayId != nil, key != "hud.dockVisible" {
            throw error("SETTINGS_DISPLAY_NOT_SUPPORTED", "Display overrides are only supported for hud.dockVisible")
        }

        switch key {
        case "hud.dockVisible":
            let next = toggle
                ? !(try boolValue(for: key, in: settings, displayId: displayId))
                : try bool(value, for: key)
            if let displayId {
                if next == settings.hudDockVisible {
                    settings.hudDockVisibilityByDisplayID.removeValue(forKey: displayId)
                } else {
                    settings.hudDockVisibilityByDisplayID[displayId] = next
                }
            } else {
                settings.hudDockVisible = next
                settings.hudDockVisibilityByDisplayID = [:]
            }
            return .bool(next)
        case "hud.dockSizePreset":
            let rawValue = try string(value, for: key)
            guard let preset = PickyHUDDockSizePreset(rawValue: rawValue) else {
                throw invalidChoice(rawValue, for: entry)
            }
            settings.hudDockSizePreset = preset
            return .string(preset.rawValue)
        case "cursor.visible":
            let next = toggle ? !settings.cursor.showPiCursor : try bool(value, for: key)
            settings.cursor.showPiCursor = next
            return .bool(next)
        case "appearance":
            let next: PickyAppearanceMode
            if toggle {
                next = settings.appearance.toggled()
            } else {
                let rawValue = try string(value, for: key)
                guard let mode = PickyAppearanceMode(rawValue: rawValue) else { throw invalidChoice(rawValue, for: entry) }
                next = mode
            }
            settings.appearance = next
            return .string(next.rawValue)
        case PickyThemeSettings.key:
            settings.uiTheme = try PickyThemeSettings.document(from: value)
            return PickyThemeSettings.json(settings.uiTheme)
        case "voice.ttsEnabled":
            settings.ttsEnabled = toggle ? !settings.ttsEnabled : try bool(value, for: key)
            return .bool(settings.ttsEnabled)
        case "voice.ttsSkipWhileMuted":
            settings.ttsSkipWhileMuted = toggle ? !settings.ttsSkipWhileMuted : try bool(value, for: key)
            return .bool(settings.ttsSkipWhileMuted)
        case "notifications.notifyOnFailed":
            settings.notifications.notifyOnFailed = toggle ? !settings.notifications.notifyOnFailed : try bool(value, for: key)
            return .bool(settings.notifications.notifyOnFailed)
        case "notifications.notifyOnWaitingForInput":
            settings.notifications.notifyOnWaitingForInput = toggle ? !settings.notifications.notifyOnWaitingForInput : try bool(value, for: key)
            return .bool(settings.notifications.notifyOnWaitingForInput)
        case "language":
            settings.appLanguage = try choice(PickyLanguage.self, value, for: entry)
            return .string(settings.appLanguage.rawValue)
        case "screenContext.scope":
            settings.screenContextScope = try choice(PickyScreenContextScope.self, value, for: entry)
            return .string(settings.screenContextScope.rawValue)
        case "screenContext.screenshotQuality":
            settings.screenshotQuality = try choice(PickyScreenshotQuality.self, value, for: entry)
            return .string(settings.screenshotQuality.rawValue)
        case "screenContext.attachScreenshotsOnlyWhenInked":
            settings.attachScreenshotsOnlyWhenInked = toggle ? !settings.attachScreenshotsOnlyWhenInked : try bool(value, for: key)
            return .bool(settings.attachScreenshotsOnlyWhenInked)
        case textSizeKey:
            let rawValue = try string(value, for: key)
            guard let scale = fontScale(fromTextSize: value) else { throw invalidChoice(rawValue, for: entry) }
            settings.fontScales.app = scale
            return .string(rawValue)
        default:
            throw error("SETTINGS_KEY_UNKNOWN", "Unknown Picky setting key: \(key)")
        }
    }

    /// The saved app text scale for a `text.size` value, or nil for a value the catalog does not offer.
    static func fontScale(fromTextSize value: JSONValue) -> Double? {
        guard case .string(let rawValue) = value, textSizeChoices.contains(rawValue), let percent = Int(rawValue) else { return nil }
        return PickyFontScales.clampedApp(Double(percent) / 100)
    }

    static func metadataPayload(for entry: PickySettingsCLIEntry, currentValue: JSONValue) -> JSONValue {
        var object: [String: JSONValue] = [
            "key": .string(entry.key),
            "type": .string(entry.type.rawValue),
            "writable": .bool(entry.writable),
            "mainAgentAllowed": .bool(entry.mainAgentAllowed),
            "supportsToggle": .bool(entry.supportsToggle),
            "restartRequired": .bool(entry.restartRequired),
            "currentValue": currentValue,
            "description": .string(entry.description)
        ]
        if let choices = entry.choices {
            object["choices"] = .array(choices.map(JSONValue.string))
        }
        return .object(object)
    }

    private static func boolValue(for key: String, in settings: PickySettings, displayId: String?) throws -> Bool {
        guard case .bool(let value) = try currentValue(for: key, in: settings, displayId: displayId) else {
            throw error("SETTINGS_VALUE_INVALID", "Picky setting requires a boolean: \(key)")
        }
        return value
    }

    private static func bool(_ value: JSONValue, for key: String) throws -> Bool {
        guard case .bool(let bool) = value else {
            throw error("SETTINGS_VALUE_INVALID", "Picky setting requires a boolean: \(key)")
        }
        return bool
    }

    private static func string(_ value: JSONValue, for key: String) throws -> String {
        guard case .string(let string) = value else {
            throw error("SETTINGS_VALUE_INVALID", "Picky setting requires a string: \(key)")
        }
        return string
    }

    private static func choice<Value: RawRepresentable>(_ type: Value.Type, _ value: JSONValue, for entry: PickySettingsCLIEntry) throws -> Value where Value.RawValue == String {
        let rawValue = try string(value, for: entry.key)
        guard let choice = Value(rawValue: rawValue) else { throw invalidChoice(rawValue, for: entry) }
        return choice
    }

    private static func invalidChoice(_ value: String, for entry: PickySettingsCLIEntry) -> PickySettingsCLIExposureError {
        error("SETTINGS_VALUE_INVALID", "Unsupported value for \(entry.key): \(value)")
    }

    private static func error(_ code: String, _ message: String) -> PickySettingsCLIExposureError {
        PickySettingsCLIExposureError(code: code, message: message)
    }
}
