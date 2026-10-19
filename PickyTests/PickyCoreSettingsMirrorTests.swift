//
//  PickyCoreSettingsMirrorTests.swift
//  PickyTests
//
//  Runs the mirror against the real settings persistence (temp folder, FIFO
//  worker, atomic writes). Only the daemon is faked.
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class MirrorHarness {
    let root: URL
    let store: PickySettingsStore
    let persistence: PickySettingsPersistenceCoordinator
    var sent: [PickyCommandEnvelope] = []
    /// The fake daemon's answer to an edit: nil acknowledges it.
    var answerEdit: (PickyCommandEnvelope) throws -> PickyErrorEvent? = { _ in nil }
    private(set) var mirror: PickyCoreSettingsMirror!

    init() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-core-mirror-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        store = PickySettingsStore(appSupportRoot: root)
        persistence = PickySettingsPersistenceCoordinator(store: store)
        mirror = PickyCoreSettingsMirror(
            sendCommand: { [unowned self] command in sent.append(command) },
            sendEdit: { [unowned self] command in
                sent.append(command)
                return try answerEdit(command)
            },
            loadSettings: { [store] in store.load() },
            persistence: persistence
        )
    }

    func removeFiles() {
        try? FileManager.default.removeItem(at: root)
    }

    var settings: PickySettings { store.load() }

    /// The copy's core values, as the daemon would encode them.
    func values() -> [String: JSONValue] {
        PickyCoreSettingsMapping.values(from: settings)
    }

    /// A settings.json written before this run, not through the coordinator.
    func writeCopy(_ change: (inout PickySettings) -> Void) throws {
        var settings = PickySettings.defaults(appSupportRoot: root)
        change(&settings)
        try FileManager.default.createDirectory(at: store.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(settings).write(to: store.url)
    }

    /// A save made in the app, the way settings screens save.
    func save(_ change: @escaping (inout PickySettings) -> Void) async throws {
        _ = try await persistence.persist(notification: .settingsDidSave, mutation: change)
        await settle()
    }

    /// Lets the edit sends and mirror writes that commits started finish.
    func settle() async {
        for _ in 0..<5 {
            for _ in 0..<10 { await Task.yield() }
            await persistence.flush()
        }
    }

    var edits: [PickyCommandEnvelope] { sent.filter { $0.type == .updateCoreSettings } }

    func values(of command: PickyCommandEnvelope?) -> [String: JSONValue]? {
        guard case .object(let values)? = command?.value else { return nil }
        return values
    }

    /// A daemon no client has set anything on: every key unset, holding its defaults.
    func freshDaemon() -> PickyCoreSettingsSnapshot {
        PickyCoreSettingsSnapshot(
            revision: 0,
            settings: PickyCoreSettingsMapping.values(from: PickySettings.defaults(appSupportRoot: root, seedDefaultWorkspace: false)),
            unsetKeys: PickyCoreSettingKey.allCases.map(\.rawValue)
        )
    }
}

private extension Dictionary where Key == String, Value == JSONValue {
    func with(_ key: String, _ value: JSONValue) -> Self {
        var copy = self
        copy[key] = value
        return copy
    }
}

@MainActor
struct PickyCoreSettingsMirrorTests {
    @Test func handsTheAppCopyToADaemonThatHasNoValuesSetWithoutTakingItsDefaults() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        try harness.writeCopy {
            $0.mainAgentModelPattern = "openai-codex/gpt-5.5"
            $0.notifications.notifyMainOnCompletionForNewPickles = true
        }

        await harness.mirror.connected()
        await harness.mirror.receive(harness.freshDaemon())
        // Still unset on the same connection: the hand-over is not repeated.
        await harness.mirror.receive(harness.freshDaemon())

