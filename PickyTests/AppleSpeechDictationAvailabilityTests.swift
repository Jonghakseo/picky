//
//  AppleSpeechDictationAvailabilityTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct BuddyDictationFailurePresentationTests {
    private let fallback = "couldn't transcribe that. try again."

    /// SFSpeechRecognitionTask documents kLSRErrorDomain 201 as "Siri or Dictation is disabled".
    @Test func dictationDisabledRecognizerErrorNamesTheCauseAndOffersTheSetting() {
        let error = NSError(domain: "kLSRErrorDomain", code: 201, userInfo: [NSLocalizedDescriptionKey: "Siri and Dictation are disabled"])

        let presentation = BuddyDictationFailurePresentation.make(from: error, fallback: fallback)

        #expect(presentation.message == L10n.t("dictation.appleSpeech.dictationDisabled"))
        #expect(presentation.recovery == .openDictationSettings)
        #expect(presentation.recovery?.url.absoluteString == "x-apple.systempreferences:com.apple.Keyboard-Settings.extension")
    }

    @Test func noSpeechErrorKeepsItsMessageWithoutAction() {
        let error = NSError(domain: "kAFAssistantErrorDomain", code: 1110, userInfo: [NSLocalizedDescriptionKey: "No speech detected"])

        let presentation = BuddyDictationFailurePresentation.make(from: error, fallback: fallback)

        #expect(presentation == BuddyDictationFailurePresentation(message: L10n.t("dictation.noSpeech"), recovery: nil))
    }

    @Test func otherLocalRecognitionErrorsKeepTheirOwnDescription() {
        let error = NSError(domain: "kLSRErrorDomain", code: 102, userInfo: [NSLocalizedDescriptionKey: "Assets are not installed."])

        let presentation = BuddyDictationFailurePresentation.make(from: error, fallback: fallback)

        #expect(presentation == BuddyDictationFailurePresentation(message: "Assets are not installed.", recovery: nil))
    }
}

struct AppleSpeechDictationAvailabilityTests {
    private final class Preference: @unchecked Sendable {
        var value: Bool?
        init(_ value: Bool?) { self.value = value }
    }

    private func makeAvailability(_ preference: Preference) -> (AppleSpeechDictationAvailability, UserDefaults) {
        let suite = "AppleSpeechDictationAvailabilityTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        return (AppleSpeechDictationAvailability(defaults: defaults, readDictationPreference: { preference.value }), defaults)
    }

    /// Server recognition still works with Dictation off; only the on-device
    /// path Picky requires when the Mac supports it is refused.
    @Test func dictationOffWarnsOnlyWhenOnDeviceRecognitionIsRequired() {
        let (availability, _) = makeAvailability(Preference(false))

        #expect(availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: true))
        #expect(!availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: false))
    }

    @Test func untouchedSwitchWithoutFailureDoesNotWarn() {
        let (availability, _) = makeAvailability(Preference(nil))

        #expect(!availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: true))
    }

    @Test func observedFailureWarnsUntilTheSwitchMoves() {
        let preference = Preference(nil)
        let (availability, _) = makeAvailability(preference)

        availability.recordDictationDisabledFailure()
        #expect(availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: false))

        preference.value = true
        #expect(!availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: true))
        // Forgotten, not just hidden: moving the switch back to the same value does not bring it back.
        preference.value = nil
        #expect(!availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: true))
    }

    @Test func successfulTranscriptForgetsObservedFailure() {
        let (availability, _) = makeAvailability(Preference(nil))

        availability.recordDictationDisabledFailure()
        availability.recordSuccessfulTranscript()

        #expect(!availability.isDictationLikelyDisabled(requiresOnDeviceRecognition: true))
    }
}
