//
//  PickyGuideSession.swift
//  Picky
//
//  Guide mode (docs/device-control-design.md 4.9 and 8.1): Picky rings one spot and
//  the user clicks or hovers it themselves, or, for a step with nothing to click, presses
//  Done on the guide pill. This file holds the pure decision logic
//  (`PickyGuideSessionMachine`) and the follow-up text; `PickyGuideSessionController`
//  adds the AppKit event sources. Nothing here operates the user's Mac.
//

import CoreGraphics
import Foundation

enum PickyGuideTargetKind: Equatable {
    /// A left click inside the ring completes the step.
    case click
    /// Resting the pointer inside the rectangle completes the step.
    case hover
    /// No spot to point at (scroll, type, switch apps): only the pill's Done completes the step.
    case step
}

/// How a step was completed.
enum PickyGuideCompletionSource: Equatable {
    /// The user clicked or rested the pointer where the ring asked.
    case acted
    /// The user pressed Done on the guide pill.
    case confirmed
}

/// The one spot a reply asks the user to act on, in global AppKit screen points.
/// A `.step` target has no spot, so `rect` is nil.
struct PickyGuideTarget: Equatable {
    let annotationID: String
    let kind: PickyGuideTargetKind
    let rect: CGRect?
    let label: String?
    let step: String?

    init(annotationID: String, kind: PickyGuideTargetKind, rect: CGRect? = nil, label: String? = nil, step: String? = nil) {
        self.annotationID = annotationID
        self.kind = kind
        self.rect = rect
        self.label = label
        self.step = step
    }

    init?(annotation: PickyAgentAnnotation) {
        guard annotation.shape.isGuide else { return nil }
        let kind: PickyGuideTargetKind
        switch annotation.shape {
        case .hover: kind = .hover
        case .step: kind = .step
        default: kind = .click
        }
        // Ring shapes need their rectangle; a step has none.
        if kind != .step, annotation.rect == nil { return nil }
        self.init(
            annotationID: annotation.id,
            kind: kind,
            rect: kind == .step ? nil : annotation.rect,
            label: annotation.label,
            step: annotation.step
        )
    }

    /// Replies carry at most one guide tag; later ones are ignored, as agentd drops them.
    static func first(in annotations: [PickyAgentAnnotation]) -> PickyGuideTarget? {
        annotations.lazy.compactMap(PickyGuideTarget.init(annotation:)).first
    }
}

/// Facts for the follow-up turn after a finished step.
struct PickyGuideStepCompletion: Equatable {
    let stepNumber: Int
    let kind: PickyGuideTargetKind
    /// Label of the target the user just finished.
    let completedLabel: String?
    /// The user request that started the guide.
    let goal: String?
    /// Labels of every finished step, in order, including this one.
    let completedLabels: [String]
    var source: PickyGuideCompletionSource = .acted
}

/// A click outside the ring never ends a guide: it may be a near miss or work in another window,
/// and the guide pill's Stop guide is the way to leave.
enum PickyGuideEndReason: Equatable {
    case timedOut
    case stepLimit
    case cancelled
    /// The user pressed Stop on the guide pill.
    case userStopped
    /// The drawing was dismissed, replaced, or lost its scene while the user had a step to do.
    case sceneCleared
    /// The model answered the follow-up without a new tag, so the goal is done.
    case answeredWithoutTarget

    /// Whether the ring may still be on screen and has to be taken down.
    var leavesDrawing: Bool { self != .sceneCleared }
}

enum PickyGuideSessionPolicy {
    /// Click detection grows the target by the ring margin, so a click on the ring counts.
    static let clickSlop = PickyGuideTargetGeometry.ringMargin
    static let hoverDwell: TimeInterval = 0.6
    static let inactivityTimeout: TimeInterval = 60
    /// A step with nothing to click (scrolling, typing, waiting for something) can take a while.
    static let stepInactivityTimeout: TimeInterval = 180
    static let maximumSteps = 12
}

enum PickyGuideSessionInput {
    case visibleTargetsChanged([PickyGuideTarget], goal: String?)
    case leftMouseDown(CGPoint)
    case pointerMoved(CGPoint)
    case tick
    case mainCancelled
    case modelAnsweredWithoutTarget
    /// The user pressed Done on the guide pill: the awaiting step, of any kind, is finished.
    case userConfirmedDone
    /// The user pressed Stop on the guide pill.
    case userStopped
}

enum PickyGuideSessionOutput: Equatable {
    case none
    case stepCompleted(PickyGuideStepCompletion)
    case ended(PickyGuideEndReason)
}

struct PickyGuideSessionMachine: Equatable {
    enum Phase: Equatable {
        case inactive
        /// A ring is up and the user has not acted yet.
        case awaitingUser(PickyGuideTarget)
        /// The user finished `completed`; the model is choosing the next step.
        /// `completedTargetGone` becomes true once the old ring left the screen, so
        /// a reply that reuses the same id and rectangle still counts as a new step.
        case awaitingModel(completed: PickyGuideTarget, completedTargetGone: Bool)
    }

    private(set) var phase: Phase = .inactive
    private(set) var goal: String?
    private(set) var completedLabels: [String] = []
    private(set) var completedStepCount = 0
    private(set) var startedAt: Date?
    private var inactivityDeadline: Date?
    private var hoverEnteredAt: Date?

    var isActive: Bool { phase != .inactive }

    /// The target whose completion the event sources should watch for.
    var watchedTarget: PickyGuideTarget? {
        if case .awaitingUser(let target) = phase { return target }
        return nil
    }

    /// The next instant `.tick` can change anything, or nil when the machine is idle.
    var nextWakeup: Date? {
        let dwellEnd = hoverEnteredAt.map { $0.addingTimeInterval(PickyGuideSessionPolicy.hoverDwell) }
        return [inactivityDeadline, dwellEnd].compactMap { $0 }.min()
    }

