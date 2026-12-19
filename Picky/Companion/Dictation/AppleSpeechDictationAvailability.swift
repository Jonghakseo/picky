//
//  AppleSpeechDictationAvailability.swift
//  Picky
//
//  Apple Speech needs macOS Siri & Dictation turned on. When it is off the
//  recognizer refuses each request with kLSRErrorDomain 201 ("Siri or
//  Dictation is disabled", SFSpeechRecognitionTask.error). This file names
//  that failure, the recovery the user can take, and what Picky remembers
//  about it for the settings page.
//

import AppKit
import Foundation

/// A dictation failure the user can fix themselves, with the way to fix it.
enum BuddyDictationRecovery: Equatable {
    /// Open System Settings > Keyboard, where the Dictation switch lives.
    case openDictationSettings

    /// Keyboard pane; its Dictation section holds the switch (checked on a macOS 27.0 guest).
    static let dictationSettingsURL = URL(string: "x-apple.systempreferences:com.apple.Keyboard-Settings.extension")!

    var url: URL {
        switch self {
        case .openDictationSettings: Self.dictationSettingsURL
        }
    }

    /// HUD toast copy naming the cause; the toast's button performs the recovery.
    var titleKey: String {
        switch self {
        case .openDictationSettings: "hud.dictation.disabled.title"
        }
    }

    var detailKey: String {
        switch self {
        case .openDictationSettings: "hud.dictation.disabled.detail"
        }
    }

    @MainActor
    func perform() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        NSWorkspace.shared.open(url)
    }
}

/// A fixable dictation failure as the HUD announces it.
struct BuddyDictationRecoveryNotice: Equatable, Identifiable {
    let id = UUID()
    let recovery: BuddyDictationRecovery
}

/// Apple Speech refused to recognize because macOS Siri & Dictation is off.
struct AppleSpeechDictationDisabledError: LocalizedError, Equatable {
    static let localSpeechRecognitionErrorDomain = "kLSRErrorDomain"
    static let siriOrDictationDisabledCode = 201

    let domain: String
    let code: Int

    /// Nil for every other recognizer error, which keeps its own handling.
    init?(classifying error: Error) {
        if let classified = error as? AppleSpeechDictationDisabledError {
            self = classified
            return
        }
        let nsError = error as NSError
        guard nsError.domain == Self.localSpeechRecognitionErrorDomain,
              nsError.code == Self.siriOrDictationDisabledCode else { return nil }
        domain = nsError.domain
        code = nsError.code
    }

    var errorDescription: String? { L10n.t("dictation.appleSpeech.dictationDisabled") }
}

/// What a failed dictation tells the user: the sentence, and an action when one helps.
struct BuddyDictationFailurePresentation: Equatable {
    let message: String
    let recovery: BuddyDictationRecovery?

    static func make(from error: Error, fallback: String) -> BuddyDictationFailurePresentation {
        if let disabled = AppleSpeechDictationDisabledError(classifying: error) {
            return BuddyDictationFailurePresentation(message: disabled.errorDescription ?? fallback, recovery: .openDictationSettings)
        }
        if isNoSpeechDetected(error) {
            return BuddyDictationFailurePresentation(message: L10n.t("dictation.noSpeech"), recovery: nil)
        }
        if let localizedError = error as? LocalizedError,
           let description = localizedError.errorDescription?.trimmingCharacters(in: .whitespacesAndNewlines),
           !description.isEmpty {
            return BuddyDictationFailurePresentation(message: description, recovery: nil)
        }
        let description = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        if !description.isEmpty, description != "The operation couldn’t be completed." {
            return BuddyDictationFailurePresentation(message: description, recovery: nil)
        }
        return BuddyDictationFailurePresentation(message: fallback, recovery: nil)
    }

    private static func isNoSpeechDetected(_ error: Error) -> Bool {
        let nsError = error as NSError
        if nsError.domain == "kAFAssistantErrorDomain" && nsError.code == 1110 {
            return true
        }
        return error.localizedDescription.localizedCaseInsensitiveContains("No speech detected")
    }
}

/// What Picky knows about macOS Dictation for Apple Speech, for the warning
/// on the speech-recognition settings card. No public API reports the switch,
/// so this combines two signals:
///  - the Keyboard pane's own preference (`com.apple.assistant.support`
///    "Dictation Enabled"). It is absent until the user first touches the
///    switch. On a macOS 27.0 guest with the switch off, an on-device request
///    failed with kLSRErrorDomain 201 while a server request still returned a
///    transcript, so off predicts the failure only when Picky requires
///    on-device recognition (whenever the Mac supports it).
///  - a kLSRErrorDomain 201 failure Picky saw, remembered with the preference
///    value at that moment. Turning the switch afterwards, or a later
///    successful Apple Speech transcript, forgets it.
struct AppleSpeechDictationAvailability {
    static let observedDisabledDefaultsKey = "PickyAppleSpeechDictationDisabledObserved"
    /// Stored in place of a Bool when the preference was absent at failure time.
    private static let absentPreferenceMarker = "absent"

    var defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults
    var readDictationPreference: () -> Bool? = Self.systemDictationPreference

    nonisolated static func systemDictationPreference() -> Bool? {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return nil }
        let value = CFPreferencesCopyAppValue("Dictation Enabled" as CFString, "com.apple.assistant.support" as CFString)
        return (value as? NSNumber)?.boolValue
    }

    func recordDictationDisabledFailure() {
        defaults.set(Self.encode(readDictationPreference()), forKey: Self.observedDisabledDefaultsKey)
    }

    func recordSuccessfulTranscript() {
        guard defaults.object(forKey: Self.observedDisabledDefaultsKey) != nil else { return }
        defaults.removeObject(forKey: Self.observedDisabledDefaultsKey)
    }

    /// True when Apple Speech is expected to fail with Dictation off.
    /// `requiresOnDeviceRecognition` is whether Picky would ask for on-device recognition on this Mac.
    func isDictationLikelyDisabled(requiresOnDeviceRecognition: Bool) -> Bool {
        let preference = readDictationPreference()
        if let observed = defaults.string(forKey: Self.observedDisabledDefaultsKey) {
            if observed == Self.encode(preference) { return true }
            // The switch moved since the failure; what Picky saw no longer describes this Mac.
            defaults.removeObject(forKey: Self.observedDisabledDefaultsKey)
        }
        return preference == false && requiresOnDeviceRecognition
    }

    private static func encode(_ preference: Bool?) -> String {
        preference.map { $0 ? "on" : "off" } ?? absentPreferenceMarker
    }
}
