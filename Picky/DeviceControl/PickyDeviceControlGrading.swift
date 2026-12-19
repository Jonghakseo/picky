//
//  PickyDeviceControlGrading.swift
//  Picky
//
//  Grades one input step: the engine's own verdict, what a re-read of the window shows, and the
//  kind of operation become the contract's effect, evidence, retry safety, and next action
//  (design 4.5 and 8.5).
//

import Foundation

enum PickyEngineEffect: Equatable, Sendable {
    case confirmed, unverifiable, suspectedNoop, partial, refused
    case unknown(String)

    init(rawValue: String?) {
        switch rawValue {
        case "confirmed": self = .confirmed
        case "unverifiable": self = .unverifiable
        case "suspected_noop": self = .suspectedNoop
        case "partial": self = .partial
        case "refused": self = .refused
        case let other?: self = .unknown(other)
        case nil: self = .unverifiable
        }
    }
}

enum PickyDeviceControlGrading {
    /// What a re-read of the target window found compared with the read before the step.
    /// The words a step's `detail` adds for an effect the caller should know about.
    static func detail(for effect: PickyDeviceControlEffect, op: PickyDeviceControlOp? = nil) -> String? {
        switch effect {
        case .suspectedNoop: return "The window did not change after the action."
        case .unverifiable where op == .scroll: return "Nothing new came into view; the area may be at its end."
        case .unverifiable where op == .pointer:
            return "The accessibility tree did not change. Take a screenshot to see the result: what a position reaches is often not in the tree."
        case .unverifiable: return "The action was sent; its effect could not be checked from the window."
        case .partial: return "The action may have been applied only in part."
        default: return nil
        }
    }

    enum Diff: Equatable, Sendable {
        case changed
        case unchanged
        /// The re-read failed or the window is too large to compare.
        case unavailable
    }

    struct Grade: Equatable {
        var effect: PickyDeviceControlEffect
        var evidence: PickyDeviceControlEvidence?
        var retrySafe: Bool
        var next: PickyDeviceControlNext?
    }

    /// Operations whose repetition leaves the same state: writing a value, replacing text.
    static func isIdempotent(_ op: PickyDeviceControlOp, replace: Bool?) -> Bool {
        switch op {
        case .set: true
        case .type: replace == true
        default: false
        }
    }

    /// Effects of these operations often live outside the window tree (a saved file, a changed
    /// setting), so "no visible change" does not mean nothing happened.
    static func effectMayBeInvisible(_ op: PickyDeviceControlOp) -> Bool {
        // A scroll at the end of its area changes nothing the window shows. A pointer step is the fallback for what the
        // accessibility tree does not show, so its effect (a popup menu, a hover) is often missing from the tree too.
        op == .key || op == .menu || op == .scroll || op == .pointer
    }

    static func grade(
        op: PickyDeviceControlOp,
        replace: Bool? = nil,
        engine: PickyEngineEffect,
        diff: Diff
    ) -> Grade {
        let idempotent = isIdempotent(op, replace: replace)
        switch engine {
        case .confirmed:
            return Grade(effect: .confirmed, evidence: .verifiedChange, retrySafe: idempotent, next: PickyDeviceControlNext.none)
        case .refused:
            return Grade(effect: .refused, evidence: .requestRefused, retrySafe: true, next: .observeBeforeRetry)
        case .partial:
            return Grade(effect: .partial, evidence: .deliveryAccepted, retrySafe: false, next: .observeBeforeRetry)
        case .suspectedNoop:
            // The engine saw no change; a re-read that does show one wins.
            if diff == .changed {
                return Grade(effect: .changed, evidence: .diffChange, retrySafe: idempotent, next: PickyDeviceControlNext.none)
            }
            return Grade(effect: .suspectedNoop, evidence: .deliveryAccepted, retrySafe: idempotent, next: .observeBeforeRetry)
        case .unverifiable, .unknown:
            switch diff {
            case .changed:
                return Grade(effect: .changed, evidence: .diffChange, retrySafe: idempotent, next: PickyDeviceControlNext.none)
            case .unchanged where effectMayBeInvisible(op):
                return Grade(effect: .unverifiable, evidence: .deliveryAccepted, retrySafe: false, next: PickyDeviceControlNext.none)
            case .unchanged:
                return Grade(effect: .suspectedNoop, evidence: .deliveryAccepted, retrySafe: idempotent, next: .observeBeforeRetry)
            case .unavailable:
                return Grade(effect: .unverifiable, evidence: .deliveryAccepted, retrySafe: false, next: PickyDeviceControlNext.none)
            }
        }
    }

