//
//  PickyCoreSettingsMirror.swift
//  Picky
//
//  The primary daemon owns the core settings (docs/multi-platform-plan.md
//  section 5.3). The app keeps them in `PickySettings` as a copy its screens
//  bind to: daemon snapshots update the copy, and edits saved in the app go to
//  the daemon. Keys no client has set yet hold the daemon's defaults, while the
//  app's copy still has the user's values for them, so the app hands its copy
//  over once instead of mirroring those defaults.
//

import Foundation

/// Converts between `PickySettings` and the daemon's core settings, keyed by
/// the generated `PickyCoreSettingKey`. A key the daemon adds fails to compile
/// here until it is mapped.
enum PickyCoreSettingsMapping {
    static func values(from settings: PickySettings) -> [String: JSONValue] {
        var values: [String: JSONValue] = [:]
        for key in PickyCoreSettingKey.allCases { values[key.rawValue] = value(for: key, in: settings) }
        return values
    }

    static func value(for key: PickyCoreSettingKey, in settings: PickySettings) -> JSONValue {
        switch key {
        case .mainAgentModel: .string(settings.mainAgentModelPattern)
        case .mainAgentThinkingLevel: .string(settings.mainAgentThinkingLevel.rawValue)
        case .mainAgentFastMode: .bool(settings.mainAgentFastMode)
        case .pickleAgentModel: .string(settings.pickleAgentModelPattern)
        case .pickleAgentThinkingLevel: .string(settings.pickleAgentThinkingLevel.rawValue)
        case .notificationsNewPicklesNotifyMainOnCompletion: .bool(settings.notifications.notifyMainOnCompletionForNewPickles)
        case .notificationsNewPicklesNotifyMacOSOnCompletion: .bool(settings.notifications.notifyMacOSOnCompletionForNewPickles)
        case .mainAgentDisplayName: .string(PickyMainAgentNamePolicy.displayName(settings.mainAgentDisplayName))
        case .mainAgentDisabledBuiltinTools: .array(settings.disabledBuiltinTools.map(\.rawValue).sorted().map(JSONValue.string))
        case .mainAgentTaskModelPresets: taskModelPresetsValue(settings.taskModelPresets.normalized.wirePresets)
        case .pickleAgentDefaultCwd: .string(defaultCwd(settings))
        }
    }

    /// The daemon rejects an empty folder, and one rejected value would fail
    /// the whole hand-over, so an empty one (only a hand-edited file has it)
    /// goes over as the default workspace.
    private static func defaultCwd(_ settings: PickySettings) -> String {
        let path = settings.defaultCwd.trimmingCharacters(in: .whitespacesAndNewlines)
        return path.isEmpty ? PickySettings.defaults(seedDefaultWorkspace: false).defaultCwd : path
    }

    /// The `setMainTaskModelPresets` encoding: a level on automatic is left out.
    private static func taskModelPresetsValue(_ presets: PickyMainTaskModelPresets) -> JSONValue {
        var levels: [String: JSONValue] = [:]
        for (tier, preset) in [(PickyMainTaskTier.fast, presets.fast), (.balanced, presets.balanced), (.powerful, presets.powerful)] {
            guard let preset else { continue }
            var fields: [String: JSONValue] = [:]
            if let model = preset.model { fields["model"] = .object(["provider": .string(model.provider), "id": .string(model.id)]) }
            if let thinking = preset.thinking { fields["thinking"] = .string(thinking.rawValue) }
            levels[tier.rawValue] = .object(fields)
        }
        return .object(levels)
    }

    /// A level the daemon leaves out is automatic. A thinking level this app
    /// cannot read also reads as automatic.
    private static func taskModelPresetSettings(from levels: [String: JSONValue]) -> PickyTaskModelPresetSettings {
        var settings = PickyTaskModelPresetSettings.automatic
        for tier in PickyTaskModelPresetSettings.tiers {
            guard case .object(let fields)? = levels[tier.rawValue] else { continue }
            if case .object(let model)? = fields["model"], case .string(let provider)? = model["provider"], case .string(let id)? = model["id"] {
                settings[tier].modelPattern = "\(provider)/\(id)"
            }
            if case .string(let raw)? = fields["thinking"] { settings[tier].thinkingLevel = PickyMainAgentThinkingLevel(rawValue: raw) }
        }
        return settings
    }

