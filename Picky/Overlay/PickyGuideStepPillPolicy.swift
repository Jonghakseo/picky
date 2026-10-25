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
    /// Which step this is, counted by Picky from 1. The model does not number steps: it plans one at a
    /// time, so any total it gave was a guess that changed as the screen did.
    let stepNumber: Int

    init(phase: Phase, stepNumber: Int) {
        self.phase = phase
        self.stepNumber = stepNumber
    }

    /// Nil while no guide runs. While the model chooses the next step, the pill keeps the finished step's number.
    init?(machine: PickyGuideSessionMachine) {
        switch machine.phase {
        case .inactive:
            return nil
        case .awaitingUser(let target):
            self.init(phase: target.kind == .step ? .emphasized : .waiting, stepNumber: machine.completedStepCount + 1)
        case .awaitingModel:
            self.init(phase: .checking, stepNumber: max(1, machine.completedStepCount))
        }
    }

    var showsHint: Bool { phase == .emphasized }
    var showsButtons: Bool { phase != .checking }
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
