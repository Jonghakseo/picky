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
//  An edit is what a settings.json write changed, read from the persistence
//  coordinator's commit of that write, never a guess from comparing the copy
//  with the daemon. A save of other settings therefore never sends back a
//  core value the daemon changed in the meantime. Until the daemon takes an
//  edit, snapshots leave that key alone in the copy.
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
        case .memoryCleanupModel: .string(settings.memoryCleanupModelPattern)
        case .meetingNotesModel: .string(settings.meetingNotesModelPattern)
        case .pickleAgentAutoName: .bool(settings.pickleAutoNameEnabled)
        case .pickleAgentAutoNameModel: .string(settings.pickleAutoNameModelPattern)
        case .pickleAgentAutoRoute: .bool(settings.pickleAutoRouteEnabled)
        case .pickleAgentAutoRouteModel: .string(settings.pickleAutoRouteModelPattern)
        case .virtualMeetingModel: .string(settings.virtualMeetingModelPattern)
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
            case (.memoryCleanupModel, .string(let pattern)): settings.memoryCleanupModelPattern = pattern
            case (.meetingNotesModel, .string(let pattern)): settings.meetingNotesModelPattern = pattern
            case (.pickleAgentAutoName, .bool(let enabled)): settings.pickleAutoNameEnabled = enabled
            case (.pickleAgentAutoNameModel, .string(let pattern)): settings.pickleAutoNameModelPattern = pattern
            case (.pickleAgentAutoRoute, .bool(let enabled)): settings.pickleAutoRouteEnabled = enabled
            case (.pickleAgentAutoRouteModel, .string(let pattern)): settings.pickleAutoRouteModelPattern = pattern
            case (.virtualMeetingModel, .string(let pattern)): settings.virtualMeetingModelPattern = pattern
            default: continue
            }
        }
    }
}

@MainActor
final class PickyCoreSettingsMirror {
    /// See `PickySessionDockLayoutController.deinit` for why every `@MainActor`
    /// class an XCTest suite releases inline opts out of the synthesized
    /// isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    /// Sends an edit and waits for the daemon: nil once it acknowledged the
    /// command, or its rejection. Throws when the command was not delivered.
    typealias SendEdit = (PickyCommandEnvelope) async throws -> PickyErrorEvent?

    private struct PendingEdit {
        var value: JSONValue
        /// The update command carrying this value; nil until it is sent.
        var commandID: String?
        /// The daemon acknowledged that command, so it has stored the value.
        var acknowledged = false
    }

    private let sendCommand: (PickyCommandEnvelope) async throws -> Void
    private let sendEdit: SendEdit
    private let loadSettings: () -> PickySettings
    private let persistence: PickySettingsPersistenceCoordinator
    /// The daemon's latest snapshot on this connection.
    private var daemon: PickyCoreSettingsSnapshot?
    private var lastRevision = -1
    private var isConnected = false
    /// Whether this connection already handed over the app's copy. Once per
    /// connection, so a daemon that keeps reporting unset keys cannot loop.
    private var handedOver = false
    /// Edits saved in this app that the daemon has not taken yet, by key. Only
    /// in memory: an edit made while the daemon is away is lost if the app
    /// quits before it reconnects.
    private var pendingEdits: [String: PendingEdit] = [:]

    init(
        sendCommand: @escaping (PickyCommandEnvelope) async throws -> Void,
        sendEdit: @escaping SendEdit,
        loadSettings: @escaping () -> PickySettings,
        persistence: PickySettingsPersistenceCoordinator
    ) {
        self.sendCommand = sendCommand
        self.sendEdit = sendEdit
        self.loadSettings = loadSettings
        self.persistence = persistence
        persistence.addCommitObserver { [weak self] commit in self?.settingsCommitted(commit) }
    }

    /// Asks the primary daemon for its values after every (re)connection, and
    /// sends the edits it has not taken yet. A restarted daemon may report a
    /// lower revision, so ordering starts over.
    func connected() async {
        isConnected = true
        lastRevision = -1
        daemon = nil
        handedOver = false
        await send(.getCoreSettings(), label: "get")
        await sendPendingEdits()
    }

    /// Edits in flight on the lost connection are sent again on the next one.
    func disconnected() {
        isConnected = false
        for key in pendingEdits.keys {
            pendingEdits[key]?.commandID = nil
            pendingEdits[key]?.acknowledged = false
        }
    }

    /// Whether an edit saved in this app is still on its way to a connected daemon.
    var hasUndeliveredEdits: Bool {
        isConnected && pendingEdits.values.contains { !$0.acknowledged }
    }