    /// Writes the daemon's values into the app's copy. A value this app cannot
    /// read, such as a level a newer daemon added, keeps the app's value.
    static func apply(_ values: [String: JSONValue], to settings: inout PickySettings) {
        for key in PickyCoreSettingKey.allCases {
            guard let value = values[key.rawValue] else { continue }
            switch (key, value) {
            case (.mainAgentModel, .string(let pattern)): settings.mainAgentModelPattern = pattern
            case (.mainAgentThinkingLevel, .string(let raw)):
                if let level = PickyMainAgentThinkingLevel(rawValue: raw) { settings.mainAgentThinkingLevel = level }
            case (.mainAgentFastMode, .bool(let enabled)): settings.mainAgentFastMode = enabled
            case (.pickleAgentModel, .string(let pattern)): settings.pickleAgentModelPattern = pattern
            case (.pickleAgentThinkingLevel, .string(let raw)):
                if let level = PickyPickleAgentThinkingLevel(rawValue: raw) { settings.pickleAgentThinkingLevel = level }
            case (.notificationsNewPicklesNotifyMainOnCompletion, .bool(let enabled)):
                settings.notifications.notifyMainOnCompletionForNewPickles = enabled
            case (.notificationsNewPicklesNotifyMacOSOnCompletion, .bool(let enabled)):
                settings.notifications.notifyMacOSOnCompletionForNewPickles = enabled
            case (.mainAgentDisplayName, .string(let raw)):
                if let name = try? PickyMainAgentNamePolicy.normalize(raw) { settings.mainAgentDisplayName = name }
            case (.mainAgentDisabledBuiltinTools, .array(let names)):
                settings.disabledBuiltinTools = Set(names.compactMap { value -> PickyBuiltinTool? in
                    guard case .string(let raw) = value else { return nil }
                    return PickyBuiltinTool(rawValue: raw)
                })
            case (.mainAgentTaskModelPresets, .object(let levels)):
                settings.taskModelPresets = taskModelPresetSettings(from: levels)
            case (.pickleAgentDefaultCwd, .string(let path)):
                settings.defaultCwd = path
            default: continue
            }
        }
    }

    /// The values in the app's copy that differ from the daemon's, compared
    /// with the daemon's values as this app reads them. A value this app cannot
    /// represent, such as a level or tool name a newer build stored, is not
    /// overwritten by a save that left that setting alone. Turning a tool on or
    /// off here still sends only the tools this app knows.
    static func patch(from settings: PickySettings, daemon: [String: JSONValue]) -> [String: JSONValue] {
        var daemonAsRead = settings
        apply(daemon, to: &daemonAsRead)
        let readValues = values(from: daemonAsRead)
        return values(from: settings).filter { readValues[$0.key] != $0.value }
    }
}

@MainActor
final class PickyCoreSettingsMirror {
#if compiler(>=6.2)
    /// See `PickySessionDockLayoutController.deinit` for why every `@MainActor`
    /// class an XCTest suite releases inline opts out of the synthesized
    /// isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}
#endif

    typealias Persist = (@escaping PickySettingsPersistenceCoordinator.Mutation) async throws -> Void

    private let sendCommand: (PickyCommandEnvelope) async throws -> Void
    private let loadSettings: () -> PickySettings
    private let persist: Persist
    /// The daemon's latest values for the keys some client has set; nil until a
    /// snapshot arrives on this connection.
    private(set) var daemonValues: [String: JSONValue]?
    private var lastRevision = -1
    /// Whether this connection already handed over the app's copy. Once per
    /// connection, so a daemon that keeps reporting unset keys cannot loop.
    private var handedOver = false

    init(
        sendCommand: @escaping (PickyCommandEnvelope) async throws -> Void,
        loadSettings: @escaping () -> PickySettings,
        persist: @escaping Persist
    ) {
        self.sendCommand = sendCommand
        self.loadSettings = loadSettings
        self.persist = persist
    }

    /// Asks the primary daemon for its values after every (re)connection. A
    /// restarted daemon may report a lower revision, so ordering starts over.
    func connected() async {
        lastRevision = -1
        daemonValues = nil
        handedOver = false
        await send(.getCoreSettings(), label: "get")
    }

    func receive(_ snapshot: PickyCoreSettingsSnapshot) async {
        guard snapshot.revision >= lastRevision else { return }
        lastRevision = snapshot.revision
        let unset = Set(snapshot.unsetKeys)
        if !unset.isEmpty, !handedOver {
            handedOver = true
            await send(.seedCoreSettings(PickyCoreSettingsMapping.values(from: loadSettings())), label: "seed")
        }
        let values = snapshot.settings.filter { !unset.contains($0.key) }
        daemonValues = values
        let current = loadSettings()
        var mirrored = current
        PickyCoreSettingsMapping.apply(values, to: &mirrored)
        guard mirrored != current else { return }
        do {
            try await persist { PickyCoreSettingsMapping.apply(values, to: &$0) }
        } catch {
            pickySessionLog("core settings mirror write failed error=\(error)")
        }
    }

    /// A save in the app may have changed a core value; tell the daemon. A save
    /// that only mirrored the daemon's values produces no patch.
    func settingsDidSave() async {
        guard let daemonValues else { return }
        let patch = PickyCoreSettingsMapping.patch(from: loadSettings(), daemon: daemonValues)
        guard !patch.isEmpty else { return }
        await send(.updateCoreSettings(patch), label: "update")
    }

    private func send(_ command: PickyCommandEnvelope, label: String) async {
        do {
            try await sendCommand(command)
        } catch {
            pickySessionLog("core settings \(label) failed error=\(error)")
        }
    }
}
