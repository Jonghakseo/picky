//
//  PickyShortcutPauseHUDPresenter.swift
//  Picky
//
//  Shows paused shortcuts (PickyShortcutPause.swift) on the HUD: a row in every dock while they are paused.
//

import Combine

@MainActor
final class PickyShortcutPauseHUDPresenter {
    /// The reminder every display's dock shows, injected into each HUD root.
    let dockState = PickyHUDDockShortcutPauseState()
    private var cancellable: AnyCancellable?

    func attach(_ controller: PickyShortcutPauseController = .shared) {
        cancellable = controller.$isPaused
            .removeDuplicates()
            .sink { [weak self, weak controller] isPaused in
                self?.dockState.presentation = isPaused
                    ? PickyHUDDockShortcutPausePresentation(onResume: { controller?.resume() }) : nil
            }
    }
}
