//
//  PickyGuideStepPillPolicy.swift
//  Picky
//
//  Pure presentation policy for the guide pill (docs/device-control-design.md 4.9 and 8.1):
//  what it says for each guide phase and where it sits relative to the main cancel pill.
//

import CoreGraphics
import Foundation

/// What the guide pill shows. It exists exactly while a guide session is active.
struct PickyGuidePillPresentation: Equatable {
    enum Phase: Equatable {
        /// A ring (click or hover) is up and the user has not acted yet.
        case waiting
        /// A step with nothing to click: Done is the only way forward, so it is stressed and explained.
        case emphasized
        /// The user finished a step and Picky is looking at the screen again.
        case checking
    }

    let phase: Phase
    /// Guide progress such as "2/3", when the model supplied one.
    let step: String?

    init(phase: Phase, step: String? = nil) {
        self.phase = phase
        self.step = step
    }

    /// Nil while no guide runs. While the model chooses the next step, the pill keeps the finished step's progress.
    init?(machine: PickyGuideSessionMachine) {
        switch machine.phase {
        case .inactive:
            return nil
        case .awaitingUser(let target):
            self.init(phase: target.kind == .step ? .emphasized : .waiting, step: target.step)
        case .awaitingModel(let completed, _):
            self.init(phase: .checking, step: completed.step)
        }
    }

    var showsHint: Bool { phase == .emphasized }
    var showsButtons: Bool { phase != .checking }

    /// The current and total step numbers behind `step`, for the VoiceOver label.
    var stepNumbers: (current: Int, total: Int)? {
        guard let step else { return nil }
        let parts = step.split(separator: "/")
        guard parts.count == 2, let current = Int(parts[0]), let total = Int(parts[1]) else { return nil }
        return (current, total)
    }
}

enum PickyGuideStepPillPolicy {
    /// Space between the main cancel pill's visible content and the guide pill below it.
    static let gapBelowCancelPill: CGFloat = 6

    /// The panel frame in global AppKit points. The pill sits where the cancel pill sits, top-center of
    /// the cursor's screen. While the cancel pill is shown it moves directly below that pill's content.
    static func panelFrame(
        panelSize: CGSize,
        screenFrame: CGRect,
        topInset: CGFloat,
        cancelPillContentFrame: CGRect?
    ) -> CGRect {
        let top = cancelPillContentFrame.map { $0.minY - gapBelowCancelPill } ?? (screenFrame.maxY - topInset)
        return CGRect(
            x: screenFrame.midX - panelSize.width / 2,
            y: top - panelSize.height,
            width: panelSize.width,
            height: panelSize.height
        )
    }
}
