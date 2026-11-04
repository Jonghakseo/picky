//
//  PickyMeetingTranscriptionFlowTests.swift
//  PickyTests
//
//  The Groq final transcript from audio files to segments, with Groq's HTTP answer faked: what gets uploaded, who
//  is named as speaking, what the budget records, and that a spent share stops the upload before it starts.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

struct PickyMeetingTranscriptionFlowTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        private(set) var bodies: [Data] = []
        func add(_ request: URLRequest) {
            lock.lock(); defer { lock.unlock() }
            bodies.append(request.httpBody ?? Data())
        }
    }

    private func makeDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingTranscriptionFlowTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// A 16 kHz mono file where `loud` seconds ranges hold a tone and the rest is silent.
    private func writeTrack(_ url: URL, seconds: Double, loud: [ClosedRange<Double>]) throws {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
        let file = try AVAudioFile(
            forWriting: url,
            settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false],
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
        let frames = Int(seconds * 16_000)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))!
        buffer.frameLength = AVAudioFrameCount(frames)
        for index in 0..<frames {
            let time = Double(index) / 16_000
            buffer.floatChannelData![0][index] = loud.contains { $0.contains(time) } ? 0.3 * sin(Float(index) * 2 * .pi * 440 / 16_000) : 0
        }
        try file.write(from: buffer)
    }

    private func makeTranscriber(budget: PickyGroqAudioBudget, directory: URL, recorder: Recorder) -> PickyMeetingGroqTranscriber {
        let answer = Data("""
        {"text": "안녕 네", "segments": [
          {"start": 0.1, "end": 1.8, "text": " 안녕하세요", "no_speech_prob": 0.01},
          {"start": 2.2, "end": 3.8, "text": " 네 알겠습니다", "no_speech_prob": 0.02}]}
        """.utf8)
        let client = PickyGroqTranscriptionClient(
            send: { request in
                recorder.add(request)
                return (answer, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
            },
            sleep: { _ in },
            now: { Date(timeIntervalSince1970: 1_800_000_000) }
        )
        let configuration = PickyMeetingGroqConfiguration(baseURL: URL(string: "https://api.groq.com/openai")!, apiKey: { "key" }, languageSetting: { "ko" })
        return PickyMeetingGroqTranscriber(
            configuration: configuration,
            budget: budget,
            client: client,
            progress: PickyGroqProgressStore(directory: directory.appendingPathComponent("progress")),
            workDirectory: directory.appendingPathComponent("work"),
            now: { Date(timeIntervalSince1970: 1_800_000_000) }
        )
    }

    private func makeJob(in directory: URL) throws -> PickyMeetingTranscriptionJob {
        let system = directory.appendingPathComponent("system.caf")
        let mic = directory.appendingPathComponent("mic.caf")
        // The user talks during the first two seconds, the other side during the last two.
        try writeTrack(mic, seconds: 4, loud: [0.0...2.0])
        try writeTrack(system, seconds: 4, loud: [2.0...4.0])
        return PickyMeetingTranscriptionJob(
            runID: "run-1",
            transcriber: "groq:whisper-large-v3-turbo",
            files: [PickyMeetingTrackFile(role: .system, url: system), PickyMeetingTrackFile(role: .mic, url: mic)],
            vocabulary: ["서종학", "Picky"]
        )
    }

    @Test func aShortMeetingGoesUpInOneRequestAndSegmentsGetSpeakersFromTheTracks() async throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let budget = PickyGroqAudioBudget(fileURL: directory.appendingPathComponent("usage.json"), now: now)
        let recorder = Recorder()
        let transcriber = makeTranscriber(budget: budget, directory: directory, recorder: recorder)

        let output = try await transcriber.transcribe(model: "whisper-large-v3-turbo", job: try makeJob(in: directory))

        #expect(recorder.bodies.count == 1)
        let body = String(decoding: recorder.bodies[0], as: UTF8.self)
        #expect(body.contains("verbose_json"))
        #expect(body.contains("서종학, Picky"))
        #expect(output.segments.map(\.text) == ["안녕하세요", "네 알겠습니다"])
        #expect(output.segments.map(\.speaker) == [.me, .them])
        #expect(abs(Double(output.durationMs) - 4_000) < 100)
        #expect(output.sentSeconds > 3.5 && output.sentSeconds < 4.5)
        // A request this short is still billed ten seconds, and the meeting's share shrinks by that.
        #expect(budget.meetingAllowance(now: now) == .available(seconds: 4_790))
    }

    @Test func aSpentMeetingShareStopsTheUploadBeforeAnythingIsSent() async throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let budget = PickyGroqAudioBudget(fileURL: directory.appendingPathComponent("usage.json"), now: now)
        budget.record(seconds: 4_800, kind: .meeting, at: now.addingTimeInterval(-600))
        let recorder = Recorder()
        let transcriber = makeTranscriber(budget: budget, directory: directory, recorder: recorder)

        await #expect(throws: PickyMeetingTranscriptionError.groqBudget(resumeAt: now.addingTimeInterval(3_000))) {
            try await transcriber.transcribe(model: "whisper-large-v3-turbo", job: try makeJob(in: directory))
        }
        #expect(recorder.bodies.isEmpty)
    }

    @Test func aMissingGroqKeyIsATypedError() async throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let configuration = PickyMeetingGroqConfiguration(baseURL: URL(string: "https://api.groq.com/openai")!, apiKey: { nil }, languageSetting: { nil })
        let transcriber = PickyMeetingGroqTranscriber(
            configuration: configuration,
            budget: PickyGroqAudioBudget(fileURL: directory.appendingPathComponent("usage.json"), now: now),
            client: PickyGroqTranscriptionClient(),
            progress: PickyGroqProgressStore(directory: directory),
            workDirectory: directory,
            now: { Date() }
        )

        await #expect(throws: PickyMeetingTranscriptionError.groqKeyMissing) {
            try await transcriber.transcribe(model: "whisper-large-v3", job: try makeJob(in: directory))
        }
    }

    @Test func anImportedSingleFileHasNoSpeakers() async throws {
        let directory = try makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let original = directory.appendingPathComponent("original.caf")
        try writeTrack(original, seconds: 4, loud: [0.0...4.0])
        let budget = PickyGroqAudioBudget(fileURL: directory.appendingPathComponent("usage.json"), now: now)
        let transcriber = makeTranscriber(budget: budget, directory: directory, recorder: Recorder())

        let output = try await transcriber.transcribe(
            model: "whisper-large-v3",
            job: PickyMeetingTranscriptionJob(runID: "run-2", transcriber: "groq:whisper-large-v3", files: [PickyMeetingTrackFile(role: .original, url: original)])
        )

        #expect(output.segments.count == 2)
        #expect(output.segments.allSatisfy { $0.speaker == nil })
    }
}
