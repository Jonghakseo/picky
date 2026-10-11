//
//  PickyLoginItemControllerTests.swift
//  PickyTests
//
//  Open-at-login: on by default only for a new install, and never turned back
//  on after the user switched it off.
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

    @Test func aNewInstallOpensAtLoginByDefaultAndDoesNotReRegisterAfterTheUserTurnsItOff() {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)

        let firstLaunch = PickyLoginItemController(service: service, settingsStore: store)
        firstLaunch.applyLaunchPolicy(isFreshInstall: true)
        #expect(service.registerCount == 1)
        #expect(firstLaunch.isOn)

        // The first-run checklist switch.
        firstLaunch.setOpenAtLogin(false)
        #expect(service.status == .disabled)

        // Even if the next launch still looked fresh, the recorded choice wins.
        let nextLaunch = PickyLoginItemController(service: service, settingsStore: store)
        nextLaunch.applyLaunchPolicy(isFreshInstall: true)
        #expect(service.registerCount == 1)
        #expect(!nextLaunch.isOn)
    }

    @Test func turningItOffInSystemSettingsIsRespectedOnLaterLaunches() {
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)
        PickyLoginItemController(service: service, settingsStore: store).applyLaunchPolicy(isFreshInstall: true)

        service.status = .disabled // switched off in System Settings > Login Items
        let later = PickyLoginItemController(service: service, settingsStore: store)
        later.applyLaunchPolicy(isFreshInstall: false)

        #expect(service.registerCount == 1)
        #expect(!later.isOn)
    }

    @Test func anUpgradeKeepsTheLoginItemStateFromTheEarlierBuild() {
        // Earlier builds registered on every launch; a disabled item means the user turned it off.
        let store = makeStore()
        let service = FakeLoginItemService(status: .disabled)

        PickyLoginItemController(service: service, settingsStore: store).applyLaunchPolicy(isFreshInstall: false)

        #expect(service.registerCount == 0)
        #expect(store.load().loginItemChoiceRecorded)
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
