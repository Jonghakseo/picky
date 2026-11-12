//
//  PickyMeetingTranscriptionTypes.swift
//  Picky
//
//  The final-transcription side of the meeting engine contract (docs/meeting-mode-implementation.md section 4).
//

import Foundation

nonisolated struct PickyMeetingTranscriptionJob: Equatable, Sendable {
    var runID: String
    /// `apple` or `groq:<model>`.
    var transcriber: String
    /// The recorded tracks, or one `original` imported file.
    var files: [PickyMeetingTrackFile]
    /// Meeting title, attendee names, the user's words: spelled out to Groq in its prompt.
    var vocabulary: [String]
    /// A Groq run cut short for Apple: what Groq already finished, and where Apple starts. Only the Apple transcriber reads it.
    var remainder: Remainder?
    /// How many voices the diarizer is to find; nil lets it count them.
    var speakerCount: Int?

    struct Remainder: Equatable, Sendable {
        /// Apple transcribes the recording from here on.
        var startMs: Int
        /// What Groq finished before `startMs`, without speakers.
        var keptSegments: [PickyMeetingTranscribedSegment]
        /// Audio seconds Groq already took, so the run still reports its usage.
        var sentSeconds: Double
    }

    init(runID: String, transcriber: String, files: [PickyMeetingTrackFile], vocabulary: [String] = [], remainder: Remainder? = nil, speakerCount: Int? = nil) {
        self.runID = runID
        self.transcriber = transcriber
        self.files = files
        self.vocabulary = vocabulary
        self.remainder = remainder
        self.speakerCount = speakerCount
    }
}

nonisolated struct PickyMeetingTranscribedSegment: Equatable, Sendable {
    var startMs: Int
    var endMs: Int
    /// From which recorded track was louder; nil for a single imported file or a stretch of room noise.
    var speaker: PickyMeetingTrackSpeaker?
    /// The diarized voice, numbered from 1 in the order first heard (see `PickyMeetingVoiceAttribution`); nil without diarization.
    var voice: Int?
    var text: String
    /// Whisper's no-speech probability was high: maybe a hallucination.
    var suspect: Bool
    /// The text in timed pieces whose texts join to `text`, when the recognizer gives them (Apple on macOS 26). Diarization splits a
    /// line where the voice changes between two of them.
    var words: [PickyMeetingTimedWord]

    init(
        startMs: Int, endMs: Int, speaker: PickyMeetingTrackSpeaker? = nil, voice: Int? = nil, text: String, suspect: Bool = false,
        words: [PickyMeetingTimedWord] = []
    ) {
        self.startMs = startMs
        self.endMs = endMs
        self.speaker = speaker
        self.voice = voice
        self.text = text
        self.suspect = suspect
        self.words = words
    }
}

/// A recognized word (or a few) with its time; `text` keeps its own leading space, so the words of a line join back into it.
nonisolated struct PickyMeetingTimedWord: Equatable, Sendable {
    var startMs: Int
    var endMs: Int
    var text: String
}

nonisolated struct PickyMeetingTranscriptionOutput: Equatable, Sendable {
    var durationMs: Int
    /// Audio seconds sent to a remote transcriber (Groq usage); 0 for Apple.
    var sentSeconds: Double
    var segments: [PickyMeetingTranscribedSegment]
}

nonisolated enum PickyMeetingTranscriptionError: Error, Equatable, Sendable {
    /// The meeting's share of Groq's limits is used up. Ask again at `resumeAt`; finished chunks are kept.
    case groqBudget(resumeAt: Date)
    case groqKeyMissing
    /// Speech Recognition is off for Picky (the fallback below macOS 26).
    case speechPermissionDenied
    case unreadableAudio(String)
    case failed(String)
}

extension PickyMeetingTranscriptionError: LocalizedError {
    nonisolated var errorDescription: String? {
        switch self {
        case .groqBudget(let resumeAt): "Groq's hourly share for meetings is used up until \(resumeAt.formatted(date: .omitted, time: .shortened))."
        case .groqKeyMissing: "No Groq API key is saved."
        case .speechPermissionDenied: "Speech Recognition is off for Picky."
        case .unreadableAudio(let message): "The audio cannot be read: \(message)"
        case .failed(let message): message
        }
    }
}

nonisolated protocol PickyMeetingTranscribing: Sendable {
    func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput
}

/// `apple` or `groq:<model>` (the Host's `MeetingTranscriber`).
nonisolated enum PickyMeetingTranscriberChoice: Equatable, Sendable {
    case apple
    case groq(model: String)

    init?(_ rawValue: String) {
        if rawValue == "apple" {
            self = .apple
        } else if rawValue.hasPrefix("groq:"), rawValue.count > 5 {
            self = .groq(model: String(rawValue.dropFirst(5)))
        } else {
            return nil
        }
    }
}

/// The app's language for the recognizers (plan 3.2: language from the app setting).
nonisolated enum PickyMeetingLanguage {
    /// Korean maps to ko-KR; any other language keeps the locale the app resolved.
    static func speechLocale(_ locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> Locale {
        languageCode(of: locale) == "ko" ? Locale(identifier: "ko-KR") : locale
    }

    /// ISO 639-1 code such as `ko` or `en`.
    static func languageCode(of locale: Locale) -> String? {
        locale.language.languageCode?.identifier
    }

    /// The Groq dictation language setting wins when it is set; otherwise the app's language.
    static func groqLanguage(setting: String?, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String? {
        if let setting = setting?.trimmingCharacters(in: .whitespacesAndNewlines), !setting.isEmpty { return setting }
        return languageCode(of: locale)
    }
}