    /// Compares two reads of one window. Value, name, enabled state, checked state, and the set of
    /// rows count; frames and ordering do not, because an unrelated animation moves them.
    /// `contentBefore`/`contentAfter` are the whole-tree texts (`PickyCuaWindowState.contentSignature`),
    /// which also cover static text the element list leaves out.
    static func diff(
        before: [PickyDeviceControlElement],
        after: [PickyDeviceControlElement],
        truncated: Bool,
        contentBefore: String? = nil,
        contentAfter: String? = nil
    ) -> Diff {
        func signature(_ element: PickyDeviceControlElement) -> String {
            [
                element.role.rawValue, element.matchName ?? "", element.value ?? "",
                element.isEnabled ? "1" : "0", element.isChecked.map { $0 ? "1" : "0" } ?? "-",
            ].joined(separator: "\u{1f}")
        }
        let beforeSignatures = before.map(signature).sorted()
        let afterSignatures = after.map(signature).sorted()
        if beforeSignatures != afterSignatures { return .changed }
        if let contentBefore, let contentAfter, contentBefore != contentAfter { return .changed }
        return truncated ? .unavailable : .unchanged
    }

    /// True when the engine says the element does not support the accessibility action it was asked to
    /// perform (`kAXErrorActionUnsupported`, -25205; KakaoTalk answers AXOpen that way). Cua reports it
    /// as free text ("AXOpen returned -25205 ..."), so the code and the message are both searched.
    static func isUnsupportedAction(code: String?, message: String) -> Bool {
        let haystack = ((code ?? "") + " " + message).lowercased()
        return ["-25205", "actionunsupported", "action_unsupported", "action unsupported"].contains(where: haystack.contains)
    }

    /// What to tell the agent when an element has no such action.
    static func unsupportedActionDetail(action: PickyDeviceControlClickAction) -> String {
        let base = "This element has no \(action.rawValue) action."
        switch action {
        case .open: return base + " Select it and press enter (key combo \"enter\") instead."
        default: return base + " Use a plain click, or another way to reach it."
        }
    }

    /// True when the engine sent the input but could not tell whether it took effect. Since Cua 0.76.0 (trycua/cua#8666)
    /// a background Save that went through the app's scripting interface and did not confirm answers as an error with
    /// `code: "save_indeterminate"` and `effect: "indeterminate"` (before, `background_unavailable`, "nothing was
    /// saved"). The document may be saved, so this is a delivered input, not a refusal, and not safe to repeat blindly.
    static func isIndeterminate(code: String?, effect: String?) -> Bool {
        effect?.lowercased() == "indeterminate" || code?.lowercased().hasSuffix("_indeterminate") == true
    }

    static func isIndeterminate(_ result: PickyCuaToolResult) -> Bool { isIndeterminate(code: result.code, effect: result.effect) }

    /// What to tell the agent about an indeterminate answer: look before repeating it.
    static func indeterminateDetail(code: String?) -> String {
        if code?.lowercased() == "save_indeterminate" {
            return "The save was sent but the app did not confirm it, so the document may already be saved. Check the window's edited mark or the file before saving again."
        }
        return "The app did not confirm the action, so it may already have taken effect. Look before repeating it."
    }

    /// Maps an engine refusal or error code to the contract's next action.
    static func next(forEngineCode code: String?) -> PickyDeviceControlNext {
        guard let code = code?.lowercased() else { return .observeBeforeRetry }
        // Checked first: an indeterminate save must not read as a takeover or a request to correct.
        if isIndeterminate(code: code, effect: nil) { return .observeBeforeRetry }
        let takeover = [
            "background_unavailable", "would_raise_window", "needs_foreground", "foreground_required",
            "target_focus_unconfirmed", "focus_unconfirmed", "self_activation",
            // The engine could not deliver without raising or activating the target.
            "window_not_key", "background_occluded", "would_require_activation", "same_pid_keyboard_ambiguity",
            "minimized_or_hidden_window", "off_space_or_ax_unresolved",
        ]
        if takeover.contains(where: code.contains) { return .needsTakeover }
        let permission = ["permission", "accessibility_denied", "not_trusted", "screen_locked"]
        if permission.contains(where: code.contains) { return code.contains("screen_locked") ? .observeBeforeRetry : .needsPermission }
        let correct = ["menu_path_unavailable", "invalid", "ambiguous", "unknown_value", "not_editable", "unsupported"]
        if correct.contains(where: code.contains) { return .correctRequest }
        return .observeBeforeRetry
    }
}
