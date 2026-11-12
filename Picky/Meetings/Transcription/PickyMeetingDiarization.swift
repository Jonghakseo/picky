//
//  PickyMeetingDiarization.swift
//  Picky
//
//  On-device speaker diarization after the final transcript (Argmax SpeakerKit, pyannote community-1 in Core ML). It runs on
//  the recording mixed down in memory, whichever transcriber wrote the text, and only adds voices: when it fails, the
//  transcript goes to the Host as it was. The models (about 11 MB) come from Hugging Face at a pinned revision the first time
//  and stay under Application Support; a run without them, offline for instance, is a run without voices.
//

import Foundation
import OSLog
import SpeakerKit

nonisolated protocol PickyMeetingDiarizing: Sendable {
    /// The voices in 16 kHz mono `samples`: exactly `speakerCount` of them when it is given, as many as the diarizer hears otherwise.
    func voiceTurns(samples: [Float], speakerCount: Int?) async throws -> [PickyMeetingVoiceTurn]
}

/// Wraps the transcriber: transcribes, then puts voices on the lines (`PickyMeetingVoiceAttribution`).
nonisolated struct PickyMeetingDiarizingTranscriber: PickyMeetingTranscribing {
    let transcriber: any PickyMeetingTranscribing
    let diarizer: any PickyMeetingDiarizing

    private static let log = Logger(subsystem: "com.jonghakseo.picky", category: "meeting.diarization")

    func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput {
        var output = try await transcriber.transcribe(job)
        guard !output.segments.isEmpty else { return output }
        let started = Date()
        do {
            let samples = try await PickyMeetingAudioMixer.samples(job.files)
            let turns = try await diarizer.voiceTurns(samples: samples, speakerCount: job.speakerCount)
            output.segments = PickyMeetingVoiceAttribution.apply(turns, to: output.segments)
            let voices = Set(output.segments.compactMap(\.voice)).count
            Self.log.info("meeting diarization run=\(job.runID, privacy: .public) asked=\(job.speakerCount ?? 0) voices=\(voices) seconds=\(Date().timeIntervalSince(started), format: .fixed(precision: 1))")
        } catch {
            if Task.isCancelled || error is CancellationError { throw CancellationError() }
            Self.log.error("meeting diarization skipped run=\(job.runID, privacy: .public): \(String(describing: error), privacy: .public)")
        }
        return output
    }
}

/// SpeakerKit with the settings the meeting PoC chose (docs/meeting-mode-plan.md 8.8): clustering threshold 0.4, overlapping
/// turns kept. Without a count the threshold decides how many voices there are; with one, SpeakerKit clusters again into exactly
/// that many when the threshold found another number.
nonisolated struct PickyMeetingSpeakerKitDiarizer: PickyMeetingDiarizing {
    static let clusterDistanceThreshold: Float = 0.4
    static let modelRepository = "argmaxinc/speakerkit-coreml"
    /// The Hugging Face commit of the models. Change it together with the argmax-oss-swift version (third-party/watchlist.json).
    static let modelRevision = "556fc52a13327837688f02289457cded017802e9"

    let modelDirectory: URL

    static func live() -> PickyMeetingSpeakerKitDiarizer {
        PickyMeetingSpeakerKitDiarizer(
            modelDirectory: PickyAppSupport.defaultRoot().appendingPathComponent("Models", isDirectory: true)
                .appendingPathComponent("SpeakerKit", isDirectory: true)
        )
    }

    func voiceTurns(samples: [Float], speakerCount: Int?) async throws -> [PickyMeetingVoiceTurn] {
        try FileManager.default.createDirectory(at: modelDirectory, withIntermediateDirectories: true)
        let config = PyannoteConfig(
            downloadBase: modelDirectory.path,
            modelRepo: Self.modelRepository,
            download: true,
            downloadRevision: Self.modelRevision,
            load: false,
            verbose: false
        )
        // Loaded for this run only; the models leave memory with it.
        let speakerKit = try await SpeakerKit(config)
        let options = PyannoteDiarizationOptions(
            numberOfSpeakers: speakerCount,
            clusterDistanceThreshold: Self.clusterDistanceThreshold,
            useExclusiveReconciliation: false
        )
        let result = try await speakerKit.diarize(audioArray: samples, options: options)
        return result.segments.compactMap { segment in
            guard let voice = segment.speaker.speakerId, segment.endTime > segment.startTime else { return nil }
            return PickyMeetingVoiceTurn(
                startMs: Int((Double(segment.startTime) * 1_000).rounded()),
                endMs: Int((Double(segment.endTime) * 1_000).rounded()),
                voice: voice
            )
        }
    }
}

extension PickyMeetingAudioMixer {
    /// The files added into one 16 kHz mono recording in memory (about 230 MB an hour), as the diarizer takes it.
    @concurrent
    static func samples(_ files: [PickyMeetingTrackFile]) async throws -> [Float] {
        guard !files.isEmpty else { throw PickyMeetingTranscriptionError.unreadableAudio("no audio files") }
        var decoders: [PickyMeetingAudioDecoder] = []
        for file in files { decoders.append(try await PickyMeetingAudioDecoder(url: file.url)) }
        var samples: [Float] = []
        samples.reserveCapacity(Int(Double(files.map(\.durationMs).max() ?? 0) / 1_000 * PickyMeetingAudio.sampleRate))
        while true {
            try Task.checkCancellation()
            var mixed: [Float] = []
            for decoder in decoders {
                let block = try decoder.next(blockSamples)
                guard !block.isEmpty else { continue }
                if mixed.count < block.count { mixed += [Float](repeating: 0, count: block.count - mixed.count) }
                for index in block.indices { mixed[index] += block[index] }
            }
            if mixed.isEmpty { break }
            for index in mixed.indices { mixed[index] = max(-1, min(1, mixed[index])) }
            samples += mixed
        }
        return samples
    }
}