        #expect(harness.sent.map(\.type) == [.getCoreSettings, .seedCoreSettings])
        let seeded = try #require(harness.values(of: harness.sent.last))
        #expect(Set(seeded.keys) == Set(PickyCoreSettingKey.allCases.map(\.rawValue)))
        #expect(seeded["mainAgent.model"] == .string("openai-codex/gpt-5.5"))
        #expect(seeded["notifications.newPicklesNotifyMainOnCompletion"] == .bool(true))
        // The daemon's defaults for unset keys never replace the user's values in the copy.
        #expect(harness.settings.mainAgentModelPattern == "openai-codex/gpt-5.5")
        #expect(harness.settings.notifications.notifyMainOnCompletionForNewPickles)
    }

    @Test func mirrorsTheDaemonValuesWithoutSendingThemBack() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let daemon = harness.values()
            .with("mainAgent.thinkingLevel", .string("high"))
            .with("mainAgent.fastMode", .bool(true))
            .with("pickleAgent.thinkingLevel", .string("low"))
            .with("notifications.newPicklesNotifyMacOSOnCompletion", .bool(true))

        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 2, settings: daemon))
        await harness.settle()

        let settings = harness.settings
        #expect(settings.mainAgentThinkingLevel == .high)
        #expect(settings.mainAgentFastMode)
        #expect(settings.pickleAgentThinkingLevel == .low)
        #expect(settings.notifications.notifyMacOSOnCompletionForNewPickles)
        #expect(harness.sent.map(\.type) == [.getCoreSettings])
    }

    @Test func sendsOnlyTheCoreSettingsASaveChanged() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: harness.values()))

        try await harness.save {
            $0.mainAgentFastMode = true
            $0.useConversationCard.toggle()
        }

        #expect(harness.edits.map { harness.values(of: $0) } == [["mainAgent.fastMode": .bool(true)]])
    }

    /// The mirror used to guess edits by comparing the copy with the daemon
    /// after every save, so a save of another setting that landed before the
    /// mirror wrote a newer daemon value sent the copy's older value back.
    @Test func aSaveOfOtherSettingsDoesNotSendBackAValueTheDaemonJustChanged() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let base = harness.values()
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: base.with("mainAgent.model", .string("app/model"))))

        // The CLI changes the model while a save of fast mode is already queued.
        harness.persistence.enqueue(notification: .settingsDidSave) { $0.mainAgentFastMode = true }
        let cliChange = base.with("mainAgent.model", .string("cli/model"))
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 2, settings: cliChange))
        await harness.settle()

        let edit = try #require(harness.edits.first)
        #expect(harness.edits.count == 1)
        #expect(harness.values(of: edit) == ["mainAgent.fastMode": .bool(true)])
        // The daemon takes the edit after the CLI change and both end up in the copy.
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 3, settings: cliChange.with("mainAgent.fastMode", .bool(true)), commandId: edit.id))
        #expect(harness.settings.mainAgentModelPattern == "cli/model")
        #expect(harness.settings.mainAgentFastMode)
    }

    @Test func keepsAnEditMadeWhileDisconnectedUntilTheDaemonTakesIt() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let base = harness.values()
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: base))
        harness.mirror.disconnected()

        try await harness.save { $0.mainAgentModelPattern = "app/edit" }
        #expect(harness.edits.isEmpty)

        await harness.mirror.connected()
        let edit = try #require(harness.edits.last)
        #expect(harness.values(of: edit) == ["mainAgent.model": .string("app/edit")])
        // The answer to `get` predates the edit; the copy keeps the edit.
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: base))
        #expect(harness.settings.mainAgentModelPattern == "app/edit")

        // The snapshot the edit produced settles it; later changes are mirrored again.
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 2, settings: base.with("mainAgent.model", .string("app/edit")), commandId: edit.id))
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 3, settings: base.with("mainAgent.model", .string("cli/model"))))
        #expect(harness.settings.mainAgentModelPattern == "cli/model")
    }

    @Test func sendsAnUndeliveredEditAgainWhenTheDaemonSpeaksNext() async throws {
        struct Unreachable: Error {}
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let base = harness.values()
        harness.answerEdit = { _ in throw Unreachable() }
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: base))

        try await harness.save { $0.mainAgentModelPattern = "app/edit" }
        harness.answerEdit = { _ in nil }
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 2, settings: base))

        #expect(harness.edits.count == 2)
        #expect(harness.values(of: harness.edits.last) == ["mainAgent.model": .string("app/edit")])
        #expect(harness.settings.mainAgentModelPattern == "app/edit")
    }

    @Test func showsTheDaemonValueAgainWhenItRejectsAnEdit() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        harness.answerEdit = { command in PickyErrorEvent(code: "bad_message", message: "Invalid value", commandId: command.id) }
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: harness.values()))

        try await harness.save { $0.mainAgentFastMode = true }

        #expect(harness.edits.count == 1)
        #expect(harness.settings.mainAgentFastMode == false)
    }

    /// A hand-over the daemon could not store (its settings file could not be
    /// written) is tried again, instead of leaving the daemon on its defaults
    /// for the rest of the connection.
    @Test func triesTheHandOverAgainWhenTheDaemonDidNotStoreIt() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        harness.answerEdit = { command in PickyErrorEvent(code: "bad_message", message: "No space left", commandId: command.id) }
        let seeds = { harness.sent.filter { $0.type == .seedCoreSettings }.count }
        await harness.mirror.connected()

        await harness.mirror.receive(harness.freshDaemon())
        await harness.mirror.receive(harness.freshDaemon())
        #expect(seeds() == 2)

        harness.answerEdit = { _ in nil }
        await harness.mirror.receive(harness.freshDaemon())
        await harness.mirror.receive(harness.freshDaemon())
        #expect(seeds() == 3)
    }

    /// The daemon sends an edit's own snapshot before any later one today, but
    /// the mirror must not depend on it: an edit settled by a snapshot that
    /// arrives late still gives the key back to the newest daemon value.
    @Test func settlesAnEditWhoseSnapshotArrivesAfterANewerOne() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let base = harness.values()
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: base))
        try await harness.save { $0.mainAgentFastMode = true }
        let edit = try #require(harness.edits.last)

        // The CLI turns fast mode off right after the daemon took the edit (revision 2),
        // and that newer snapshot arrives first, while the edit is still pending.
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 3, settings: base.with("mainAgent.fastMode", .bool(false))))
        #expect(harness.settings.mainAgentFastMode)
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 2, settings: base.with("mainAgent.fastMode", .bool(true)), commandId: edit.id))

        #expect(harness.settings.mainAgentFastMode == false)
        #expect(!harness.mirror.hasUndeliveredEdits)
    }

    @Test func deliversAnEditSavedJustBeforeQuittingWhileConnected() async throws {
        struct Unreachable: Error {}
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: harness.values()))
        harness.answerEdit = { _ in throw Unreachable() }
        try await harness.save { $0.mainAgentModelPattern = "app/edit" }
        #expect(harness.mirror.hasUndeliveredEdits)

        harness.answerEdit = { _ in nil }
        await harness.mirror.deliverEdits(within: 1)

        #expect(!harness.mirror.hasUndeliveredEdits)
        #expect(harness.values(of: harness.edits.last) == ["mainAgent.model": .string("app/edit")])

        // Without a connection quitting does not wait; the edit is lost, as decided.
        harness.mirror.disconnected()
        try await harness.save { $0.mainAgentModelPattern = "offline/edit" }
        let started = Date()
        await harness.mirror.deliverEdits(within: 1)
        #expect(Date().timeIntervalSince(started) < 0.5)
    }

    @Test func ignoresAnOlderSnapshotUntilTheNextConnection() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let base = harness.values()

        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 5, settings: base.with("mainAgent.model", .string("newer/model"))))
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 4, settings: base.with("mainAgent.model", .string("older/model"))))
        #expect(harness.settings.mainAgentModelPattern == "newer/model")

        // A restarted daemon whose store was reset starts from revision 0 again.
        await harness.mirror.connected()
        await harness.mirror.receive(harness.freshDaemon())
        #expect(harness.sent.map(\.type) == [.getCoreSettings, .seedCoreSettings])
        #expect(harness.settings.mainAgentModelPattern == "newer/model")
    }

    @Test func keepsTheAppValueForALevelThisAppCannotRead() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        try harness.writeCopy { $0.mainAgentThinkingLevel = .medium }
        let daemon = harness.values()
            .with("mainAgent.thinkingLevel", .string("ultra"))
            .with("pickleAgent.model", .string("anthropic/claude"))

        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: daemon))

        #expect(harness.settings.mainAgentThinkingLevel == .medium)
        #expect(harness.settings.pickleAgentModelPattern == "anthropic/claude")
    }

    /// After a downgrade the daemon may hold values a newer build stored. A
    /// save that did not touch those settings must not replace them.
    @Test func leavesValuesThisAppCannotReadAloneWhenOtherSettingsChange() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let daemon = harness.values()
            .with("mainAgent.thinkingLevel", .string("ultra"))
            .with("mainAgent.disabledBuiltinTools", .array([.string("newer_tool"), .string("picky_screen_overlay")]))
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: daemon))

        try await harness.save { $0.mainAgentFastMode = true }

        #expect(harness.edits.map { harness.values(of: $0) } == [["mainAgent.fastMode": .bool(true)]])
    }

    @Test func mirrorsTheNameAndDisabledToolsTheDaemonStores() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let daemon = harness.values()
            .with("mainAgent.displayName", .string("Nori"))
            .with("mainAgent.disabledBuiltinTools", .array([.string("picky_screen_overlay")]))
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: daemon))

        #expect(harness.settings.mainAgentDisplayName == "Nori")
        #expect(harness.settings.disabledBuiltinTools == [.screenOverlay])
        #expect(harness.edits.isEmpty)

        try await harness.save { $0.disabledBuiltinTools.insert(.readUserGuide) }
        #expect(harness.values(of: harness.edits.last) == [
            "mainAgent.disabledBuiltinTools": .array([.string("picky_screen_overlay"), .string("read_picky_user_guide")]),
        ])
    }

    @Test func mirrorsTheTaskModelsAndDefaultFolderTheDaemonStores() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        let fast: JSONValue = .object([
            "model": .object(["provider": .string("openrouter"), "id": .string("anthropic/claude-haiku")]),
            "thinking": .string("high"),
        ])
        let folder = harness.root.appendingPathComponent("Projects", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // A level only a newer build understands reads as automatic. It stays in the daemon until
        // this app edits the Task models, which sends only the levels it can read: the same known
        // downgrade limitation as tool names this app does not know.
        let daemon = harness.values()
            .with("mainAgent.taskModelPresets", .object(["fast": fast, "powerful": .object(["thinking": .string("ultra")])]))
            .with("pickleAgent.defaultCwd", .string(folder.path))
        await harness.mirror.connected()
        await harness.mirror.receive(PickyCoreSettingsSnapshot(revision: 1, settings: daemon))

        #expect(harness.settings.taskModelPresets.fast == PickyTaskModelPresetSetting(modelPattern: "openrouter/anthropic/claude-haiku", thinkingLevel: .high))
        #expect(harness.settings.taskModelPresets.powerful == PickyTaskModelPresetSetting())
        #expect(harness.settings.defaultCwd == folder.path)
        #expect(harness.edits.isEmpty)

        try await harness.save { $0.taskModelPresets.balanced = PickyTaskModelPresetSetting(modelPattern: "anthropic/claude-opus-5-5", thinkingLevel: .medium) }
        #expect(harness.values(of: harness.edits.last) == ["mainAgent.taskModelPresets": .object([
            "fast": fast,
            "balanced": .object([
                "model": .object(["provider": .string("anthropic"), "id": .string("claude-opus-5-5")]),
                "thinking": .string("medium"),
            ]),
        ])])
    }

    /// The daemon would keep its default for an empty folder; the app hands over its workspace instead.
    @Test func handsOverTheDefaultWorkspaceInsteadOfAnEmptyFolder() async throws {
        let harness = try MirrorHarness()
        defer { harness.removeFiles() }
        try harness.writeCopy { $0.defaultCwd = "  " }

        await harness.mirror.connected()
        await harness.mirror.receive(harness.freshDaemon())

        let seeded = try #require(harness.values(of: harness.sent.last))
        let workspace = PickySettings.defaults(seedDefaultWorkspace: false).defaultCwd
        #expect(!workspace.isEmpty)
        #expect(seeded["pickleAgent.defaultCwd"] == .string(workspace))
    }
}
