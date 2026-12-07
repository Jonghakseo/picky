//
//  PickySessionViewModelDependencies.swift
//  Picky
//
//  Facade-facing value types and adapters used by PickySessionListViewModel.
//  Stateful session orchestration remains owned by the view model.
//

import AppKit
import Combine
import Foundation

protocol PickyNotificationDelivering: AnyObject {
    func deliver(title: String, body: String, identifier: String)
}

enum PickyHUDSessionCardRequestAction: Equatable {
    case open
    case close
}

struct PickyHUDOpenSessionRequest: Equatable {
    let id: UUID
    let sessionID: String
    /// When set, only the HUD panel on this display should update the card.
    /// `nil` keeps the legacy behavior of updating every display.
    let targetDisplayID: CGDirectDisplayID?
    let action: PickyHUDSessionCardRequestAction

    init(
        id: UUID = UUID(),
        sessionID: String,
        targetDisplayID: CGDirectDisplayID?,
        action: PickyHUDSessionCardRequestAction = .open
    ) {
        self.id = id
        self.sessionID = sessionID
        self.targetDisplayID = targetDisplayID
        self.action = action
    }
}

enum PickyAutocompleteClientEvent: Equatable {
    case reconnected
    case resourcesReloaded(sessionID: String)
    /// A plugin reload changed commands for every session; each mounted composer re-requests its own.
    case pluginsReloaded
    case capabilities(PickyAutocompleteCapabilitiesSnapshot)
    /// The daemon refused an autocomplete query or apply for an older generation (`stale_autocomplete_generation`):
    /// the Pi session was rebound, by `/new` for one, without the composer hearing of it. The composer that sent
    /// `commandID` fetches the current capabilities and asks again.
    case generationStale(commandID: String)
    case suggestions(PickyAutocompleteSuggestionsSnapshot)
    case completion(PickyAutocompleteCompletionApplied)
}

enum PickySessionListViewModelError: LocalizedError, Equatable {
    case emptyFollowUp
    case noSessionSelected
    case archivedSession
    case missingReport
    case missingPiSessionFile

    var errorDescription: String? {
        switch self {
        case .emptyFollowUp: "Steer message cannot be empty"
        case .noSessionSelected: "No session selected for steering"
        case .archivedSession: "Cannot steer an archived Pickle session"
        case .missingReport: "Report is not available yet"
        case .missingPiSessionFile: "Pi session file is not available yet"
        }
    }
}

protocol PickyClipboardWriting {
    func copy(_ text: String)
}

struct PickyPasteboardClipboardWriter: PickyClipboardWriting {
    func copy(_ text: String) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
    }
}

/// The dock layout as `settings.json` holds it. The Host keeps the layout now (docs/multi-platform-plan.md step 2e); this
/// copy is read once at launch to show what the user had until the Host holds a layout, and to hand it over. Every Host
/// snapshot is written back to it, so it stays what the user last saw, but nothing reads it again after the seed.
struct PickyDockLayoutCopy: Equatable {
    var layout: PickyDockLayout
    /// The list dock's one-time "expand every group" migration is still owed. The Host applies it with the seed.
    var needsExpandMigration: Bool
}

@MainActor
protocol PickyDockLayoutStoring {
    func loadCopy() -> PickyDockLayoutCopy
    /// Write-only: keeps the copy in step with the Host's layout.
    func mirror(_ layout: PickyDockLayout)
    /// The Host took the migration with the seed.
    func markExpandMigrationDone()
}

@MainActor
struct PickyNoopDockLayoutStore: PickyDockLayoutStoring {
    nonisolated init() {}

    func loadCopy() -> PickyDockLayoutCopy { PickyDockLayoutCopy(layout: .empty, needsExpandMigration: false) }
    func mirror(_ layout: PickyDockLayout) {}
    func markExpandMigrationDone() {}
}

@MainActor
struct PickySettingsDockLayoutStore: PickyDockLayoutStoring {
    var settingsStore: PickySettingsStore = PickySettingsStore()

    private var persistence: PickySettingsPersistenceCoordinator {
        .shared(for: settingsStore)
    }

    func loadCopy() -> PickyDockLayoutCopy {
        let settings = settingsStore.load()
        return PickyDockLayoutCopy(layout: settings.dockLayout, needsExpandMigration: !settings.hudDockGroupsExpandedForListDock)
    }

    func mirror(_ layout: PickyDockLayout) {
        persistence.enqueue(
            mutation: { $0.dockLayout = layout },
            completion: { result in
                if case .failure(let error) = result { pickySessionLog("dock layout mirror failed: \(error)") }
            }
        )
    }

    func markExpandMigrationDone() {
        persistence.enqueue(
            mutation: { $0.hudDockGroupsExpandedForListDock = true },
            completion: { result in
                if case .failure(let error) = result { pickySessionLog("dock group expansion flag failed: \(error)") }
            }
        )
    }
}

