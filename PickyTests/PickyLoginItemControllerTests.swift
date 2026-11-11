//
//  PickyLoginItemControllerTests.swift
//  PickyTests
//
//  Open-at-login: on by default only for a new install, and never turned back
//  on after the user switched it off. A fresh install's default registration
//  waits until the switch is first shown, and stays offered on the Hub until the
//  user has seen or changed it, whether or not any permission is missing.
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class FakeLoginItemService: PickyLoginItemService {
    var status: PickyLoginItemStatus
    var registerCount = 0
    var unregisterCount = 0
    var failure: Error?

    init(status: PickyLoginItemStatus) { self.status = status }

    func register() throws {
        if let failure { throw failure }
        registerCount += 1
        status = .enabled
    }

    func unregister() throws {
        if let failure { throw failure }
        unregisterCount += 1
        status = .disabled
    }
}

@MainActor
struct PickyLoginItemControllerTests {
    private func makeStore() -> PickySettingsStore {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-login-item-\(UUID().uuidString)", isDirectory: true)
        return PickySettingsStore(url: root.appendingPathComponent("Picky/settings.json"))
    }

    private func settle(_ store: PickySettingsStore) async {
        await PickySettingsPersistenceCoordinator.shared(for: store).flush()
    }

    @Test func aNewInstallOpensAtLoginByDefaultAndDoesNotReRegisterAfterTheUserTurnsItOff() async {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)

        let firstLaunch = PickyLoginItemController(service: service, settingsStore: store)
        firstLaunch.applyLaunchPolicy(isFreshInstall: true)
        // Nothing is registered before a Picky window shows the switch.
        #expect(service.registerCount == 0)
        firstLaunch.switchDidAppear()
        #expect(service.registerCount == 1)
        #expect(firstLaunch.isOn)

        // The first-run checklist switch.
        firstLaunch.setOpenAtLogin(false)
        #expect(service.status == .disabled)
        await settle(store)

        // Even if the next launch still looked fresh, the recorded choice wins.
        let nextLaunch = PickyLoginItemController(service: service, settingsStore: store)
        nextLaunch.applyLaunchPolicy(isFreshInstall: true)
        #expect(service.registerCount == 1)
        #expect(!nextLaunch.isOn)
    }

    @Test func turningItOffInSystemSettingsIsRespectedOnLaterLaunches() async {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)
        let firstLaunch = PickyLoginItemController(service: service, settingsStore: store)
        firstLaunch.applyLaunchPolicy(isFreshInstall: true)
        firstLaunch.switchDidAppear()
        await settle(store)

        service.status = .disabled // switched off in System Settings > Login Items
        let later = PickyLoginItemController(service: service, settingsStore: store)
        later.applyLaunchPolicy(isFreshInstall: false)
        later.switchDidAppear()

        #expect(service.registerCount == 1)
        #expect(!later.isOn)
    }

    @Test func anUpgradeKeepsTheLoginItemStateFromTheEarlierBuild() async {
        // Earlier builds registered on every launch; a disabled item means the user turned it off.
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)

        let controller = PickyLoginItemController(service: service, settingsStore: store)
        controller.applyLaunchPolicy(isFreshInstall: false)
        await settle(store)

        #expect(service.registerCount == 0)
        #expect(store.load().loginItemChoiceRecorded)
        // The first-run row is only for the install that registered by default.
        #expect(!controller.needsFirstRunReview)
        #expect(!store.load().loginItemFirstRunReviewPending)
    }

    @Test func aFreshInstallKeepsOfferingTheChoiceAcrossRelaunchesUntilTheUserHasSeenIt() async {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)

        let firstLaunch = PickyLoginItemController(service: service, settingsStore: store)
        firstLaunch.applyLaunchPolicy(isFreshInstall: true)
        #expect(firstLaunch.needsFirstRunReview)
        await settle(store)

        // The app quit before any switch was shown: the default is still owed, not lost.
        #expect(service.registerCount == 0)
        let relaunch = PickyLoginItemController(service: service, settingsStore: store)
        relaunch.applyLaunchPolicy(isFreshInstall: false)
        #expect(relaunch.needsFirstRunReview)
        #expect(service.registerCount == 0)
        relaunch.switchDidAppear()
        relaunch.switchDidAppear()
        #expect(service.registerCount == 1)

        relaunch.acknowledgeFirstRunChoice()
        #expect(!relaunch.needsFirstRunReview)
        await settle(store)

        let laterLaunch = PickyLoginItemController(service: service, settingsStore: store)
        laterLaunch.applyLaunchPolicy(isFreshInstall: false)
        #expect(!laterLaunch.needsFirstRunReview)
        #expect(service.registerCount == 1)
    }

    @Test func turningItOffBeforeTheDefaultWasAppliedNeverRegisters() async {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)
        let controller = PickyLoginItemController(service: service, settingsStore: store)
        controller.applyLaunchPolicy(isFreshInstall: true)

        controller.setOpenAtLogin(false)
        controller.switchDidAppear()
        await settle(store)

        let relaunch = PickyLoginItemController(service: service, settingsStore: store)
        relaunch.applyLaunchPolicy(isFreshInstall: false)
        relaunch.switchDidAppear()
        #expect(service.registerCount == 0)
        #expect(!relaunch.isOn)
    }

    @Test func switchingTheLoginItemEndsTheFirstRunReview() async {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)
        let controller = PickyLoginItemController(service: service, settingsStore: store)
        controller.applyLaunchPolicy(isFreshInstall: true)

        controller.setOpenAtLogin(false)
        await settle(store)

        #expect(!controller.needsFirstRunReview)
        #expect(!PickyLoginItemController(service: service, settingsStore: store).needsFirstRunReview)
    }

    @Test func theChoiceShowsOnThePermissionChecklistOrAloneButNotOnceAcknowledged() {
        // Permissions missing: the checklist hosts it, as before.
        #expect(PickyLoginItemChoicePlacement.resolve(permissionsGranted: false, firstRunReviewPending: true) == .setupChecklist)
        #expect(PickyLoginItemChoicePlacement.resolve(permissionsGranted: false, firstRunReviewPending: false) == .setupChecklist)
        // Reinstall with surviving permissions: still offered on its own.
        #expect(PickyLoginItemChoicePlacement.resolve(permissionsGranted: true, firstRunReviewPending: true) == .standalone)
        #expect(PickyLoginItemChoicePlacement.resolve(permissionsGranted: true, firstRunReviewPending: false) == .hidden)
    }

    @Test func settingsFromEarlierBuildsDoNotPretendAFirstRunReviewIsPending() throws {
        let legacy = Data(#"{"loginItemChoiceRecorded": true}"#.utf8)
        let decoded = try JSONDecoder().decode(PickySettings.self, from: legacy)
        #expect(decoded.loginItemChoiceRecorded)
        #expect(!decoded.loginItemFirstRunReviewPending)
    }

    @Test func aFailedChangeIsShownAndTheSwitchKeepsMacOSState() {
        struct Denied: LocalizedError { var errorDescription: String? { "Operation not permitted" } }
        let service = FakeLoginItemService(status: .enabled)
        let controller = PickyLoginItemController(service: service, settingsStore: makeStore())
        service.failure = Denied()

        controller.setOpenAtLogin(false)

        #expect(controller.isOn)
        #expect(controller.lastError == "Operation not permitted")
    }
}
