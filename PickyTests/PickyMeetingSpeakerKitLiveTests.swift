//
//  PickyMeetingSpeakerKitLiveTests.swift
//  PickyTests
//
//  Real SpeakerKit on spoken audio, through the diarizer meetings use. Skipped unless `PICKY_LIVE_SPEAKERKIT_MODELS`
//  names a folder for the models (pass it as `TEST_RUNNER_PICKY_LIVE_SPEAKERKIT_MODELS=...` to xcodebuild): the first run
//  downloads them (about 11 MB) from Hugging Face at the pinned commit, later runs read them from there. The two voices are
//  macOS `say` voices (Samantha and Fred), so the check needs no recording of a real meeting.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

struct PickyMeetingSpeakerKitLiveTests {
    private static let modelFolder = ProcessInfo.processInfo.environment["PICKY_LIVE_SPEAKERKIT_MODELS"]

    /// One line from each voice, as 16 kHz mono samples.
    private func spokenExchange(in folder: URL) throws -> [Float] {
        let lines = [
            ("Samantha", "We should ship the meeting notes before Friday, and then review the speaker labels with the design team."),
            ("Fred", "I can take the speaker labels. Let me check the long recordings first, the ones from last week's planning call."),
        ]
        var samples: [Float] = []
        for (index, (voice, text)) in lines.enumerated() {
            let url = folder.appendingPathComponent("line-\(index).caf")
            let say = Process()
            say.executableURL = URL(fileURLWithPath: "/usr/bin/say")
            say.arguments = ["-v", voice, "-o", url.path, "--file-format=caff", "--data-format=LEF32@16000", text]
            try say.run()
            say.waitUntilExit()
            try #require(say.terminationStatus == 0)
            let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
            try file.read(into: buffer)
            samples += UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))
            samples += [Float](repeating: 0, count: 8_000)
        }
        return samples
    }

    /// Cancelling a meeting's transcription (the Host's cancel, or a new run replacing it) cancels the diarization it is waiting on.
    /// The run must end soon after: transcriptions run one at a time, so a diarization that goes on to the end of a long recording
    /// holds back the next meeting's transcript.
    @Test(.enabled(if: Self.modelFolder != nil), .timeLimit(.minutes(10)))
    func cancellingALongMeetingStopsDiarizationSoon() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingSpeakerKitLiveTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let diarizer = PickyMeetingSpeakerKitDiarizer(modelDirectory: URL(fileURLWithPath: try #require(Self.modelFolder)))
        let exchange = try spokenExchange(in: folder)

        // The models download and compile here, outside the timed part, and they hear both voices.
        let turns = try await diarizer.voiceTurns(samples: exchange, speakerCount: nil)
        #expect(Set(turns.map(\.voice)).count == 2)

        // A 40-minute meeting, which the diarizer takes about 17 seconds for on an M-series Mac (2026-12-19).
        let meeting = Array(repeating: exchange, count: 40 * 60 * 16_000 / exchange.count).flatMap { $0 }
        let started = ContinuousClock.now
        let run = Task { try await diarizer.voiceTurns(samples: meeting, speakerCount: nil) }
        // Past the model load (under a second once compiled): diarization is under way.
        try await Task.sleep(for: .seconds(3))
        let cancelled = ContinuousClock.now
        run.cancel()
        let result = await run.result
        let stopping = cancelled.duration(to: .now)
        print("speakerkit live: cancelled \(started.duration(to: cancelled)) after the start, stopped \(stopping) later")

        let outcome = switch result {
        case .success(let turns): "finished with \(turns.count) turns"
        case .failure(let error): error is CancellationError ? "cancelled" : String(describing: error)
        }
        #expect(outcome == "cancelled")
        #expect(stopping < .seconds(3))
    }
}
