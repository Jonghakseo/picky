//
//  PickyShortcutPauseHUDPresenter.swift
//  Picky
//
//  Shows paused shortcuts (PickyShortcutPause.swift) on the HUD: a row in every dock while they are paused, and a
//  toast when a shortcut is pressed during the pause.
//

import Combine

@MainActor
final class PickyShortcutPauseHUDPresenter {
    /// The reminder every display's dock shows, injected into each HUD root.
    let dockState = PickyHUDDockShortcutPauseState()
    private var cancellables: Set<AnyCancellable> = []

    func attach(_ controller: PickyShortcutPauseController = .shared, noticePanels: PickyHUDNoticePanelsController) {
        cancellables.removeAll()
        controller.$isPaused
            .removeDuplicates()
            .sink { [weak self, weak controller, weak noticePanels] isPaused in
                self?.dockState.presentation = isPaused
                    ? PickyHUDDockShortcutPausePresentation(onResume: { controller?.resume() }) : nil
                if !isPaused { noticePanels?.hideShortcutPauseToast() }
            }
            .store(in: &cancellables)
        controller.reminders
            .sink { [weak controller, weak noticePanels] in
                noticePanels?.showShortcutPauseReminder(onResume: { controller?.resume() })
            }
            .store(in: &cancellables)
    }
}
