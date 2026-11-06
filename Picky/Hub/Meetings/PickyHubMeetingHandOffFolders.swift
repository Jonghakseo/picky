//
//  PickyHubMeetingHandOffFolders.swift
//  Picky
//
//  The Pickle folders the hand-off confirmation offers, on the meeting card and in the Hub. Its folder field opens the dock's New
//  menu folder list (`recentPickleFolderPicker`), so the folders and their pin, unpin, and remove controls are the dock's own.
//

import SwiftUI

struct PickyHubMeetingHandOffFolders {
    var pinned: () -> [String]
    var recent: () -> [String]
    var frequent: () -> [String]
    var removeRecent: (String) -> Void
    var forgetFrequent: (String) -> Void
    var pin: (String) -> Void
    var unpin: (String) -> Void
    var reorderPinned: ([String]) -> Void

    static func live(_ sessions: PickySessionListViewModel) -> Self {
        .init(
            pinned: { sessions.pinnedPickleCwds },
            recent: { sessions.recentPickleCwds },
            frequent: { sessions.foldersCoordinator.frequent },
            removeRecent: sessions.removeRecentPickleFolder,
            forgetFrequent: sessions.forgetFrequentPickleFolder,
            pin: sessions.pinPickleFolder,
            unpin: sessions.unpinPickleFolder,
            reorderPinned: sessions.reorderPinnedPickleFolders
        )
    }
}

private struct PickyHubMeetingHandOffFoldersKey: EnvironmentKey {
    static let defaultValue: PickyHubMeetingHandOffFolders? = nil
}

extension EnvironmentValues {
    /// Nil in renders and tests: the confirmation's folder field then opens no list.
    var pickyHubMeetingHandOffFolders: PickyHubMeetingHandOffFolders? {
        get { self[PickyHubMeetingHandOffFoldersKey.self] }
        set { self[PickyHubMeetingHandOffFoldersKey.self] = newValue }
    }
}
