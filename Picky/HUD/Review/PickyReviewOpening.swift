//
//  PickyReviewOpening.swift
//  Picky
//
//  HUD entry point to a Pickle's review window. Built only from existing
//  session commands, so the session view model holds no review state.
//

import Foundation

extension PickySessionCommands {
    /// Opens the review window for `sessionID`: changes and files with line
    /// comments that go back to the Pickle as one follow-up.
    func openReview(
        sessionID: String,
        request: PickyReviewOpenRequest,
        presenter: PickyReviewPresenting = PickyReviewWindowPresenter.shared
    ) {
        guard let session = sessionCard(sessionID: sessionID) else { return }
        let context = PickyReviewSessionContext(
            sessionID: sessionID,
            title: session.title,
            cwd: session.cwd,
            isRunning: { [weak self] in
                PickyReviewDeliveryPolicy.isRunning(self?.sessionCard(sessionID: sessionID)?.status)
            },
            send: { [weak self] text in
                guard let self else { throw PickySessionListViewModelError.noSessionSelected }
                try await self.followUp(text: text, sessionID: sessionID)
            },
            otherPickles: { [weak self] in
                guard let list = self as? PickySessionListViewModel else { return [] }
                return list.sessions.compactMap { card in
                    guard card.id != sessionID, let cwd = card.cwd else { return nil }
                    return PickyReviewPickleFolder(title: card.title, cwd: cwd)
                }
            }
        )
        presenter.openReview(context: context, request: request)
    }
}
