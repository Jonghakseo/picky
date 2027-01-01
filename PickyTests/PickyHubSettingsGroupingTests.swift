//
//  PickyHubSettingsGroupingTests.swift
//  PickyTests
//

import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHubSettingsGroupingTests {
    @Test func keepsSettingsGroupsInMockupOrder() {
        #expect(PickyHubSettingsGroup.allCases == [
            .general,
            .agents,
            .voice,
            .overlay,
            .workspace,
            .privacy,
            .advanced,
        ])
    }

    @Test(arguments: [
        (CompanionPanelSettingsRoute.general, PickyHubSettingsGroup.general),
        (.oauth, .agents),
        (.mainAgent, .agents),
        (.voice, .voice),
        (.shortcuts, .voice),
        (.dispatch, .voice),
        (.overlayAndNotifications, .overlay),
        (.screenCapture, .overlay),
        (.pickle, .workspace),
        (.builtinTools, .advanced),
        (.piRuntime, .advanced),
    ])
    func mapsLegacySettingsRoutesToTheirHubGroups(
        route: CompanionPanelSettingsRoute,
        expectedGroup: PickyHubSettingsGroup
    ) {
        #expect(PickyHubSettingsGroup.hosting(route) == expectedGroup)
    }

    @Test func routesSettingsDeepLinksToTheMappedGroup() {
        let navigator = PickyHubNavigator()

        navigator.apply(deepLink: PickyDeepLink(tab: .settings, settingsRoute: .voice))

        #expect(navigator.selectedPage == .settings)
        #expect(navigator.pendingSettingsGroup == .voice)
    }

    @Test func legacyLeafLinksReachTheRenderedGroupAnchorAndDisclosure() throws {
        let navigator = PickyHubNavigator()
        var renderedState = PickyHubSettingsNavigationState()

        let toolsURL = try #require(URL(string: "picky://settings/tools"))
        let toolsLink = try #require(PickyDeepLink(url: toolsURL))
        navigator.apply(deepLink: toolsLink)
        let firstToolsRequest = try #require(navigator.consumePendingSettingsNavigation())
        #expect(firstToolsRequest.group == .advanced)
        #expect(firstToolsRequest.leaf == .builtinTools)
        #expect(
            renderedState.apply(firstToolsRequest)
                == PickyHubSettingsLeaf.builtinTools.scrollTargetID
        )
        #expect(renderedState.isExpanded(.builtinTools))

        navigator.apply(deepLink: toolsLink)
        let repeatedToolsRequest = try #require(navigator.consumePendingSettingsNavigation())
        #expect(repeatedToolsRequest.id != firstToolsRequest.id)
        #expect(
            renderedState.apply(repeatedToolsRequest)
                == PickyHubSettingsLeaf.builtinTools.scrollTargetID
        )
        #expect(renderedState.isExpanded(.builtinTools))

        let notificationURL = try #require(URL(string: "picky://settings/notification"))
        let notificationLink = try #require(PickyDeepLink(url: notificationURL))
        navigator.apply(deepLink: notificationLink)
        let notificationRequest = try #require(navigator.consumePendingSettingsNavigation())
        #expect(notificationRequest.group == .privacy)
        #expect(notificationRequest.leaf == .notifications)
        #expect(
            renderedState.apply(notificationRequest)
                == PickyHubSettingsLeaf.notifications.scrollTargetID
        )

        let cursorURL = try #require(URL(string: "picky://settings/cursorBubbles"))
        let cursorLink = try #require(PickyDeepLink(url: cursorURL))
        navigator.apply(deepLink: cursorLink)
        let cursorRequest = try #require(navigator.consumePendingSettingsNavigation())
        #expect(cursorRequest.group == .overlay)
        #expect(cursorRequest.leaf == .cursorBubbles)
        #expect(
            renderedState.apply(cursorRequest)
                == PickyHubSettingsLeaf.cursorBubbles.scrollTargetID
        )
    }

    @Test(arguments: [PickyHubSettingsLeaf.meetingTranscriber, .meetingHelpers])
    func theMeetingsPageButtonsReachTheirMeetingCardInTheVoiceGroup(_ leaf: PickyHubSettingsLeaf) throws {
        let navigator = PickyHubNavigator()
        navigator.showSettings(group: leaf.group, leaf: leaf)

        #expect(navigator.selectedPage == .settings)
        let request = try #require(navigator.consumePendingSettingsNavigation())
        // The meeting cards sit with the voice controls, so the leaf's group is the one that hosts the voice route.
        #expect(request.group == PickyHubSettingsGroup.hosting(.voice))
        var renderedState = PickyHubSettingsNavigationState()
        #expect(renderedState.apply(request) == leaf.scrollTargetID)
        // Its anchor is its own: no other leaf and no group scrolls to the same place.
        let all: [PickyHubSettingsLeaf] = [.cursorBubbles, .notifications, .builtinTools, .mainAgentName, .meetingTranscriber, .meetingHelpers, .taskModels]
        #expect(!all.filter { $0 != leaf }.map(\.scrollTargetID).contains(leaf.scrollTargetID))
        #expect(!PickyHubSettingsGroup.allCases.map(\.id).contains(leaf.scrollTargetID))
    }

    @Test func ungrantedBrowserPermissionDispatchesToTheScreenContentOwner() throws {
        let action = PickyHubPermissionAction.resolve(target: .browserContent, isGranted: false)
        #expect(action == .requestScreenContent)
        #expect(action.buttonTitleKey == "hub.settings.permission.request")
        #expect(action.detailKey == "hub.settings.permission.request.detail")

        var openedSettingsURLs: [URL] = []
        var screenContentRequests = 0
        action.perform(
            openSystemSettings: { openedSettingsURLs.append($0) },
            requestScreenContent: { screenContentRequests += 1 },
            guide: { _ in Issue.record("Only dragged permissions are guided") }
        )
        #expect(openedSettingsURLs.isEmpty)
        #expect(screenContentRequests == 1)

        let microphoneAction = PickyHubPermissionAction.resolve(
            target: .microphone,
            isGranted: false
        )
        #expect(microphoneAction.buttonTitleKey == "hub.settings.permission.required")
        #expect(microphoneAction.detailKey == "hub.settings.permission.detail")
        microphoneAction.perform(
            openSystemSettings: { openedSettingsURLs.append($0) },
            requestScreenContent: { screenContentRequests += 1 },
            guide: { _ in Issue.record("Only dragged permissions are guided") }
        )
        let microphoneURL = try #require(
            URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        )
        #expect(openedSettingsURLs == [microphoneURL])
        #expect(screenContentRequests == 1)
    }

    @Test func screenContentGrantPublishedByItsOwnerUpdatesTheHubPermissionState() {
        var persistedScreenContent = false
        var probes = PickyPermissionMonitor.Probes()
        probes.accessibility = { true }
        probes.screenRecording = { true }
        probes.microphone = { true }
        probes.persistedScreenContent = { persistedScreenContent }
        probes.persistScreenContent = { persistedScreenContent = true }
        let monitor = PickyPermissionMonitor(probes: probes)
        monitor.refresh()
        #expect(!monitor.hasScreenContent)

        let action = PickyHubPermissionAction.resolve(
            target: .browserContent,
            isGranted: monitor.hasScreenContent
        )
        action.perform(
            openSystemSettings: { _ in
                Issue.record("Browser content must not use a generic settings URL while ungranted")
            },
            requestScreenContent: { monitor.markScreenContentGranted() },
            guide: { _ in Issue.record("Screen content is not guided") }
        )

        #expect(monitor.hasScreenContent)
        #expect(monitor.allGranted)
        #expect(persistedScreenContent)
    }

    @Test func statisticsResetOnlyBecomesSuccessfulAfterALoadedResponse() {
        #expect(PickyHubStatisticsResetState.completed(with: .loaded(.empty)) == .success)
        #expect(PickyHubStatisticsResetState.completed(with: .failed("daemon unavailable")) == .failed("daemon unavailable"))
        #expect(PickyHubStatisticsResetState.completed(with: .loading) != .success)
    }

    @Test func hubFontControlsPersistUsingTheSettingsViewModelAndLeaveTheHostsFolderCopyAlone() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-hub-settings-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let project = root.appendingPathComponent("project", isDirectory: true)
        let pinned = root.appendingPathComponent("pinned", isDirectory: true)
        let recent = root.appendingPathComponent("recent", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: pinned, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: recent, withIntermediateDirectories: true)

        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        settings.defaultCwd = project.path
        settings.mainAgentCwd = project.path
        settings.worktreeParent = project.path
        // The folder lists belong to the Host; this is its mirror in settings.json.
        settings.pinnedPickleCwds = [pinned.path]
        settings.recentPickleCwds = [recent.path]
        try store.save(settings)

        let viewModel = PickySettingsViewModel(store: store)
        PickyHubSettingsControlMutation.setFontScale(.report, to: 1.4, in: &viewModel.settings)
        PickyHubSettingsControlMutation.setFontScale(.terminal, to: 1.8, in: &viewModel.settings)

        #expect(await viewModel.saveDurably())

        let saved = store.load()
        #expect(saved.fontScales.markdownReport == 1.4)
        #expect(saved.fontScales.terminal == 1.8)
        #expect(saved.pinnedPickleCwds == [pinned.path])
        #expect(saved.recentPickleCwds == [recent.path])
    }

    @Test func mountedHubRoutesInitializeAndObserveOnlyTheirOwnedSettings() {
        let hubRoutes: [CompanionPanelSettingsRoute] = [
            .general,
            .oauth,
            .mainAgent,
            .builtinTools,
            .voice,
            .shortcuts,
            .overlayAndNotifications,
            .pickle,
            .screenCapture,
            .dispatch,
            .piRuntime
        ]

        for route in hubRoutes {
            #expect(
                CompanionPanelSettingsOwnership.owns(
                    .ttsEnabled,
                    on: route,
                    presentation: .embedded
                ) == (route == .voice)
            )
            #expect(
                CompanionPanelSettingsOwnership.owns(
                    .disabledBuiltinTools,
                    on: route,
                    presentation: .embedded
                ) == (route == .builtinTools)
            )
            #expect(
                CompanionPanelSettingsOwnership.owns(
                    .cursor,
                    on: route,
                    presentation: .embedded
                ) == (route == .overlayAndNotifications)
            )
        }
        #expect(!CompanionPanelSettingsOwnership.owns(
            .notifications,
            on: .overlayAndNotifications,
            presentation: .embeddedOverlayControls
        ))
        #expect(CompanionPanelSettingsOwnership.owns(
            .notifications,
            on: .overlayAndNotifications,
            presentation: .embedded
        ))
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .voice) == [.voice])
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .oauth) == [.oauth])
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .mainAgent) == [.mainAgent])
        // The Pi paths are mounted apart from the main agent card, so neither
        // mount may fold the other's stale draft back into settings.
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .piRuntime) == [.piRuntime])
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .screenCapture).isEmpty)
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .dispatch).isEmpty)
        #expect(CompanionPanelSettingsOwnership.draftOwners(for: .pickle) == [.pickle])
    }

    @Test func newerVoiceEditIsNotOverwrittenByAnEarlierSaveCompletion() {
        #expect(CompanionVoiceDraftSyncPolicy.shouldSynchronize(
            completedRevision: 4,
            currentRevision: 4
        ))
        #expect(!CompanionVoiceDraftSyncPolicy.shouldSynchronize(
            completedRevision: 4,
            currentRevision: 5
        ))
    }
}
