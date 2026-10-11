import SwiftUI

/// Edits one action slot without losing the other field or clearing an unfinished action.
@MainActor
enum PickyGitChipActionBindings {
    /// Kind picker writes through to the slot binding, defaulting to `.pi`
    /// when the slot was previously nil (the user is starting to configure a
    /// brand new action).
    static func kind(_ action: Binding<PickyGitChipAction?>) -> Binding<PickyGitChipActionKind> {
        Binding(
            get: { action.wrappedValue?.kind ?? .pi },
            set: { newKind in
                if var current = action.wrappedValue {
                    current.kind = newKind
                    action.wrappedValue = current
                } else {
                    action.wrappedValue = PickyGitChipAction(kind: newKind, command: "")
                }
            }
        )
    }

    /// Command field writes through to the slot binding. Empty text leaves
    /// the slot in place with whatever kind was selected so the picker does
    /// not flicker back to ".pi" while the user is still editing. The chip
    /// click handler treats empty `command` as "not configured" via
    /// `PickyGitChipAction.isConfigured`, so persisting `{kind, command: ""}`
    /// is safe.
    static func command(_ action: Binding<PickyGitChipAction?>) -> Binding<String> {
        Binding(
            get: { action.wrappedValue?.command ?? "" },
            set: { newValue in
                if var current = action.wrappedValue {
                    current.command = newValue
                    action.wrappedValue = current
                } else {
                    action.wrappedValue = PickyGitChipAction(kind: .pi, command: newValue)
                }
            }
        )
    }
}
