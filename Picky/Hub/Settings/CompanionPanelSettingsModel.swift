//
//  CompanionPanelSettingsModel.swift
//  Picky
//
//  Navigation sections/routes, grouping, and save-status models backing the
//  companion panel settings surface.
//

import SwiftUI

/// Controls whether a route is rendered as the original navigable panel page
/// or as content owned by another settings shell (the Hub).
enum CompanionPanelSettingsPresentation: Equatable {
    case embedded
    /// Hub's Privacy group owns notification preferences, while its Overlay
    /// group owns the cursor and bubble controls from the legacy combined route.
    case embeddedOverlayControls

    var includesOverlayNotificationControls: Bool { self != .embeddedOverlayControls }
}

enum CompanionPanelSettingsSection: CaseIterable, Hashable {
    case general
    case oauth
    case mainAgent
    case pickle
    case overlayAndNotifications
    case voice
    case shortcuts
    case builtinTools
    case screenCapture
    case dispatch
    case piRuntime
}

/// A settings route owns only the draft state and autosave observations needed
/// to render its controls. Hub keeps several routes mounted at once, so this
/// policy prevents an inactive route's stale private draft from being folded
/// into the shared settings view model.
enum CompanionPanelSettingsDraftOwner: Hashable {
    case mainAgent
    case piRuntime
    case oauth
    case pickle
    case voice
}

enum CompanionPanelSettingsObservedSetting: Hashable {
    case notifications
    case cursor
    case overlayBubbles
    case overlayInScreenRecordings
    case ttsEnabled
    case disabledBuiltinTools
}

enum CompanionPanelSettingsOwnership {
    static func draftOwners(for route: CompanionPanelSettingsRoute) -> Set<CompanionPanelSettingsDraftOwner> {
        switch route {
        case .mainAgent:
            [.mainAgent]
        case .oauth:
            [.oauth]
        case .pickle:
            [.pickle]
        case .voice:
            [.voice]
        case .piRuntime:
            [.piRuntime]
        case .index, .general, .overlayAndNotifications, .shortcuts, .builtinTools, .screenCapture, .dispatch:
            []
        }
    }

    static func owns(
        _ observedSetting: CompanionPanelSettingsObservedSetting,
        on route: CompanionPanelSettingsRoute,
        presentation: CompanionPanelSettingsPresentation
    ) -> Bool {
        switch observedSetting {
        case .notifications:
            route == .overlayAndNotifications && presentation.includesOverlayNotificationControls
        case .cursor, .overlayBubbles, .overlayInScreenRecordings:
            route == .overlayAndNotifications
        case .ttsEnabled:
            route == .voice
        case .disabledBuiltinTools:
            route == .builtinTools
        }
    }
}

enum CompanionVoiceDraftSyncPolicy {
    static func shouldSynchronize(completedRevision: Int, currentRevision: Int) -> Bool {
        completedRevision == currentRevision
    }
}

/// One mountable part of Settings. `picky://settings/<path>` links name the
/// older routes; Hub mounts each route in the group that hosts its controls.
enum CompanionPanelSettingsRoute: Hashable {
    case index
    case general
    case oauth
    case mainAgent
    case pickle
    /// Combined page that used to live as two separate routes (`.cursorBubbles`
    /// and `.notification`). Old `picky://` URLs still resolve here through
    /// `PickyDeepLink.fromDeepLinkPath` aliases.
    case overlayAndNotifications
    case voice
    case shortcuts
    case builtinTools
    /// Hub-only parts of the former main-agent page, mounted in the group
    /// they belong to. No `picky://` path names them.
    case screenCapture
    case dispatch
    case piRuntime

    var section: CompanionPanelSettingsSection? {
        switch self {
        case .index: nil
        case .general: .general
        case .oauth: .oauth
        case .mainAgent: .mainAgent
        case .pickle: .pickle
        case .overlayAndNotifications: .overlayAndNotifications
        case .voice: .voice
        case .shortcuts: .shortcuts
        case .builtinTools: .builtinTools
        case .screenCapture: .screenCapture
        case .dispatch: .dispatch
        case .piRuntime: .piRuntime
        }
    }
}

enum CompanionPanelSettingsSaveStatus: Equatable {
    case idle
    case saved
    case dirty
}

struct CompanionPanelSettingsSaveStatuses: Equatable {
    private var statuses: [CompanionPanelSettingsSection: CompanionPanelSettingsSaveStatus] = [:]

    subscript(_ section: CompanionPanelSettingsSection) -> CompanionPanelSettingsSaveStatus {
        statuses[section] ?? .idle
    }

    mutating func markSaved(_ section: CompanionPanelSettingsSection) {
        set(.saved, for: section)
    }

    mutating func markDirty(_ section: CompanionPanelSettingsSection) {
        set(.dirty, for: section)
    }

    mutating func clear(_ section: CompanionPanelSettingsSection) {
        set(.idle, for: section)
    }

    mutating func clearSaved(_ section: CompanionPanelSettingsSection) {
        if self[section] == .saved { clear(section) }
    }

    private mutating func set(_ status: CompanionPanelSettingsSaveStatus, for section: CompanionPanelSettingsSection) {
        if status == .idle {
            statuses.removeValue(forKey: section)
        } else {
            statuses[section] = status
        }
    }
}
