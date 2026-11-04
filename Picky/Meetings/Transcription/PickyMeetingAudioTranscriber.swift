//
//  PickyMeetingAudioTranscriber.swift
//  Picky
//
//  The production `PickyMeetingTranscribing`: mixes the recorded tracks (or the one imported file), runs Apple or
//  Groq over the mix, and names the speaker of every segment from the tracks' levels.
//

import Foundation

nonisolated struct PickyMeetingAudioTranscriber: PickyMeetingTranscribing {
    private let groq: PickyMeetingGroqTranscriber
    private let locale: @Sendable () -> Locale
    private let workDirectory: URL

    init(
        groq: PickyMeetingGroqTranscriber,
        locale: @escaping @Sendable () -> Locale = { PickyMeetingLanguage.speechLocale() },
        workDirectory: URL = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingTranscription", isDirectory: true)
    ) {
        self.groq = groq
        self.locale = locale
        self.workDirectory = workDirectory
    }

    /// The app's own wiring: Groq settings from the dictation configuration.
    @MainActor
    static func live() -> PickyMeetingAudioTranscriber {
        PickyMeetingAudioTranscriber(groq: PickyMeetingGroqTranscriber(configuration: .live()))
    }

    func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput {
        guard let choice = PickyMeetingTranscriberChoice(job.transcriber) else {
            throw PickyMeetingTranscriptionError.failed("Unknown transcriber \"\(job.transcriber)\".")
        }
        switch choice {
        case .groq(let model):
            return try await groq.transcribe(model: model, job: job)
        case .apple:
            let mix = try await PickyMeetingAudioMixer.mix(job.files, in: workDirectory)
            defer { mix.delete() }
            let segments = try await PickyMeetingAppleTranscriber.transcribe(mix: mix, locale: locale())
            return PickyMeetingTranscriptionOutput(
                durationMs: mix.durationMs,
                sentSeconds: 0,
                segments: segments.map { segment in
                    var named = segment
                    named.speaker = PickyMeetingSpeakerAttribution.speaker(
                        from: Double(segment.startMs) / 1_000,
                        to: Double(segment.endMs) / 1_000,
                        envelopes: mix.speakerEnvelopes
                    )
                    return named
                }
            )
        }
    }
}
