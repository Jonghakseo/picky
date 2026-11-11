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
        /// First launch of a new install: open at login is on by default. The
        /// registration itself waits until the switch is first shown, so macOS's
        /// "Login Item Added" notice never arrives before any Picky window.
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

/// Where the first-run "open at login" choice shows on the Hub dashboard.
enum PickyLoginItemChoicePlacement: Equatable {
    /// Inside the setup checklist, next to the missing permissions.
    case setupChecklist
    /// Its own card, for a fresh install whose permissions are already granted
    /// (a reinstall keeps the macOS permission grants but not Picky's settings).
    case standalone
    case hidden

    /// Missing permissions keep the switch in the checklist as before. With every
    /// permission granted, the default registration still needs to be shown once.
    static func resolve(permissionsGranted: Bool, firstRunReviewPending: Bool) -> Self {
        if !permissionsGranted { return .setupChecklist }
        return firstRunReviewPending ? .standalone : .hidden
    }
}

@MainActor
final class PickyLoginItemController: ObservableObject {
    @Published private(set) var status: PickyLoginItemStatus
    @Published private(set) var lastError: String?
    /// True while a default registration on a fresh install has not been seen or
    /// changed by the user yet.
    @Published private(set) var needsFirstRunReview: Bool

    /// A fresh install's default registration that has not happened yet.
    private var defaultRegistrationPending: Bool

    private let service: PickyLoginItemService
    private let settingsStore: PickySettingsStore
    private let persistence: PickySettingsPersistenceCoordinator

    /// `service` defaults to `SMAppService.mainApp`; tests pass a fake.
    init(
        service: PickyLoginItemService? = nil,
        settingsStore: PickySettingsStore,
        persistence: PickySettingsPersistenceCoordinator? = nil
    ) {
        let service = service ?? PickyMainAppLoginItemService()
        self.service = service
        self.settingsStore = settingsStore
        self.persistence = persistence ?? .shared(for: settingsStore)
        self.status = service.status
        let settings = settingsStore.load()
        self.needsFirstRunReview = settings.loginItemFirstRunReviewPending
        self.defaultRegistrationPending = settings.loginItemDefaultRegistrationPending
    }

    var isOn: Bool { status != .disabled }

    /// Call once at launch. Records the choice so later launches never decide again.
    /// A fresh install only notes that the default is owed; `switchDidAppear` pays it.
    func applyLaunchPolicy(isFreshInstall: Bool) {
        let settings = settingsStore.load()
        let action = PickyLoginItemLaunchPolicy.action(
            choiceRecorded: settings.loginItemChoiceRecorded,
            isFreshInstall: isFreshInstall
        )
        if action == .registerByDefault {
            needsFirstRunReview = true
            defaultRegistrationPending = true
        }
        if !settings.loginItemChoiceRecorded { recordChoice(byDefault: action == .registerByDefault) }
        refresh()
    }

    /// Every view that shows the open-at-login switch calls this when it appears. The first
    /// time on a fresh install, it registers the default, so the switch reads "on" and
    /// macOS's notice arrives beside the control that turns it off. A user who never reaches
    /// a switch is never registered; the owed default survives relaunches until then.
    func switchDidAppear() {
        if defaultRegistrationPending {
            defaultRegistrationPending = false
            persistence.enqueue { $0.loginItemDefaultRegistrationPending = false }
            do {
                try service.register()
            } catch {
                print("⚠️ Picky: Failed to register as login item: \(error)")
            }
        }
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
        // An explicit choice replaces a default that was still owed.
        if defaultRegistrationPending {
            defaultRegistrationPending = false
            persistence.enqueue { $0.loginItemDefaultRegistrationPending = false }
        }
        recordChoice(byDefault: false)
        acknowledgeFirstRunChoice()
        refresh()
    }

    /// The first-run row has been shown, or the user acted on it: stop offering it.
    func acknowledgeFirstRunChoice() {
        guard needsFirstRunReview else { return }
        needsFirstRunReview = false
        persistence.enqueue { $0.loginItemFirstRunReviewPending = false }
    }

    /// Re-reads macOS's state, for example after the user returns from System Settings.
    func refresh() {
        let current = service.status
        if current != status { status = current }
    }

    func openSystemLoginItems() {
        SMAppService.openSystemSettingsLoginItems()
    }

    /// Goes through the shared settings writer so it is ordered with other writes;
    /// the coordinator logs a failed write instead of dropping it silently.
    private func recordChoice(byDefault: Bool) {
        persistence.enqueue { settings in
            guard !settings.loginItemChoiceRecorded else { return }
            settings.loginItemChoiceRecorded = true
            settings.loginItemFirstRunReviewPending = byDefault
            settings.loginItemDefaultRegistrationPending = byDefault
        }
    }
}
