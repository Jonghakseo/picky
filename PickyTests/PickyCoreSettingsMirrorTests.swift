//
//  PickyCoreSettingsMirrorTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class MirrorHarness {
    var settings = PickySettings.defaults(seedDefaultWorkspace: false)
    var sent: [PickyCommandEnvelope] = []
    private(set) var mirror: PickyCoreSettingsMirror!

    init() {
        mirror = PickyCoreSettingsMirror(
            sendCommand: { [unowned self] command in sent.append(command) },
            loadSettings: { [unowned self] in settings },
            // Production posts `.pickySettingsDidSave` after the write; the app
            // forwards it to the mirror the same way.
            persist: { [unowned self] mutation in
                try mutation(&settings)
                await mirror.settingsDidSave()
            }
        )
    }

    func daemonSnapshot(revision: Int, _ values: [String: JSONValue]) -> PickyCoreSettingsSnapshot {
        PickyCoreSettingsSnapshot(revision: revision, settings: values)
    }

    /// A daemon no client has set anything on: every key unset, holding its defaults.
    func freshDaemon() -> PickyCoreSettingsSnapshot {
        PickyCoreSettingsSnapshot(
            revision: 0,
            settings: PickyCoreSettingsMapping.values(from: PickySettings.defaults(seedDefaultWorkspace: false)),
            unsetKeys: PickyCoreSettingKey.allCases.map(\.rawValue)
        )
    }
}

@MainActor
struct PickyCoreSettingsMirrorTests {
    @Test func handsTheAppCopyToADaemonThatHasNoValuesSetWithoutTakingItsDefaults() async {
        let harness = MirrorHarness()
        harness.settings.mainAgentModelPattern = "openai-codex/gpt-5.5"
        harness.settings.notifications.notifyMainOnCompletionForNewPickles = true

        await harness.mirror.connected()
        await harness.mirror.receive(harness.freshDaemon())
        // Still unset on the same connection: the hand-over is not repeated.
        await harness.mirror.receive(harness.freshDaemon())

        #expect(harness.sent.map(\.type) == [.getCoreSettings, .seedCoreSettings])
        guard case .object(let seeded) = harness.sent.last?.value else {
            Issue.record("seed carried no values")
            return
        }
        #expect(Set(seeded.keys) == Set(PickyCoreSettingKey.allCases.map(\.rawValue)))
        #expect(seeded["mainAgent.model"] == .string("openai-codex/gpt-5.5"))
        #expect(seeded["notifications.newPicklesNotifyMainOnCompletion"] == .bool(true))
        // The daemon's defaults for unset keys never replace the user's values in the copy.
        #expect(harness.settings.mainAgentModelPattern == "openai-codex/gpt-5.5")
        #expect(harness.settings.notifications.notifyMainOnCompletionForNewPickles)
    }

    @Test func mirrorsTheDaemonValuesWithoutSendingThemBack() async {
        let harness = MirrorHarness()
        var daemon = PickyCoreSettingsMapping.values(from: harness.settings)
        daemon["mainAgent.thinkingLevel"] = .string("high")
        daemon["mainAgent.fastMode"] = .bool(true)
        daemon["pickleAgent.thinkingLevel"] = .string("low")
        daemon["notifications.newPicklesNotifyMacOSOnCompletion"] = .bool(true)

        await harness.mirror.receive(harness.daemonSnapshot(revision: 2, daemon))

        #expect(harness.settings.mainAgentThinkingLevel == .high)
        #expect(harness.settings.mainAgentFastMode)
        #expect(harness.settings.pickleAgentThinkingLevel == .low)
        #expect(harness.settings.notifications.notifyMacOSOnCompletionForNewPickles)
        #expect(harness.sent.isEmpty)
    }

    @Test func sendsOnlyTheValuesTheUserChanged() async {
        let harness = MirrorHarness()
        await harness.mirror.receive(harness.daemonSnapshot(revision: 1, PickyCoreSettingsMapping.values(from: harness.settings)))

        harness.settings.mainAgentFastMode.toggle()
        harness.settings.useConversationCard.toggle()
        await harness.mirror.settingsDidSave()

        #expect(harness.sent.map(\.type) == [.updateCoreSettings])
        #expect(harness.sent.last?.value == .object(["mainAgent.fastMode": .bool(harness.settings.mainAgentFastMode)]))
    }

    @Test func ignoresAnOlderSnapshotUntilTheNextConnection() async {
        let harness = MirrorHarness()
        var newer = PickyCoreSettingsMapping.values(from: harness.settings)
        newer["mainAgent.model"] = .string("newer/model")
        var older = newer
        older["mainAgent.model"] = .string("older/model")

        await harness.mirror.receive(harness.daemonSnapshot(revision: 5, newer))
        await harness.mirror.receive(harness.daemonSnapshot(revision: 4, older))
        #expect(harness.settings.mainAgentModelPattern == "newer/model")

        // A restarted daemon whose store was reset starts from revision 0 again.
        await harness.mirror.connected()
        await harness.mirror.receive(harness.freshDaemon())
        #expect(harness.sent.map(\.type) == [.getCoreSettings, .seedCoreSettings])
        #expect(harness.settings.mainAgentModelPattern == "newer/model")
    }

