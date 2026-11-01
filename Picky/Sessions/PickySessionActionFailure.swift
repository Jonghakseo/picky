//
//  PickySessionActionFailure.swift
//  Picky
//
//  A HUD-started session action that did not happen. Published as a one-shot
//  event (not view-model state) so it never re-renders observers of the session
//  list; the HUD overlay manager turns it into an error toast.
//
//  Only actions the user started from the HUD report here. Remote (phone) and
//  Hub callers surface their own errors, and remote actions must not trigger
//  desktop presentation.
//

import Foundation

enum PickySessionFailedAction: String, Equatable {
    case createPickle
    case rename
    case duplicate
    case rewind
    case undoRewind
    case archiveGroup
    case updateFolderList

    /// Toast title: names the action that failed, not the cause.
    var titleKey: String { "hud.actionFailure.\(rawValue)" }
}

struct PickySessionActionFailure: Identifiable, Equatable {
    let id = UUID()
    let action: PickySessionFailedAction
    /// Localized cause when known, otherwise the underlying error description.
    let reason: String
}
