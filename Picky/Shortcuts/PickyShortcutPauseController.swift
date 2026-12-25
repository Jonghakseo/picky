//
//  PickyShortcutPauseController.swift
//  Picky
//
//  Owns whether the user paused Picky's global shortcuts. The pause is not stored: Picky starts with its shortcuts
//  on. The menu bar icon and the dock show it; nothing announces it.
//

import Combine

@MainActor
final class PickyShortcutPauseController: ObservableObject {
    /// The one the app uses. Tests make their own.
    static let shared = PickyShortcutPauseController()

    @Published private(set) var isPaused = false

    private var monitorCancellable: AnyCancellable?

    /// Connects the pause to the shortcuts it stops. Push to Talk is dropped in the monitor, where its press and
    /// release are paired; Quick Input and Focus Pickle where they complete.
    func attach(monitor: GlobalPushToTalkShortcutMonitor, arbiter: PickyGlobalShortcutArbiter) {
        arbiter.blocksShortcut = { [weak self] in self?.isPaused ?? false }
        monitorCancellable = $isPaused
            .removeDuplicates()
            .sink { [weak monitor] in monitor?.isShortcutPaused = $0 }
    }

    func pause() {
        if !isPaused { isPaused = true }
    }

    func resume() {
        if isPaused { isPaused = false }
    }

    func toggle() {
        isPaused.toggle()
    }
}
