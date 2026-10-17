//
//  PickyOnboardingActions.swift
//  Picky
//
//  Everything setup can ask the app to do. Each field is an explicit user
//  action, so a setup screen never triggers a login, permission prompt,
//  capture, or send on its own. The no-op defaults exist for production
//  component renders only; app composition wires every closure.
//

import Foundation

struct PickyOnboardingActions {
    /// Re-reads the model list, for example after an account connected or a check failed.
    var refreshModels: () -> Void = {}
    var requestMicrophone: () -> Void = {}
    var requestSpeechRecognition: () -> Void = {}
    var requestAccessibility: () -> Void = {}
    var requestScreenRecording: () -> Void = {}
    var requestScreenContent: () -> Void = {}
    /// Quits and reopens Picky. The app asks first when work is in progress.
    var restart: () -> Void = {}
    /// Opens the bundled sample page in the user's browser.
    var openSamplePage: () -> Void = {}
    /// Returns to the practice instructions after a failure by opening the
    /// sample page again. The user sends a new request; Picky captures the
    /// screen again at that point and never resends anything by itself.
    var retryPractice: () -> Void = {}
    /// Copies the example request to the clipboard. It never edits a Quick
    /// Input draft and never sends.
    var copyExample: () -> Void = {}
    /// Writes the saved setup progress again after a failed save.
    var retrySave: () -> Void = {}
    /// Leaves the repair screen for now. The next blocked request opens it again.
    var continueLater: () -> Void = {}
    /// Opens the Hub conversation at the saved first reply.
    var openConversation: () -> Void = {}
    var openSettings: () -> Void = {}
    var openHelp: () -> Void = {}
    /// Closes setup for now without changing its progress ("continue later").
    var dismiss: () -> Void = {}
    /// The Quick Input shortcut as the user configured it, for the practice instructions.
    var quickInputShortcutLabel: String = PickyOnboardingActions.shortcutLabel(for: .defaultQuickInput)

    static func shortcutLabel(for spec: PickyShortcutSpec) -> String {
        let names = spec.keyCaps.map { $0.accessibilityLabel.capitalized }
        if case .doubleTapModifier = spec, let name = names.first {
            return L10n.t("onboarding.shortcut.twice", name)
        }
        return names.joined(separator: " + ")
    }
}
