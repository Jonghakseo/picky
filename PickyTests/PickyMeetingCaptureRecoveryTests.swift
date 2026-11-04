//
//  PickyMeetingCaptureRecoveryTests.swift
//  PickyTests
//
//  A recording the app never stopped (quit, crash, `kill -9`) must not lose its audio: the ADTS tracks left in
//  `recording/` become the m4a files in `audio/` (plan 5.1, 8.6).
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

struct PickyMeetingCaptureRecoveryTests {
    private func makeFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingCaptureRecoveryTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("recording"), withIntermediateDirectories: true)
        return folder
    }

    /// `seconds` of a 440 Hz tone as 48 kHz mono, the shape a microphone buffer arrives in.
    private func tone(seconds: Double, amplitude: Float = 0.3) -> AVAudioPCMBuffer {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 1, interleaved: false)!
        let frames = AVAudioFrameCount(seconds * 48_000)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        buffer.frameLength = frames
        for index in 0..<Int(frames) { buffer.floatChannelData![0][index] = amplitude * sin(Float(index) * 2 * .pi * 440 / 48_000) }
        return buffer
    }

    /// Writes a track the way the recorder does, in 0.5 s buffers, then drops the writer without a clean stop.
    private func writeTrack(_ role: PickyMeetingTrackRole, in folder: URL, seconds: Double, startingAt first: Double = 0) throws {
        let layout = PickyMeetingFolderLayout(folder: folder)
        let writer = try PickyMeetingTrackWriter(url: layout.adts(role))
        var position = first
        while position < first + seconds {
            _ = try writer.append(tone(seconds: 0.5), position: position)
            position += 0.5
        }
        writer.close()
    }

    private func truncate(_ url: URL, by bytes: Int) throws {
        let size = try #require(FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int)
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(size - bytes))
        try handle.close()
    }

    @Test func aCutOffRecordingBecomesPlayableM4AWithTheAudioThatWasWritten() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        try writeTrack(.system, in: folder, seconds: 6)
        try writeTrack(.mic, in: folder, seconds: 6)
        let layout = PickyMeetingFolderLayout(folder: folder)
        try truncate(layout.adts(.system), by: 40) // the last frame was half written when the process died
        try truncate(layout.adts(.mic), by: 40)

        let result = try #require(try await PickyMeetingCaptureRecovery.recover(folder: folder))

        #expect(result.interrupted)
        #expect(result.files.map(\.role) == [.system, .mic])
        // Almost all of the six seconds survive; only the cut-off frame is lost.
        #expect(abs(Double(result.durationMs) / 1_000 - 6) < 0.3)
        for file in result.files {
            #expect(file.url == layout.archived(file.role))
            let reread = try AVAudioFile(forReading: file.url)
            #expect(abs(Double(reread.length) / reread.processingFormat.sampleRate - 6) < 0.3)
            #expect(file.bytes > 0)
        }
        #expect(!FileManager.default.fileExists(atPath: layout.adts(.system).path))
        #expect(!FileManager.default.fileExists(atPath: layout.recording.path))
    }

    @Test func aFolderWithNothingLeftoverHasNothingToRecover() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }

        #expect(try await PickyMeetingCaptureRecovery.recover(folder: folder) == nil)
    }

    @Test func aTrackThatNeverGotAudioLeavesNothingToRecoverAndNoLeftovers() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        // The app died right after creating the files.
        FileManager.default.createFile(atPath: layout.adts(.system).path, contents: Data())
        FileManager.default.createFile(atPath: layout.adts(.mic).path, contents: Data())

        #expect(try await PickyMeetingCaptureRecovery.recover(folder: folder) == nil)
        #expect(!FileManager.default.fileExists(atPath: layout.recording.path))
    }

    @Test func aTrackThatHeardNothingDoesNotHideTheOneThatDid() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        try writeTrack(.system, in: folder, seconds: 3)
        FileManager.default.createFile(atPath: layout.adts(.mic).path, contents: Data())

        let result = try #require(try await PickyMeetingCaptureRecovery.recover(folder: folder))

        #expect(result.files.map(\.role) == [.system])
        #expect(abs(Double(result.durationMs) / 1_000 - 3) < 0.3)
    }

    @Test func aTrackThatStartsLateIsPaddedWithSilenceSoBothTracksShareOneTimeline() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        // The microphone's first sample arrives 2 s after the system audio's.
        try writeTrack(.system, in: folder, seconds: 4)
        try writeTrack(.mic, in: folder, seconds: 2, startingAt: 2)

        let result = try #require(try await PickyMeetingCaptureRecovery.recover(folder: folder))

        let durations = Dictionary(uniqueKeysWithValues: result.files.map { ($0.role, Double($0.durationMs) / 1_000) })
        #expect(abs((durations[.system] ?? 0) - 4) < 0.3)
        #expect(abs((durations[.mic] ?? 0) - 4) < 0.3)
    }
}
