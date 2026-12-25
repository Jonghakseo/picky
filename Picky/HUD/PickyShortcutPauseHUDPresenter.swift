//
//  PickyShortcutPauseHUDPresenter.swift
//  Picky
//
//  Shows paused shortcuts (PickyShortcutPause.swift) on the HUD: a row in every dock for a pause the user made, a
//  toast when a shortcut is pressed during it, and one toast the first time the app in front pauses them by itself.
//

import Combine

@MainActor
final class PickyShortcutPauseHUDPresenter {
    /// The reminder every display's dock shows, injected into each HUD root.
    let dockState = PickyHUDDockShortcutPauseState()
    private var cancellables: Set<AnyCancellable> = []

    func attach(_ controller: PickyShortcutPauseController = .shared, noticePanels: PickyHUDNoticePanelsController) {
        cancellables.removeAll()
        controller.$cause
            .sink { [weak self, weak controller, weak noticePanels] cause in
                guard let self else { return }
                // A pause caused by the app in front ends by itself, so only the user's own pause is kept in view.
                let isManual = if case .manual = cause { true } else { false }
                if isManual != self.dockState.isActive {
                    self.dockState.presentation = isManual
                        ? PickyHUDDockShortcutPausePresentation(onResume: { controller?.resume() }) : nil
                }
                if cause == nil { noticePanels?.hideShortcutPauseToast() }
            }
            .store(in: &cancellables)
        controller.reminders
            .sink { [weak controller, weak noticePanels] in
                noticePanels?.showShortcutPauseReminder(onResume: { controller?.resume() })
            }
            .store(in: &cancellables)
        controller.automaticPauseExplanations
            .sink { [weak noticePanels] appName in noticePanels?.showAutomaticShortcutPause(appName: appName) }
            .store(in: &cancellables)
    }
}