    mutating func apply(_ input: PickyGuideSessionInput, now: Date) -> PickyGuideSessionOutput {
        switch input {
        case .visibleTargetsChanged(let targets, let goal):
            return applyVisibleTargets(targets, goal: goal, now: now)
        case .leftMouseDown(let point):
            guard case .awaitingUser(let target) = phase, target.kind == .click else { return .none }
            guard let rect = target.rect else { return .none }
            let hitArea = rect.insetBy(dx: -PickyGuideSessionPolicy.clickSlop, dy: -PickyGuideSessionPolicy.clickSlop)
            return hitArea.contains(point) ? complete(target, now: now) : .none
        case .pointerMoved(let point):
            guard case .awaitingUser(let target) = phase, target.kind == .hover, let rect = target.rect else { return .none }
            if rect.contains(point) {
                if hoverEnteredAt == nil { hoverEnteredAt = now }
            } else {
                hoverEnteredAt = nil
            }
            return .none
        case .tick:
            if case .awaitingUser(let target) = phase, target.kind == .hover,
               let entered = hoverEnteredAt,
               now.timeIntervalSince(entered) >= PickyGuideSessionPolicy.hoverDwell {
                return complete(target, now: now)
            }
            if let deadline = inactivityDeadline, now >= deadline { return end(.timedOut) }
            return .none
        case .mainCancelled:
            return isActive ? end(.cancelled) : .none
        case .modelAnsweredWithoutTarget:
            guard case .awaitingModel = phase else { return .none }
            return end(.answeredWithoutTarget)
        case .userConfirmedDone:
            guard case .awaitingUser(let target) = phase else { return .none }
            return complete(target, now: now, source: .confirmed)
        case .userStopped:
            return isActive ? end(.userStopped) : .none
        }
    }

    private mutating func applyVisibleTargets(
        _ targets: [PickyGuideTarget],
        goal: String?,
        now: Date
    ) -> PickyGuideSessionOutput {
        let first = targets.first
        switch phase {
        case .inactive:
            guard let first else { return .none }
            self = PickyGuideSessionMachine()
            self.goal = goal
            self.startedAt = now
            show(first, now: now)
            return .none
        case .awaitingUser(let current):
            guard let first else { return end(.sceneCleared) }
            if first != current { show(first, now: now) }
            return .none
        case .awaitingModel(let completed, let gone):
            guard let first else {
                phase = .awaitingModel(completed: completed, completedTargetGone: true)
                return .none
            }
            let isOldRing = first.annotationID == completed.annotationID && first.rect == completed.rect
            if isOldRing, !gone { return .none }
            show(first, now: now)
            return .none
        }
    }

    private mutating func show(_ target: PickyGuideTarget, now: Date) {
        phase = .awaitingUser(target)
        let timeout = target.kind == .step
            ? PickyGuideSessionPolicy.stepInactivityTimeout
            : PickyGuideSessionPolicy.inactivityTimeout
        inactivityDeadline = now.addingTimeInterval(timeout)
        hoverEnteredAt = nil
    }

    private mutating func complete(
        _ target: PickyGuideTarget,
        now: Date,
        source: PickyGuideCompletionSource = .acted
    ) -> PickyGuideSessionOutput {
        completedStepCount += 1
        if let label = target.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            completedLabels.append(label)
        }
        if completedStepCount >= PickyGuideSessionPolicy.maximumSteps { return end(.stepLimit) }
        phase = .awaitingModel(completed: target, completedTargetGone: false)
        inactivityDeadline = now.addingTimeInterval(PickyGuideSessionPolicy.inactivityTimeout)
        hoverEnteredAt = nil
        return .stepCompleted(PickyGuideStepCompletion(
            stepNumber: completedStepCount,
            kind: target.kind,
            completedLabel: target.label,
            goal: goal,
            completedLabels: completedLabels,
            source: source
        ))
    }

    private mutating func end(_ reason: PickyGuideEndReason) -> PickyGuideSessionOutput {
        self = PickyGuideSessionMachine()
        return .ended(reason)
    }
}

/// Model-facing text for the turn that follows a finished guide step. English on purpose:
/// it is an instruction to the model. The conversation shows `displayText(for:)` instead.
enum PickyGuideFollowUpComposer {
    /// The short, localized line the conversation shows as the user's message for this turn.
    static func displayText(for completion: PickyGuideStepCompletion) -> String {
        L10n.t("guide.followUp.displayTranscript", completion.stepNumber)
    }

    static func instruction(for completion: PickyGuideStepCompletion) -> String {
        let done: String
        if completion.source == .confirmed {
            // Done is the user's word that they did the step; the screenshot below is the proof.
            done = completion.completedLabel.map { "the user pressed Done for \"\($0)\"" } ?? "the user pressed Done for the step"
        } else {
            let verb = completion.kind == .hover ? "pointed at" : "clicked"
            done = completion.completedLabel.map { "the user \(verb) \"\($0)\"" } ?? "the user finished the highlighted action"
        }
        let goal = completion.goal.flatMap { $0.isEmpty ? nil : $0 } ?? "(unknown)"
        let steps = completion.completedLabels.isEmpty
            ? "(none labeled)"
            : completion.completedLabels.map { "\"\($0)\"" }.joined(separator: ", ")
        return "Guided step \(completion.stepNumber) done: \(done). Original goal: \(goal). "
            + "Completed steps: \(steps). "
            + "Treat the attached new screenshot as the only truth. "
            + "If more is needed, show exactly one next action with one TARGET, HOVER, or STEP tag; "
            + "if the goal is done, reply briefly without a tag."
    }
}
