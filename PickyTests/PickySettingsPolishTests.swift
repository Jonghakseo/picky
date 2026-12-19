//
//  PickySettingsPolishTests.swift
//  PickyTests
//

import Combine
import CoreGraphics
import Foundation
import Testing
@testable import Picky

struct PickySettingsPolishTests {
    @Test func companionSettingsSaveStatusIsSectionScoped() {
        var statuses = CompanionPanelSettingsSaveStatuses()

        statuses.markSaved(.overlayAndNotifications)

        #expect(statuses[.overlayAndNotifications] == .saved)
        #expect(statuses[.pickle] == .idle)
        #expect(statuses[.voice] == .idle)
    }

    @Test func companionSettingsSaveStatusResetDoesNotTouchOtherSections() {
        var statuses = CompanionPanelSettingsSaveStatuses()
        statuses.markDirty(.pickle)
        statuses.markSaved(.voice)

        statuses.clearSaved(.voice)

        #expect(statuses[.pickle] == .dirty)
        #expect(statuses[.voice] == .idle)
    }

    @Test func settingsLoadDefaultsMainAgentThinkingLevelToOffWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.mainAgentThinkingLevel == .off)
    }

    @Test func settingsLoadDefaultsAttachScreenshotsOnlyWhenInkedToFalseWhenLegacyFileLacksField() throws {
        // Existing installs that predate the ink-only screenshot toggle must
        // keep the always-attach behavior so users don't suddenly stop seeing
        // screen context after an update.
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.attachScreenshotsOnlyWhenInked == false)
    }

    @Test func settingsLoadDefaultsReportOutlineVisibilityToClosedWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.reportViewerOutlinePresented == false)
    }

    @Test func updateChannelDefaultsFollowBuildReleaseChannel() {
        #expect(PickySettings.defaultUpdateChannel(forReleaseChannel: "beta") == .beta)
        #expect(PickySettings.defaultUpdateChannel(forReleaseChannel: " Beta ") == .beta)
        #expect(PickySettings.defaultUpdateChannel(forReleaseChannel: "stable") == .stable)
        #expect(PickySettings.defaultUpdateChannel(forReleaseChannel: "alpha") == .stable)
        #expect(PickySettings.defaultUpdateChannel(forReleaseChannel: "") == .stable)
    }

    @Test func sparkleAllowedChannelsFollowBuildReleaseChannel() {
        #expect(PickyUpdaterController.allowedChannels(forReleaseChannel: "stable") == ["stable"])
        #expect(PickyUpdaterController.allowedChannels(forReleaseChannel: " Stable ") == ["stable"])
        #expect(PickyUpdaterController.allowedChannels(forReleaseChannel: "beta") == ["beta"])
        #expect(PickyUpdaterController.allowedChannels(forReleaseChannel: "alpha").isEmpty)
    }

    @Test func settingsDiscardRetiredPickleCliCapabilityToggles() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs",
          "disabledBuiltinTools": [
            "picky_start_pickle",
            "picky_pickle_sessions",
            "picky_steer_pickle",
            "picky_abort_pickle",
            "picky_manage_pickle_groups",
            "picky_screen_overlay"
          ]
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.disabledBuiltinTools == [.screenOverlay])
        #expect(Set(PickyBuiltinTool.allCases) == [.screenOverlay, .readUserGuide, .deviceControl])
        let encoded = String(decoding: try JSONEncoder().encode(settings), as: UTF8.self)
        #expect(!encoded.contains("picky_start_pickle"))
        #expect(!encoded.contains("picky_pickle_sessions"))
        #expect(!encoded.contains("picky_steer_pickle"))
        #expect(!encoded.contains("picky_abort_pickle"))
        #expect(!encoded.contains("picky_manage_pickle_groups"))
    }

    @Test func deviceControlSettingsKeepWhatTheUserChoseAndIgnoreTheRemovedAlwaysAllow() throws {
        // A settings file written before Picky stopped asking still carries the old switch; it must load and be dropped.
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs",
          "deviceControlAlwaysAllow": true
        }
        """.data(using: .utf8)!

        var settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)
        #expect(settings.deviceControlBlockedBundleIDs.isEmpty)
        // A file written before auto-allow existed counts down 5 seconds before Picky presses Allow in Chrome.
        #expect(settings.chromeAutoAllow == .after5)
        #expect(!settings.disabledBuiltinTools.contains(.deviceControl))

        settings.deviceControlBlockedBundleIDs = ["com.example.Bank"]
        settings.disabledBuiltinTools = [.deviceControl]
        let encoded = try JSONEncoder().encode(settings)
        #expect(!String(decoding: encoded, as: UTF8.self).contains("deviceControlAlwaysAllow"))
        let reloaded = try JSONDecoder().decode(PickySettings.self, from: encoded)
        #expect(reloaded.deviceControlBlockedBundleIDs == ["com.example.Bank"])
        #expect(PickyDeviceControlUserSettings(reloaded) == .init(isEnabled: false, blockedBundleIDs: ["com.example.Bank"]))
    }

    @Test func chromeAutoAllowKeepsTheUsersChoiceAndSurvivesAnUnknownValue() throws {
        var settings = PickySettings.defaults()
        settings.chromeAutoAllow = .off
        let reloaded = try JSONDecoder().decode(PickySettings.self, from: JSONEncoder().encode(settings))
        #expect(reloaded.chromeAutoAllow == .off)

        var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? [String: Any])
        object["chromeAutoAllow"] = "after30s"
        let newer = try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(newer.chromeAutoAllow == .after5)
        #expect(newer.disabledBuiltinTools == settings.disabledBuiltinTools)
    }

    @Test func theActionSpeedReachesTheExecutorAndAnOlderOrNewerFileGetsBalanced() throws {
        var settings = PickySettings.defaults()
        #expect(PickyDeviceControlUserSettings(settings).actionSpeed == .balanced)
        settings.deviceControlActionSpeed = .fast
        let reloaded = try JSONDecoder().decode(PickySettings.self, from: JSONEncoder().encode(settings))
        #expect(PickyDeviceControlUserSettings(reloaded).actionSpeed == .fast)

        var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? [String: Any])
        object["deviceControlActionSpeed"] = "instant"
        let newer = try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(newer.deviceControlActionSpeed == .balanced)
        object["deviceControlActionSpeed"] = nil
        let older = try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(older.deviceControlActionSpeed == .balanced)
    }

    @Test func theAwayChoicesReachTheExecutorAndAnOlderOrNewerFileKeepsFiveMinutesWithKeepAwakeToolsCounting() throws {
        var settings = PickySettings.defaults()
        #expect(PickyDeviceControlUserSettings(settings).awayDelay.seconds == 300)
        #expect(PickyDeviceControlUserSettings(settings).ignoresKeepAwakeTools == false)
        settings.deviceControlAwayDelay = .tenMinutes
        settings.deviceControlIgnoresKeepAwakeTools = true
        let reloaded = try JSONDecoder().decode(PickySettings.self, from: JSONEncoder().encode(settings))
        #expect(PickyDeviceControlUserSettings(reloaded).awayDelay.seconds == 600)
        #expect(PickyDeviceControlUserSettings(reloaded).ignoresKeepAwakeTools)

        var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? [String: Any])
        object["deviceControlAwayDelay"] = 7
        let newer = try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(newer.deviceControlAwayDelay == .fiveMinutes && newer.deviceControlIgnoresKeepAwakeTools)
        object["deviceControlAwayDelay"] = nil
        object["deviceControlIgnoresKeepAwakeTools"] = nil
        let older = try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(older.deviceControlAwayDelay == .fiveMinutes && !older.deviceControlIgnoresKeepAwakeTools)
    }

    @Test func settingsNoLongerPersistPerPickleRuntimeAndIgnoreLegacyField() throws {
        let defaults = PickySettings.defaults()
        let encoded = try JSONEncoder().encode(defaults)
        let json = String(decoding: encoded, as: UTF8.self)
        #expect(!json.contains("perPickleRuntime"))

        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs",
          "perPickleRuntime": false
        }
        """.data(using: .utf8)!

        _ = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)
    }

    @Test func settingsRoundTripPreservesMainAgentThinkingLevel() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.mainAgentThinkingLevel = .max

        try store.save(settings)

        #expect(store.load().mainAgentThinkingLevel == .max)
    }

    @Test func restartRequirementDetectsEffectivePiCodingAgentDirChanges() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-restart-requirement-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let originalAgentDir = root.appendingPathComponent("agent-a", isDirectory: true)
        let newAgentDir = root.appendingPathComponent("agent-b", isDirectory: true)
        try FileManager.default.createDirectory(at: originalAgentDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: newAgentDir, withIntermediateDirectories: true)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.piCodingAgentDir = originalAgentDir.path
        let applied = PickyRestartRequirementDetector.snapshot(
            from: settings,
            environment: [:],
            homeURL: root
        )

        settings.piCodingAgentDir = newAgentDir.path
        let requirement = PickyRestartRequirementDetector.requirement(
            for: settings,
            applied: applied,
            environment: [:],
            homeURL: root
        )

        #expect(requirement.reasons == [.piCodingAgentDir(desiredPath: newAgentDir.path, appliedPath: originalAgentDir.path)])
    }

    @Test func relauncherShellQuotesBundlePaths() {
        #expect(PickyRelauncher.shellQuoted("/Applications/Picky.app") == "'/Applications/Picky.app'")
        #expect(PickyRelauncher.shellQuoted("/tmp/Picky's App.app") == "'/tmp/Picky'\\''s App.app'")
    }

    @Test func relauncherWaitsForParentExitBeforeOpeningReplacement() {
        let command = PickyRelauncher.relaunchShellCommand(
            bundlePath: "/Applications/Picky.app",
            delay: 0,
            parentPID: 4242
        )
        #expect(command.contains("/bin/kill -0 4242"))
        #expect(command.contains("then /usr/bin/open '/Applications/Picky.app'"))
        #expect(command.contains("exit 0"))
    }

    @Test func relauncherChecksCancellationMarkerBeforeOpeningReplacement() {
        let command = PickyRelauncher.relaunchShellCommand(
            bundlePath: "/Applications/Picky.app",
            delay: 0,
            parentPID: 4242,
            cancellationPath: "/tmp/picky-relaunch.cancel"
        )
        #expect(command.components(separatedBy: "if [ -e '/tmp/picky-relaunch.cancel' ]").count == 3)
        #expect(command.contains("/bin/rm -f '/tmp/picky-relaunch.cancel'"))
    }

    @Test func relauncherCancellationCreatesMarkerForScheduledHelper() {
        let cancellationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-relaunch-test-\(UUID().uuidString).cancel")
        defer { try? FileManager.default.removeItem(at: cancellationURL) }

        #expect(PickyRelauncher.scheduleRelaunch(
            bundleURL: URL(fileURLWithPath: "/Applications/Picky.app"),
            parentPID: 4242,
            cancellationURL: cancellationURL,
            processRunner: { _ in }
        ))
        PickyRelauncher.cancelPendingRelaunch()

        #expect(FileManager.default.fileExists(atPath: cancellationURL.path))
    }

    @Test func relauncherDoesNotTerminateWhenHelperSchedulingFails() {
        var didTerminate = false
        let didSchedule = PickyRelauncher.relaunchAndTerminate(
            bundleURL: URL(fileURLWithPath: "/Applications/Picky.app"),
            processRunner: { _ in
                throw NSError(domain: "PickyRelauncherTests", code: 1)
            },
            terminate: { didTerminate = true }
        )

        #expect(!didSchedule)
        #expect(!didTerminate)
    }

    @Test func restartRequirementIgnoresPiBinaryPathChanges() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-restart-requirement-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var settings = PickySettings.defaults(appSupportRoot: root)
        let applied = PickyRestartRequirementDetector.snapshot(
            from: settings,
            environment: [:],
            homeURL: root
        )

        settings.piBinaryPath = root.appendingPathComponent("custom-pi", isDirectory: false).path
        let requirement = PickyRestartRequirementDetector.requirement(
            for: settings,
            applied: applied,
            environment: [:],
            homeURL: root
        )

        #expect(requirement == .none)
    }

    @MainActor @Test func settingsViewModelSavePreservesRuntimeRecentPickleFolders() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        let pinnedProject = root.appendingPathComponent("pinned-project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: pinnedProject, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.mainAgentCwd = project.path
        settings.worktreeParent = project.path
        try store.save(settings)

        let viewModel = PickySettingsViewModel(store: store)
        var runtimeSettings = store.load()
        // What the Host's snapshot mirrors into settings.json while a panel holds an older copy.
        runtimeSettings.recentPickleCwds = [project.path]
        runtimeSettings.pinnedPickleCwds = [pinnedProject.path]
        try store.save(runtimeSettings)

        viewModel.settings.mainAgentThinkingLevel = .high
        #expect(await viewModel.saveDurably())

        let saved = store.load()
        #expect(saved.mainAgentThinkingLevel == .high)
        #expect(saved.recentPickleCwds == [project.path])
        #expect(saved.pinnedPickleCwds == [pinnedProject.path])
    }

    /// A settings panel holds a snapshot while external controls can update the
    /// same settings file. Saving an unrelated panel change must preserve that
    /// newer external value rather than writing the stale snapshot back.
    @MainActor @Test func settingsViewModelSavePreservesExternalCursorVisibilityAfterUnrelatedPanelChange() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var initial = PickySettings.defaults(appSupportRoot: root)
        initial.defaultCwd = project.path
        initial.mainAgentCwd = project.path
        initial.worktreeParent = project.path
        try store.save(initial)

        let viewModel = PickySettingsViewModel(store: store)
        var external = store.load()
        external.cursor.showPiCursor = false
        try store.save(external)

        viewModel.settings.notifications.notifyOnCompleted = true
        #expect(await viewModel.saveDurably())

        let saved = store.load()
        #expect(saved.notifications.notifyOnCompleted)
        #expect(!saved.cursor.showPiCursor)
    }

    @MainActor @Test func settingsMutationCoordinatorPatchesLatestSettingsAndPublishesRevision() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var initial = PickySettings.defaults(appSupportRoot: root)
        initial.defaultCwd = project.path
        initial.mainAgentCwd = project.path
        initial.worktreeParent = project.path
        try store.save(initial)

        let preferencesStore = PickyNotificationPreferencesStore(settingsStore: store)
        let coordinator = PickySettingsMutationCoordinator(store: store)

        #expect(try await coordinator.applyPatch { $0.notifications.notifyOnCompleted = true } == 1)
        #expect(store.load().notifications.notifyOnCompleted)
        #expect(preferencesStore.notificationPreferences.notifyOnCompleted)
        #expect(try await coordinator.applyPatch { $0.cursor.showPiCursor = false } == 2)
        #expect(!store.load().cursor.showPiCursor)
    }

    @MainActor @Test func settingsViewModelSaveKeepsExternalControlValuesUnlessThePanelChangedThatLeaf() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var initial = PickySettings.defaults(appSupportRoot: root)
        initial.defaultCwd = project.path
        initial.mainAgentCwd = project.path
        initial.worktreeParent = project.path
        try store.save(initial)

        let viewModel = PickySettingsViewModel(store: store)
        let coordinator = PickySettingsMutationCoordinator(store: store)
        try await coordinator.applyPatch { settings in
            settings.hudDockVisible = false
            settings.hudDockVisibilityByDisplayID = ["42": true]
            settings.hudDockSizePreset = .large
            settings.hudDockSizePresetsByDisplayID = ["42": .small]
            settings.hudDockGroupCollapseByDisplayID = ["42": ["group": true]]
            settings.mainAgentModelPattern = "external/main"
            settings.mainAgentThinkingLevel = .max
            settings.pickleAgentModelPattern = "external/pickle"
            settings.pickleAgentThinkingLevel = .xhigh
            settings.cursor.showPiCursor = false
        }

        viewModel.settings.mainAgentModelPattern = "panel/main"
        viewModel.settings.cursor.enableIdleAnimations = false
        #expect(await viewModel.saveDurably())

        let saved = store.load()
        #expect(saved.hudDockVisible == false)
        #expect(saved.hudDockVisibilityByDisplayID == ["42": true])
        #expect(saved.hudDockSizePreset == .large)
        #expect(saved.hudDockSizePresetsByDisplayID == ["42": .small])
        #expect(saved.hudDockGroupCollapseByDisplayID == ["42": ["group": true]])
        #expect(saved.mainAgentModelPattern == "panel/main")
        #expect(saved.mainAgentThinkingLevel == .max)
        #expect(saved.pickleAgentModelPattern == "external/pickle")
        #expect(saved.pickleAgentThinkingLevel == .xhigh)
        #expect(saved.cursor.showPiCursor == false)
        #expect(saved.cursor.enableIdleAnimations == false)
    }

    @MainActor @Test func settingsViewModelSavePreservesRuntimeRemovalOfUnchangedDockOverride() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var initial = PickySettings.defaults(appSupportRoot: root)
        initial.defaultCwd = project.path
        initial.mainAgentCwd = project.path
        initial.worktreeParent = project.path
        initial.hudDockVisibilityByDisplayID = ["42": false]
        try store.save(initial)

        let viewModel = PickySettingsViewModel(store: store)
        var runtime = store.load()
        _ = try PickySettingsCLIExposure.apply(
            key: "hud.dockVisible",
            value: .bool(true),
            toggle: false,
            displayId: "42",
            to: &runtime
        )
        try store.save(runtime)

        viewModel.settings.notifications.notifyOnCompleted = true
        #expect(await viewModel.saveDurably())

        let saved = store.load()
        #expect(saved.notifications.notifyOnCompleted)
        #expect(saved.hudDockVisibilityByDisplayID.isEmpty)
    }

    @MainActor @Test func settingsViewModelSaveLetsPanelEditRestoreRuntimeRemovedDockOverride() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var initial = PickySettings.defaults(appSupportRoot: root)
        initial.defaultCwd = project.path
        initial.mainAgentCwd = project.path
        initial.worktreeParent = project.path
        initial.hudDockVisibilityByDisplayID = ["42": false]
        try store.save(initial)

        let viewModel = PickySettingsViewModel(store: store)
        var runtime = store.load()
        _ = try PickySettingsCLIExposure.apply(
            key: "hud.dockVisible",
            value: .bool(true),
            toggle: false,
            displayId: "42",
            to: &runtime
        )
        try store.save(runtime)

        viewModel.settings.hudDockVisibilityByDisplayID["42"] = true
        #expect(await viewModel.saveDurably())

        #expect(store.load().hudDockVisibilityByDisplayID == ["42": true])
    }

    @MainActor @Test func settingsViewModelSavePreservesFooterControlledPreferences() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.mainAgentCwd = project.path
        settings.worktreeParent = project.path
        try store.save(settings)

        let viewModel = PickySettingsViewModel(store: store)
        let appearanceStore = PickyAppearanceStore(settingsStore: store)
        let visibilityStore = PickyHUDVisibilityStore(settingsStore: store)
        let displayID: CGDirectDisplayID = 1
        appearanceStore.setMode(.light)
        visibilityStore.setVisible(false, for: displayID)

        viewModel.settings.mainAgentThinkingLevel = .high
        #expect(await viewModel.saveDurably())

        let saved = store.load()
        #expect(saved.mainAgentThinkingLevel == .high)
        #expect(saved.appearance == .light)
        #expect(saved.hudDockVisible)
        #expect(saved.hudDockVisibilityByDisplayID[String(displayID)] == false)
    }

    @Test func settingsLoadDefaultsScreenContextScopeToFocusedScreenWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.screenContextScope == .focusedScreen)
    }

    @Test func settingsLoadDefaultsArmedPickleDispatchModeToFollowUpWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.armedPickleDispatchMode == .followUp)
    }

    @Test func settingsLoadDefaultsScreenshotQualityToOnePointFiveWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.screenshotQuality == .onePointFive)
        #expect(settings.screenshotQuality.maximumDimension == 1920)
    }

    @Test func settingsLoadDefaultsOverlayBubblesToVisibleWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.overlayBubbles.showUserSpeechRecognitionBubble)
        #expect(settings.overlayBubbles.showPickyResponseBubble)
        #expect(settings.overlayBubbles.responseTextSize == .standard)
        // A file from before the recording setting keeps the overlay out of other apps' recordings.
        #expect(settings.showOverlayInScreenRecordings == false)
    }

    // A text size step this build does not know (written by a newer build) must not
    // throw away the user's other bubble preferences.
    @MainActor @Test func overlayBubblePreferencesFallBackToDefaultTextSizeForUnknownStep() throws {
        let json = #"{"showUserSpeechRecognitionBubble": false, "showPickyResponseBubble": true, "responseTextSize": "huge"}"#
        let preferences = try JSONDecoder().decode(PickyOverlayBubblePreferences.self, from: Data(json.utf8))

        #expect(preferences.showUserSpeechRecognitionBubble == false)
        #expect(preferences.responseTextSize == .standard)
    }

    @Test func settingsLoadDefaultsCursorFollowSpringToEnabledWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.cursor.enableFollowSpringAnimation)
    }

    @Test func settingsLoadDefaultsHUDDockSizePresetToMediumWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.hudDockSizePreset == .medium)
    }

    @Test func settingsRoundTripPreservesHUDDockSizePreset() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.hudDockSizePreset = .large

        try store.save(settings)

        #expect(store.load().hudDockSizePreset == .large)
    }

    @Test func settingsLoadDefaultsHUDDockVisibleToTrueWhenLegacyFileLacksField() throws {
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: legacyJSON)

        #expect(settings.hudDockVisible)
        #expect(settings.hudDockVisibilityByDisplayID.isEmpty)
    }

    @MainActor @Test func hudVisibilityStoreTogglesOnlySpecifiedDisplayAndPersistsThroughSettingsFile() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var seed = PickySettings.defaults(appSupportRoot: root)
        seed.defaultCwd = project.path
        seed.mainAgentCwd = project.path
        seed.worktreeParent = project.path
        try settingsStore.save(seed)

        let displayA: CGDirectDisplayID = 101
        let displayB: CGDirectDisplayID = 202
        let visibility = PickyHUDVisibilityStore(settingsStore: settingsStore)
        #expect(visibility.isVisible(for: displayA))
        #expect(visibility.isVisible(for: displayB))

        visibility.toggle(for: displayA)
        #expect(!visibility.isVisible(for: displayA))
        #expect(visibility.isVisible(for: displayB))
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()
        #expect(settingsStore.load().hudDockVisibilityByDisplayID[String(displayA)] == false)

        visibility.toggle(for: displayB)
        visibility.toggle(for: displayA)
        #expect(visibility.isVisible(for: displayA))
        #expect(!visibility.isVisible(for: displayB))
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()
        #expect(settingsStore.load().hudDockVisibilityByDisplayID == [String(displayB): false])

        let rehydrated = PickyHUDVisibilityStore(settingsStore: settingsStore)
        #expect(rehydrated.isVisible(for: displayA))
        #expect(!rehydrated.isVisible(for: displayB))
    }

    /// The HUD overlay manager syncs panels from the store's change emissions.
    /// `@Published` emits during `willSet`, so the emitted snapshot payload —
    /// not the store property — must already describe the post-change state.
    /// Regression: applying the pre-change state lagged every dock toggle by
    /// one mutation, so toggling display A visibly toggled display B first.
    @MainActor @Test func hudVisibilityChangeEmissionsCarryPostChangeStateForPanelSync() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var seed = PickySettings.defaults(appSupportRoot: root)
        seed.defaultCwd = project.path
        seed.mainAgentCwd = project.path
        seed.worktreeParent = project.path
        try settingsStore.save(seed)

        let store = PickyHUDVisibilityStore(settingsStore: settingsStore)
        let displayA: CGDirectDisplayID = 101
        let displayB: CGDirectDisplayID = 202
        var emissions: [(a: Bool, b: Bool)] = []
        let cancellable = store.$snapshot.sink { snapshot in
            emissions.append((a: snapshot.isVisible(for: displayA), b: snapshot.isVisible(for: displayB)))
        }
        defer { cancellable.cancel() }

        store.toggle(for: displayA)
        store.toggle(for: displayA)
        store.toggle(for: displayB)
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()

        #expect(emissions.map(\.a) == [true, false, true, true])
        #expect(emissions.map(\.b) == [true, true, true, false])
    }

    @Test func hudDockVisibilityTargetPrefersCapturedCompanionDisplayOverCursorDisplay() {
        let companionDisplayID: CGDirectDisplayID = 101
        let cursorDisplayID: CGDirectDisplayID = 202

        #expect(PickyHUDDockVisibilityTarget.resolve(
            companionDisplayID: companionDisplayID,
            cursorDisplayID: cursorDisplayID
        ) == companionDisplayID)
        #expect(PickyHUDDockVisibilityTarget.resolve(
            companionDisplayID: nil,
            cursorDisplayID: cursorDisplayID
        ) == cursorDisplayID)
    }

    @Test func settingsLoadIgnoresRemovedHUDDockMinimizedField() throws {
        let settingsFromMinimizeCapableBuild = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs",
          "hudDockMinimized": {"1": true}
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(PickySettings.self, from: settingsFromMinimizeCapableBuild)
        let reencoded = try JSONEncoder().encode(settings)
        let object = try JSONSerialization.jsonObject(with: reencoded)
        let dictionary = try #require(object as? [String: Any])

        #expect(settings.defaultCwd == "/tmp")
        #expect(dictionary["hudDockMinimized"] == nil)
    }

    @Test func settingsRoundTripPreservesHUDCardSizes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.hudCardSizes = ["display-a": PickyHUDCardSize(width: 520, height: 440)]

        try store.save(settings)

        #expect(store.load().hudCardSizes["display-a"] == PickyHUDCardSize(width: 520, height: 440))
    }

    @Test func settingsRoundTripClampsHUDCardSizes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.hudCardSizes = ["display-a": PickyHUDCardSize(width: 99_999, height: 99_999)]

        try store.save(settings)

        #expect(store.load().hudCardSizes["display-a"] == PickyHUDCardSize(width: 10_000, height: 10_000))
    }

    @Test func settingsRoundTripPreservesOverlayBubblePreferences() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.overlayBubbles = PickyOverlayBubblePreferences(
            showUserSpeechRecognitionBubble: false,
            showPickyResponseBubble: true,
            responseTextSize: .extraLarge
        )
        settings.showOverlayInScreenRecordings = true

        try store.save(settings)

        #expect(store.load().showOverlayInScreenRecordings == true)

        #expect(store.load().overlayBubbles.showUserSpeechRecognitionBubble == false)
        #expect(store.load().overlayBubbles.showPickyResponseBubble == true)
        #expect(store.load().overlayBubbles.responseTextSize == .extraLarge)
    }

    @Test func settingsRoundTripPreservesCursorFollowSpringPreference() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.cursor.enableFollowSpringAnimation = false

        try store.save(settings)

        #expect(store.load().cursor.enableFollowSpringAnimation == false)
    }

    @Test func settingsRoundTripPreservesScreenContextScope() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.screenContextScope = .focusedScreen

        try store.save(settings)

        #expect(store.load().screenContextScope == .focusedScreen)
    }

    @Test func settingsRoundTripPreservesArmedPickleDispatchMode() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.armedPickleDispatchMode = .steer

        try store.save(settings)

        #expect(store.load().armedPickleDispatchMode == .steer)
    }

    @Test func settingsRoundTripPreservesScreenshotQuality() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.screenshotQuality = .double

        try store.save(settings)

        #expect(store.load().screenshotQuality == .double)
        #expect(store.load().screenshotQuality.maximumDimension == 2560)
    }

    @Test func settingsLoadDefaultsAppearanceToDarkWhenLegacyFileLacksField() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Settings", isDirectory: true), withIntermediateDirectories: true)
        let url = root.appendingPathComponent("Settings", isDirectory: true).appendingPathComponent("settings.json")
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """
        try legacyJSON.data(using: .utf8)!.write(to: url)
        let store = PickySettingsStore(url: url)

        #expect(store.load().appearance == .dark)
    }

    @Test func fontScalesClampingRoundsAndBoundsValuesIntoTheSupportedRange() throws {
        #expect(PickyFontScales.clamped(1.0) == 1.0)
        #expect(PickyFontScales.clamped(0.0) == PickyFontScales.minimum)
        #expect(PickyFontScales.clamped(99) == PickyFontScales.maximum)
        // 0.1 step taps should accumulate exactly because clamped() rounds to one decimal.
        var value = 1.0
        for _ in 0..<3 { value = PickyFontScales.clamped(value + 0.1) }
        #expect(value == 1.3)
    }

    @Test func settingsLoadDefaultsFontScalesToOneWhenLegacyFileLacksField() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Settings", isDirectory: true), withIntermediateDirectories: true)
        let url = root.appendingPathComponent("Settings", isDirectory: true).appendingPathComponent("settings.json")
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """
        try legacyJSON.data(using: .utf8)!.write(to: url)
        let store = PickySettingsStore(url: url)

        let loaded = store.load().fontScales
        #expect(loaded.markdownReport == 1.0)
        #expect(loaded.terminal == 1.0)
    }

    @Test func settingsRoundTripPreservesAndClampsFontScales() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.fontScales = PickyFontScales(markdownReport: 1.4, terminal: 1.8, app: 1.2)
        try store.save(settings)

        let reloaded = store.load().fontScales
        #expect(reloaded.markdownReport == 1.4)
        #expect(reloaded.terminal == 1.8)
        #expect(reloaded.app == 1.2)

        // Out-of-range values stored by an older or corrupted client get clamped on load
        // so the UI never starts in a 0.1× or 10× broken state.
        let url = root.appendingPathComponent("Settings", isDirectory: true).appendingPathComponent("settings.json")
        func overwriteStoredFontScale(_ key: String, with value: Double) throws {
            let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
            var json = try #require(object as? [String: Any])
            var scales = try #require(json["fontScales"] as? [String: Any])
            scales[key] = value
            json["fontScales"] = scales
            try JSONSerialization.data(withJSONObject: json).write(to: url)
        }

        try overwriteStoredFontScale("markdownReport", with: 99)
        let clamped = store.load().fontScales
        #expect(clamped.markdownReport == PickyFontScales.maximum)
        #expect(clamped.terminal == 1.8)
        #expect(clamped.app == 1.2)

        // Out-of-range app scale clamps to the narrower 0.9...1.3 band.
        try overwriteStoredFontScale("app", with: 5.0)
        let clampedApp = store.load().fontScales.app
        #expect(clampedApp == PickyFontScales.appMaximum)
    }

    @Test func settingsRoundTripPreservesShellCommandAutoInstallOptOut() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        // Fresh installs start opted-in so the launch-time auto-installer gets
        // one chance to drop the wrapper.
        #expect(settings.shellCommandAutoInstallOptedOut == false)
        settings.shellCommandAutoInstallOptedOut = true
        try store.save(settings)
        #expect(store.load().shellCommandAutoInstallOptedOut == true)

        settings.shellCommandAutoInstallOptedOut = false
        try store.save(settings)
        #expect(store.load().shellCommandAutoInstallOptedOut == false)
    }

    @Test func settingsDecodeTreatsLegacyFileAsAutoInstallOptedIn() throws {
        // Settings files written before the auto-installer existed have no
        // `shellCommandAutoInstallOptedOut` key. They should decode as
        // opted-in (false) so existing users get the same silent install
        // behavior as fresh installs.
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Settings", isDirectory: true), withIntermediateDirectories: true)
        let url = root.appendingPathComponent("Settings", isDirectory: true).appendingPathComponent("settings.json")
        let legacyJSON = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"
        }
        """
        try legacyJSON.data(using: .utf8)!.write(to: url)
        let store = PickySettingsStore(url: url)

        #expect(store.load().shellCommandAutoInstallOptedOut == false)
    }

    @Test func settingsRoundTripPreservesAppearanceMode() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.worktreeParent = project.path
        settings.appearance = .light

        try store.save(settings)
        #expect(store.load().appearance == .light)
    }

    @MainActor @Test func appearanceStoreToggleAndPersistsThroughSettingsFile() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var seed = PickySettings.defaults(appSupportRoot: root)
        seed.defaultCwd = project.path
        seed.worktreeParent = project.path
        try settingsStore.save(seed)

        let appearance = PickyAppearanceStore(settingsStore: settingsStore)
        #expect(appearance.mode == .dark)

        appearance.toggle()
        #expect(appearance.mode == .light)
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()

        let reloaded = settingsStore.load()
        #expect(reloaded.appearance == .light)

        let rehydrated = PickyAppearanceStore(settingsStore: settingsStore)
        #expect(rehydrated.mode == .light)
    }

    @Test func settingsPersistReloadAndRejectInvalidCwd() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let project = root.appendingPathComponent("project", isDirectory: true)
        let worktrees = root.appendingPathComponent("worktrees", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: worktrees, withIntermediateDirectories: true)
        let store = PickySettingsStore(appSupportRoot: root)
        let settings = PickySettings(
            defaultCwd: project.path,
            worktreeParent: worktrees.path,
            preferredToolVisibility: "show tool activity",
            readOnlyInvestigationPreference: true,
            daemonPath: "/tmp/agentd",
            logPath: root.appendingPathComponent("Logs").path
        )

        try store.save(settings)
        #expect(store.load() == settings)

        var invalid = settings
        invalid.defaultCwd = root.appendingPathComponent("missing").path
        #expect(throws: PickySettingsValidationError.invalidDefaultCwd(invalid.defaultCwd)) {
            try store.save(invalid)
        }
    }

    @Test func settingsNormalizeTildePathsBeforePersisting() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-settings-\(UUID().uuidString)", isDirectory: true)
        let store = PickySettingsStore(appSupportRoot: root)
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let settings = PickySettings(
            defaultCwd: "~",
            worktreeParent: "~",
            preferredToolVisibility: "show tool activity",
            readOnlyInvestigationPreference: true,
            daemonPath: "/tmp/agentd",
            logPath: root.appendingPathComponent("Logs").path
        )

        try store.save(settings)

        #expect(store.load().defaultCwd == home)
        #expect(store.load().worktreeParent == home)
    }

    @Test func diffPreviewGroupsFilesAndTruncatesSafely() {
        let diff = """
        diff --git a/Sources/A.swift b/Sources/A.swift
        +aaaaaa
        diff --git a/Sources/B.swift b/Sources/B.swift
        +bbbbbb
        """

        let preview = PickyDiffPreviewBuilder(maxCharactersPerFile: 20).build(from: diff)

        #expect(preview.files.map(\.path) == ["Sources/A.swift", "Sources/B.swift"])
        #expect(preview.files.allSatisfy { $0.isTruncated })
        #expect(preview.files.first?.text.contains("[diff truncated by Picky]") == true)
    }

    @Test func archiveSearchUsesTitleCwdStatusPrAndSummaryWithoutFabrication() {
        let pr = PickyArtifact(id: "pr-1", kind: "pr", title: "PR", path: nil, url: URL(string: "https://github.com/acme/repo/pull/77")!, updatedAt: Date(timeIntervalSince1970: 1))
        let running = session(id: "running", title: "Investigate checkout", status: .running, cwd: "/tmp/shop", summary: "looking", artifacts: [])
        let completed = session(id: "done", title: "Ship fix", status: .completed, cwd: "/tmp/picky", summary: "final answer", artifacts: [pr])
        var archive = PickySessionArchive(active: [running, completed])

        archive.archive(sessionID: "done")

        #expect(archive.active.map(\.id) == ["running"])
        #expect(archive.archived.map(\.id) == ["done"])
        #expect(archive.search("pull/77").map(\.id) == ["done"])
        #expect(archive.search("running").map(\.id) == ["running"])
        #expect(archive.search("made up verification").isEmpty)
    }

    @MainActor
    @Test func viewModelArchivesAndSearchesSessions() async throws {
        let client = FakePolishClient()
        let viewModel = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
        viewModel.start()
        client.emit(.protocolEvent(.fixture(eventJSON: sessionProjectionSnapshotJSON(id: "archive-me", title: "Archive Me", status: "completed", summary: "final summary"))))
        try await waitUntil {
            (viewModel.sessions + viewModel.archivedSessions).contains(where: { $0.id == "archive-me" })
        }

        viewModel.archive(sessionID: "archive-me")

        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["archive-me"])
        #expect(viewModel.searchSessions(query: "final").map(\.id) == ["archive-me"])
    }

    private func session(id: String, title: String, status: PickySessionStatus, cwd: String, summary: String, artifacts: [PickyArtifact]) -> PickyAgentSession {
        PickyAgentSession(
            id: id,
            title: title,
            status: status,
            cwd: cwd,
            createdAt: Date(timeIntervalSince1970: 1),
            updatedAt: Date(timeIntervalSince1970: 2),
            lastSummary: summary,
            logs: [],
            tools: [],
            artifacts: artifacts,
            changedFiles: [],
            pendingExtensionUiRequest: nil
        )
    }
}

private final class FakePolishClient: PickyAgentClient {
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>

    init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { continuation.yield(.connected) }
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt { PickyAgentSubmissionReceipt(sessionID: "unused", message: "unused") }
    func send(_ command: PickyCommandEnvelope) async throws {}
    func disconnect() { continuation.yield(.disconnected) }
    func emit(_ event: PickyClientEvent) { continuation.yield(event) }
}

private func sessionProjectionSnapshotJSON(
    id: String,
    title: String,
    status: String,
    summary: String,
    revision: Int = 1
) -> String {
    """
    {"id":"event-\(id)-\(status)","protocolVersion":"2026-07-23","timestamp":"2026-05-01T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"\(id)","epoch":"settings-polish-test","revision":\(revision),"complete":true,"omittedFields":[],"projection":{"id":"\(id)","title":"\(title)","status":"\(status)","cwd":"/tmp/picky","createdAt":"2026-05-01T00:00:00.000Z","updatedAt":"2026-05-01T00:00:00.000Z","lastSummary":"\(summary)","logs":[],"tools":[],"artifacts":[],"changedFiles":[]}}
    """
}

private extension PickyEventEnvelope {
    static func fixture(eventJSON: String) -> PickyEventEnvelope {
        try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(eventJSON.utf8))
    }
}

@MainActor
private func waitUntil(timeout: TimeInterval = 2, _ predicate: @escaping @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for condition")
}
