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
            let remainder = job.remainder
            let startMs = remainder?.startMs ?? 0
            var apple: [PickyMeetingTranscribedSegment] = []
            // Whatever Groq finished stays; only the recording after it goes to Apple.
            if remainder == nil || startMs + Self.minimumRemainderMilliseconds < mix.durationMs {
                if startMs > 0 {
                    let rest = try await PickyMeetingAudioMixer.slice(mix, from: Double(startMs) / 1_000, in: workDirectory)
                    defer { rest.delete() }
                    apple = try await PickyMeetingAppleTranscriber.transcribe(mix: rest, locale: locale())
                } else {
                    apple = try await PickyMeetingAppleTranscriber.transcribe(mix: mix, locale: locale())
                }
            }
            return PickyMeetingTranscriptionOutput(
                durationMs: mix.durationMs,
                sentSeconds: remainder?.sentSeconds ?? 0,
                segments: Self.combine(kept: remainder?.keptSegments ?? [], rest: apple, restStartMs: startMs).map { segment in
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

    /// A stretch this short is silence between the last Groq piece and the end; Apple has nothing to add.
    private static let minimumRemainderMilliseconds = 1_000

    /// What Groq finished, then what Apple wrote for the recording from `restStartMs` on (its times count from there), as one
    /// transcript in time order.
    static func combine(kept: [PickyMeetingTranscribedSegment], rest: [PickyMeetingTranscribedSegment], restStartMs: Int) -> [PickyMeetingTranscribedSegment] {
        let moved = rest.map { segment -> PickyMeetingTranscribedSegment in
            var shifted = segment
            shifted.startMs += restStartMs
            shifted.endMs += restStartMs
            shifted.words = segment.words.map { PickyMeetingTimedWord(startMs: $0.startMs + restStartMs, endMs: $0.endMs + restStartMs, text: $0.text) }
            return shifted
        }
        return (kept + moved).sorted { $0.startMs < $1.startMs }
    }
}