    /// Quitting: gives edits saved just before a short time to reach the
    /// daemon, which stores them before it acknowledges. Without a connection
    /// nothing waits; those edits are lost, as for edits made while the daemon
    /// is away.
    func deliverEdits(within seconds: TimeInterval) async {
        let deadline = Date().addingTimeInterval(seconds)
        Task { await sendPendingEdits() }
        while hasUndeliveredEdits, Date() < deadline {
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
    }

    func receive(_ snapshot: PickyCoreSettingsSnapshot) async {
        // The snapshot an edit's own update produced shows the daemon took it,
        // even if a newer snapshot overtook it; from here on the daemon decides
        // those keys.
        let settled = settleEdits(carriedBy: snapshot.commandId)
        guard snapshot.revision >= lastRevision else {
            // The newer snapshot already seen skipped these keys while they were pending.
            await mirrorDaemonValues(only: settled)
            return
        }
        lastRevision = snapshot.revision
        daemon = snapshot
        if !snapshot.unsetKeys.isEmpty, !handedOver {
            await handOver()
        }
        await mirrorDaemonValues()
        // An edit whose send failed is tried again whenever the daemon speaks.
        await sendPendingEdits()
    }

    private func settleEdits(carriedBy commandID: String?) -> Set<String> {
        guard let commandID else { return [] }
        let settled = keys(carriedBy: commandID)
        for key in settled { pendingEdits.removeValue(forKey: key) }
        return settled
    }

    /// Hands the app's copy over once per connection. A hand-over the daemon
    /// did not store is tried again with the next snapshot, so the daemon does
    /// not keep running on its defaults for the rest of the connection.
    private func handOver() async {
        handedOver = true
        let command = PickyCommandEnvelope.seedCoreSettings(PickyCoreSettingsMapping.values(from: loadSettings()))
        do {
            guard let rejection = try await sendEdit(command) else { return }
            pickySessionLog("core settings hand-over rejected code=\(rejection.code)")
        } catch {
            pickySessionLog("core settings hand-over not delivered error=\(error)")
        }
        handedOver = false
    }

    /// A settings.json write finished. The core values it changed are edits
    /// made in this app, whatever else was saved with them; only those go to
    /// the daemon. The mirror's own writes are not edits.
    private func settingsCommitted(_ commit: PickySettingsCommit) {
        guard commit.origin != .coreSettingsMirror else { return }
        let before = PickyCoreSettingsMapping.values(from: commit.before)
        let edits = PickyCoreSettingsMapping.values(from: commit.after).filter { before[$0.key] != $0.value }
        guard !edits.isEmpty else { return }
        for (key, value) in edits { pendingEdits[key] = PendingEdit(value: value, commandID: nil) }
        Task { await sendPendingEdits() }
    }

    /// Writes the daemon's values into the copy, except keys no client has set
    /// (the copy holds the user's values for them until the hand-over) and
    /// keys with an edit the daemon has not taken yet.
    private func mirrorDaemonValues(only keys: Set<String>? = nil) async {
        guard let daemon else { return }
        let skipped = Set(daemon.unsetKeys).union(pendingEdits.keys)
        let values = daemon.settings.filter { entry in !skipped.contains(entry.key) && (keys?.contains(entry.key) ?? true) }
        guard !values.isEmpty else { return }
        let current = loadSettings()
        var mirrored = current
        PickyCoreSettingsMapping.apply(values, to: &mirrored)
        guard mirrored != current else { return }
        do {
            _ = try await persistence.persist(notification: .settingsDidSave, origin: .coreSettingsMirror) {
                PickyCoreSettingsMapping.apply(values, to: &$0)
            }
        } catch {
            pickySessionLog("core settings mirror write failed error=\(error)")
        }
    }

    /// Sends the edits not sent yet as one update. An acknowledged update is
    /// settled by the snapshot it produced; a rejected one gives its keys back
    /// to the daemon's values; one that was not delivered is sent again later.
    private func sendPendingEdits() async {
        guard isConnected else { return }
        let unsent = pendingEdits.filter { $0.value.commandID == nil }
        guard !unsent.isEmpty else { return }
        let command = PickyCommandEnvelope.updateCoreSettings(unsent.mapValues(\.value))
        for key in unsent.keys { pendingEdits[key]?.commandID = command.id }
        do {
            guard let rejection = try await sendEdit(command) else {
                for key in keys(carriedBy: command.id) { pendingEdits[key]?.acknowledged = true }
                return
            }
            // A newer edit of the same key replaced its entry and is not part of this command.
            let rejected = keys(carriedBy: command.id)
            pickySessionLog("core settings edit rejected code=\(rejection.code) keys=\(rejected.sorted())")
            for key in rejected { pendingEdits.removeValue(forKey: key) }
            await mirrorDaemonValues(only: rejected)
        } catch {
            pickySessionLog("core settings edit not delivered error=\(error)")
            for key in keys(carriedBy: command.id) { pendingEdits[key]?.commandID = nil }
        }
    }

    private func keys(carriedBy commandID: String) -> Set<String> {
        Set(pendingEdits.filter { $0.value.commandID == commandID }.keys)
    }

    private func send(_ command: PickyCommandEnvelope, label: String) async {
        do {
            try await sendCommand(command)
        } catch {
            pickySessionLog("core settings \(label) failed error=\(error)")
        }
    }
}