    @Test func keepsTheAppValueForALevelThisAppCannotRead() async {
        let harness = MirrorHarness()
        harness.settings.mainAgentThinkingLevel = .medium
        var daemon = PickyCoreSettingsMapping.values(from: harness.settings)
        daemon["mainAgent.thinkingLevel"] = .string("ultra")
        daemon["pickleAgent.model"] = .string("anthropic/claude")

        await harness.mirror.receive(harness.daemonSnapshot(revision: 1, daemon))

        #expect(harness.settings.mainAgentThinkingLevel == .medium)
        #expect(harness.settings.pickleAgentModelPattern == "anthropic/claude")
    }

    @Test func mirrorsTheNameAndDisabledToolsTheDaemonStores() async {
        let harness = MirrorHarness()
        var daemon = PickyCoreSettingsMapping.values(from: harness.settings)
        daemon["mainAgent.displayName"] = .string("Nori")
        daemon["mainAgent.disabledBuiltinTools"] = .array([.string("picky_screen_overlay")])

        await harness.mirror.receive(harness.daemonSnapshot(revision: 1, daemon))

        #expect(harness.settings.mainAgentDisplayName == "Nori")
        #expect(harness.settings.disabledBuiltinTools == [.screenOverlay])
        #expect(harness.sent.isEmpty)

        harness.settings.disabledBuiltinTools.insert(.readUserGuide)
        await harness.mirror.settingsDidSave()
        #expect(harness.sent.last?.value == .object([
            "mainAgent.disabledBuiltinTools": .array([.string("picky_screen_overlay"), .string("read_picky_user_guide")]),
        ]))
    }

    @Test func mirrorsTheTaskModelsAndDefaultFolderTheDaemonStores() async {
        let harness = MirrorHarness()
        var daemon = PickyCoreSettingsMapping.values(from: harness.settings)
        let fast: JSONValue = .object([
            "model": .object(["provider": .string("openrouter"), "id": .string("anthropic/claude-haiku")]),
            "thinking": .string("high"),
        ])
        // A level only a newer build understands reads as automatic and stays in the daemon.
        daemon["mainAgent.taskModelPresets"] = .object(["fast": fast, "powerful": .object(["thinking": .string("ultra")])])
        daemon["pickleAgent.defaultCwd"] = .string("/Users/me/Projects")

        await harness.mirror.receive(harness.daemonSnapshot(revision: 1, daemon))

        #expect(harness.settings.taskModelPresets.fast == PickyTaskModelPresetSetting(modelPattern: "openrouter/anthropic/claude-haiku", thinkingLevel: .high))
        #expect(harness.settings.taskModelPresets.powerful == PickyTaskModelPresetSetting())
        #expect(harness.settings.defaultCwd == "/Users/me/Projects")
        #expect(harness.sent.isEmpty)

        harness.settings.taskModelPresets.balanced = PickyTaskModelPresetSetting(modelPattern: "anthropic/claude-opus-5-5", thinkingLevel: .medium)
        await harness.mirror.settingsDidSave()
        #expect(harness.sent.last?.value == .object(["mainAgent.taskModelPresets": .object([
            "fast": fast,
            "balanced": .object([
                "model": .object(["provider": .string("anthropic"), "id": .string("claude-opus-5-5")]),
                "thinking": .string("medium"),
            ]),
        ])]))
    }

    /// The daemon would keep its default for an empty folder; the app hands over its workspace instead.
    @Test func handsOverTheDefaultWorkspaceInsteadOfAnEmptyFolder() async {
        let harness = MirrorHarness()
        harness.settings.defaultCwd = "  "

        await harness.mirror.connected()
        await harness.mirror.receive(harness.freshDaemon())

        guard case .object(let seeded) = harness.sent.last?.value else {
            Issue.record("seed carried no values")
            return
        }
        let workspace = PickySettings.defaults(seedDefaultWorkspace: false).defaultCwd
        #expect(!workspace.isEmpty)
        #expect(seeded["pickleAgent.defaultCwd"] == .string(workspace))
    }

    /// After a downgrade the daemon may hold values a newer build stored. A
    /// save that did not touch those settings must not replace them.
    @Test func leavesValuesThisAppCannotReadAloneWhenOtherSettingsChange() async {
        let harness = MirrorHarness()
        var daemon = PickyCoreSettingsMapping.values(from: harness.settings)
        daemon["mainAgent.thinkingLevel"] = .string("ultra")
        daemon["mainAgent.disabledBuiltinTools"] = .array([.string("newer_tool"), .string("picky_screen_overlay")])
        await harness.mirror.receive(harness.daemonSnapshot(revision: 1, daemon))

        harness.settings.mainAgentFastMode.toggle()
        await harness.mirror.settingsDidSave()

        #expect(harness.sent.map(\.type) == [.updateCoreSettings])
        #expect(harness.sent.last?.value == .object(["mainAgent.fastMode": .bool(harness.settings.mainAgentFastMode)]))
    }
}
