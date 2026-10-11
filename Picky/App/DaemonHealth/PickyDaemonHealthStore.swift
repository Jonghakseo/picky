//
//  PickyDaemonHealthStore.swift
//  Picky
//
//  Publishes the primary picky-agentd health presentation for the HUD status
//  panel and the Hub dashboard card. The app delegate owns the store and the
//  action handler; views only read `presentation` and call `perform`.
//

import Combine
import Foundation

@MainActor
final class PickyDaemonHealthStore: ObservableObject {
    @Published private(set) var presentation: PickyDaemonHealthPresentation?

    /// Set by the owner. Views never reach the launcher or AppKit directly.
    var actionHandler: ((PickyDaemonHealthAction) -> Void)?

    private var cancellable: AnyCancellable?

    init(launcher: PickyAgentDaemonLauncher) {
        let nodeSource = launcher.configuration.nodeSource
        // `terminalFailure` is set before `state` changes, so reading it on each
        // state emission always pairs the final state with its cause.
        cancellable = launcher.$state
            .map { [weak launcher] state in
                PickyDaemonHealthPresentation.make(
                    state: state,
                    terminalFailure: launcher?.terminalFailure,
                    nodeSource: nodeSource
                )
            }
            .removeDuplicates()
            .sink { [weak self] presentation in
                self?.presentation = presentation
            }
    }

    /// Test and preview seam.
    init(presentation: PickyDaemonHealthPresentation?) {
        self.presentation = presentation
    }

    func perform(_ action: PickyDaemonHealthAction) {
        actionHandler?(action)
    }
}
