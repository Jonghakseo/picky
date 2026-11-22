//
//  PickyConversationTracksTests.swift
//  PickyTests
//
//  "Continue the conversation" keeps the whole recording (docs/virtual-meeting-implementation.md 6.3): the new tracks start
//  with the meeting's archived audio, so both a clean stop and recovery after a crash leave one m4a per track holding the
//  earlier part and the new one on one timeline.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

struct PickyConversationTracksTests {
    private func makeFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("PickyConversationTracksTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    private func tone(seconds: Double, amplitude: Float = 0.3) -> AVAudioPCMBuffer {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 1, interleaved: false)!
        let frames = AVAudioFrameCount(seconds * 48_000)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        buffer.frameLength = frames
        for index in 0..<Int(frames) { buffer.floatChannelData![0][index] = amplitude * sin(Float(index) * 2 * .pi * 440 / 48_000) }
        return buffer
    }

    /// A finished first conversation: `audio/system.m4a` and `audio/mic.m4a` of `seconds` each.
    private func recordFirstPart(in folder: URL, seconds: Double) async throws {
        let layout = PickyMeetingFolderLayout(folder: folder)
        let writers = try PickyConversationTracks.openSynchronously(layout, offset: 0)
        for writer in writers.values {
            var position = 0.0
            while position < seconds {
                _ = try writer.append(tone(seconds: 0.5), position: position)
                position += 0.5
            }
            writer.close()
        }
        _ = try await PickyMeetingCaptureArchive.archiveRecording(layout)
    }

    /// Each AAC encode keeps its encoder priming (about 0.13 s at 16 kHz) when the ADTS track is read back, as in every
    /// meeting recording; lengths are compared within that.
    private let codecSlack = 0.3

    private func seconds(of url: URL) throws -> Double {
        try PickyMeetingCaptureArchive.duration(of: url)
    }

    @Test func aContinuedConversationsTracksHoldTheEarlierPartAndTheNewOne() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        try await recordFirstPart(in: folder, seconds: 2)

        let writers = try PickyConversationTracks.openSynchronously(layout, offset: 2)
        for writer in writers.values {
            _ = try writer.append(tone(seconds: 1), position: 2)
            writer.close()
        }
        let files = try await PickyMeetingCaptureArchive.archiveRecording(layout)

        #expect(files.map(\.role) == [.system, .mic])
        for file in files {
            let length = try seconds(of: file.url)
            #expect(abs(length - 3) < codecSlack, "\(file.role) is \(length) s")
        }
        #expect(!FileManager.default.fileExists(atPath: layout.recording.path))
    }

    @Test func aCrashDuringTheContinuedConversationStillRecoversTheEarlierPart() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        try await recordFirstPart(in: folder, seconds: 2)

        let writers = try PickyConversationTracks.openSynchronously(layout, offset: 2)
        for writer in writers.values {
            _ = try writer.append(tone(seconds: 1.5), position: 2)
            writer.close() // the app dies here: nothing archives
        }

        let recovered = try #require(try await PickyMeetingCaptureRecovery.recover(folder: folder))

        #expect(recovered.interrupted)
        #expect(abs(Double(recovered.durationMs) / 1_000 - 3.5) < 0.2)
    }

    @Test func aContinuedConversationLinesUpWithTheLengthTheHostGave() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        try await recordFirstPart(in: folder, seconds: 2)

        // The Host says the meeting is 3 s long (its own count); the new audio starts there, after silence.
        let writers = try PickyConversationTracks.openSynchronously(layout, offset: 3)
        for writer in writers.values {
            #expect(abs(Double(writer.writtenSamples) / PickyMeetingAudio.sampleRate - 3) < 0.01)
            _ = try writer.append(tone(seconds: 1), position: 3)
            writer.close()
        }
        let files = try await PickyMeetingCaptureArchive.archiveRecording(layout)

        for file in files {
            let length = try seconds(of: file.url)
            #expect(abs(length - 4) < codecSlack, "\(file.role) is \(length) s")
        }
    }

    @Test func anUnfinishedRecordingIsNotOverwritten() async throws {
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        let first = try PickyConversationTracks.openSynchronously(layout, offset: 0)
        for writer in first.values { writer.close() }

        #expect(throws: PickyMeetingCaptureError.self) {
            _ = try PickyConversationTracks.openSynchronously(layout, offset: 0)
        }
    }

    @Test func archivedAudioTheHostNeverHeardOfIsKeptAndTheConversationGoesOnAfterIt() async throws {
        // The first conversation's 2 s were archived, but its `finished` report never reached the Host, which still counts 0 s.
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        try await recordFirstPart(in: folder, seconds: 2)

        let opened = try await PickyConversationTracks.open(layout, offset: 0)

        #expect(abs(opened.offset - 2) < codecSlack, "starts at \(opened.offset) s")
        for writer in opened.writers.values {
            _ = try writer.append(tone(seconds: 1), position: opened.offset)
            writer.close()
        }
        let files = try await PickyMeetingCaptureArchive.archiveRecording(layout)
        for file in files {
            let length = try seconds(of: file.url)
            #expect(abs(length - (opened.offset + 1)) < codecSlack, "\(file.role) is \(length) s")
        }
    }

    @Test func aLeftoverRecordingIsArchivedFirstAndTheConversationGoesOnAfterIt() async throws {
        // A continued conversation died (or failed to archive) after 1.5 s more; the Host still counts the 2 s it knew of.
        let folder = try makeFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let layout = PickyMeetingFolderLayout(folder: folder)
        try await recordFirstPart(in: folder, seconds: 2)
        let crashed = try PickyConversationTracks.openSynchronously(layout, offset: 2)
        for writer in crashed.values {
            _ = try writer.append(tone(seconds: 1.5), position: 2)
            writer.close()
        }

        let opened = try await PickyConversationTracks.open(layout, offset: 2)

        #expect(abs(opened.offset - 3.5) < codecSlack, "starts at \(opened.offset) s")
        for writer in opened.writers.values {
            _ = try writer.append(tone(seconds: 1), position: opened.offset)
            writer.close()
        }
        let files = try await PickyMeetingCaptureArchive.archiveRecording(layout)
        for file in files {
            let length = try seconds(of: file.url)
            #expect(abs(length - (opened.offset + 1)) < codecSlack, "\(file.role) is \(length) s")
        }
    }
}
