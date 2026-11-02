//
//  PickyHUDOverlayManager+GithubUnlink.swift
//  Picky
//
//  "PR과의 연결 끊기" reaches the Host at once; the HUD shows the same undo toast an archive gets, and its button links the pull
//  request to the Pickle again (docs/github-connector-plan.md 5.1).
//

import AppKit
import Combine

extension PickyHUDOverlayManager {
    /// The toast appears on the display under the pointer, where the popover's button was pressed.
    func subscribeToGithubUnlinks(_ store: PickyGithubPullRequestStore?) -> AnyCancellable? {
        store?.unlinkNotices
            .receive(on: DispatchQueue.main)
            .sink { [weak self] notice in
                let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
                guard let self, let displayID = screen?.pickyDisplayID else { return }
                self.showArchiveUndoToast(
                    displayID: displayID,
                    sessionID: notice.sessionID,
                    title: "#\(notice.number)",
                    kind: .githubUnlink(repo: notice.repo, number: notice.number)
                )
            }
    }
}
