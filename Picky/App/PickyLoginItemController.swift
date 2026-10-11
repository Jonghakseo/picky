//
//  PickyLoginItemController.swift
//  Picky
//
//  "Open at login" for Picky. macOS (`SMAppService.mainApp`) owns whether the
//  login item is on; Picky only remembers that the choice was made, so it never
//  turns the item back on after the user switched it off anywhere, including
//  System Settings > General > Login Items.
//

import Combine
import Foundation
import ServiceManagement

enum PickyLoginItemStatus: Equatable {
    case enabled
    /// Registered, but the user must allow it in System Settings > Login Items.
    case requiresApproval
    case disabled
}

@MainActor
protocol PickyLoginItemService: AnyObject {
    var status: PickyLoginItemStatus { get }
    func register() throws
    func unregister() throws
}

@MainActor
final class PickyMainAppLoginItemService: PickyLoginItemService {
    var status: PickyLoginItemStatus {
        switch SMAppService.mainApp.status {
        case .enabled: .enabled
        case .requiresApproval: .requiresApproval
        case .notRegistered, .notFound: .disabled
        @unknown default: .disabled
        }
    }

    func register() throws { try SMAppService.mainApp.register() }
    func unregister() throws { try SMAppService.mainApp.unregister() }
}

enum PickyLoginItemLaunchPolicy {
    enum Action: Equatable {
        /// First launch of a new install: open at login is on by default, and the
        /// first-run checklist shows the switch so the user can turn it off.
        case registerByDefault
        /// Leave macOS's current state alone.
        case keepCurrentState
    }

    /// Runs once per install. `isFreshInstall` is false for upgrades from builds
    /// that registered on every launch: their current state already reflects the
    /// user's choice (on, or switched off in System Settings) and is kept as is.
    static func action(choiceRecorded: Bool, isFreshInstall: Bool) -> Action {
        guard !choiceRecorded, isFreshInstall else { return .keepCurrentState }
        return .registerByDefault
    }
}

@MainActor
final class PickyLoginItemController: ObservableObject {
    @Published private(set) var status: PickyLoginItemStatus
    @Published private(set) var lastError: String?

    private let service: PickyLoginItemService
    private let settingsStore: PickySettingsStore

    /// `service` defaults to `SMAppService.mainApp`; tests pass a fake.
    init(service: PickyLoginItemService? = nil, settingsStore: PickySettingsStore) {
        let service = service ?? PickyMainAppLoginItemService()
        self.service = service
        self.settingsStore = settingsStore
        self.status = service.status
    }

    var isOn: Bool { status != .disabled }

    /// Call once at launch. Records the choice so later launches never register again.
    func applyLaunchPolicy(isFreshInstall: Bool) {
        let settings = settingsStore.load()
        let action = PickyLoginItemLaunchPolicy.action(
            choiceRecorded: settings.loginItemChoiceRecorded,
            isFreshInstall: isFreshInstall
        )
        if action == .registerByDefault {
            do {
                try service.register()
            } catch {
                print("⚠️ Picky: Failed to register as login item: \(error)")
            }
        }
        if !settings.loginItemChoiceRecorded { recordChoice() }
        refresh()
    }

    /// The user's explicit choice from the first-run checklist or Hub settings.
    func setOpenAtLogin(_ isOn: Bool) {
        do {
            if isOn { try service.register() } else { try service.unregister() }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
        recordChoice()
        refresh()
    }

    /// Re-reads macOS's state, for example after the user returns from System Settings.
    func refresh() {
        let current = service.status
        if current != status { status = current }
    }

    func openSystemLoginItems() {
        SMAppService.openSystemSettingsLoginItems()
    }

    private func recordChoice() {
        var settings = settingsStore.load()
        guard !settings.loginItemChoiceRecorded else { return }
        settings.loginItemChoiceRecorded = true
        try? settingsStore.save(settings)
    }
}
