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
    /// The toasts appear on the display under the pointer, where the popover's button (or the toast's own) was pressed.
    func subscribeToGithubUnlinks(_ store: PickyGithubPullRequestStore?) -> AnyCancellable? {
        guard let store else { return nil }
        let unlinks = store.unlinkNotices
            .receive(on: DispatchQueue.main)
            .sink { [weak self] notice in
                self?.showGithubToast(sessionID: notice.sessionID, title: "#\(notice.number)", kind: .githubUnlink(repo: notice.repo, number: notice.number))
            }
        // The undo was refused: the same toast comes back in error tone with the Host's reason.
        let failures = store.relinkFailureNotices
            .receive(on: DispatchQueue.main)
            .sink { [weak self] notice in
                self?.showGithubToast(sessionID: notice.sessionID, title: "#\(notice.number)", kind: .githubRelinkFailed(number: notice.number, reason: notice.reason))
            }
        return AnyCancellable {
            unlinks.cancel()
            failures.cancel()
        }
    }

    private func showGithubToast(sessionID: String, title: String, kind: PickyHUDArchiveUndoToast.Kind) {
        let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        guard let displayID = screen?.pickyDisplayID else { return }
        showArchiveUndoToast(displayID: displayID, sessionID: sessionID, title: title, kind: kind)
    }
}
