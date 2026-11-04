//
//  PickyMeetingPlaybackTests.swift
//  PickyTests
//
//  The Hub's player opens a meeting's audio and moves through it. The tests never start the sound: they check what the page
//  shows (is there something to play, how long is it, where is the playhead after a seek), on short files written here.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingPlaybackTests {
    /// A silent CAF of `seconds`, written where the test can remove it.
    private func silentFile(seconds: Double, in directory: URL) throws -> String {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("\(UUID().uuidString).caf")
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true))
        let file = try AVAudioFile(forWriting: url, settings: format.settings, commonFormat: .pcmFormatInt16, interleaved: true)
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(16_000 * seconds)))
        buffer.frameLength = buffer.frameCapacity
        try file.write(from: buffer)
        return url.path
    }

    private func makeDirectory() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingPlaybackTests-\(UUID().uuidString)", isDirectory: true)
    }

    @Test func theTwoTracksOfARecordingAreOnePlayerAsLongAsTheLongerOne() async throws {
        let directory = makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let player = PickyMeetingPlayback()
        player.load(paths: [try silentFile(seconds: 2, in: directory), try silentFile(seconds: 3, in: directory)])
        await player.finishLoading()

        #expect(player.isReady && !player.isPlaying)
        #expect(abs(player.durationMs - 3_000) < 50)
        #expect(player.positionMs == 0)
    }

    @Test func openingTheFilesDoesNotHoldTheCallerAndTheAudioBecomesReadyAfterwards() async throws {
        let directory = makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let player = PickyMeetingPlayback()
        player.load(paths: [try silentFile(seconds: 2, in: directory)])

        // Nothing has opened when load returns: the lines cannot offer a seek yet.
        #expect(!player.isReady && player.durationMs == 0)
        player.seek(toMs: 500)
        #expect(player.positionMs == 0)

        await player.finishLoading()
        #expect(player.isReady && abs(player.durationMs - 2_000) < 50)
    }

    @Test func aFileThatCannotBeDecodedLeavesThePlayerUnready() async throws {
        let directory = makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let damaged = directory.appendingPathComponent("damaged.m4a")
        try Data("not audio".utf8).write(to: damaged)

        let player = PickyMeetingPlayback()
        player.load(paths: [damaged.path])
        await player.finishLoading()
        #expect(!player.isReady && player.durationMs == 0)
    }

    @Test func aSeekMovesThePlayheadAndStaysInsideTheRecording() async throws {
        let directory = makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let player = PickyMeetingPlayback()
        player.load(paths: [try silentFile(seconds: 4, in: directory)])
        await player.finishLoading()

        player.seek(toMs: 1_500)
        #expect(player.positionMs == 1_500)
        player.seek(toMs: 99_000)
        #expect(player.positionMs == player.durationMs)
        player.seek(toMs: -5)
        #expect(player.positionMs == 0)
        player.seek(toFraction: 0.5)
        #expect(abs(player.positionMs - player.durationMs / 2) <= 1)
        #expect(!player.isPlaying)
    }

    @Test func filesThatAreGoneLeaveNothingToPlayAndTheOnesThatOpenStillPlay() async throws {
        let directory = makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let missing = directory.appendingPathComponent("deleted.m4a").path

        let none = PickyMeetingPlayback()
        none.load(paths: [missing])
        await none.finishLoading()
        #expect(!none.isReady && none.durationMs == 0)
        none.seek(toMs: 1_000)
        none.play()
        #expect(none.positionMs == 0 && !none.isPlaying)

        let partial = PickyMeetingPlayback()
        partial.load(paths: [missing, try silentFile(seconds: 2, in: directory)])
        await partial.finishLoading()
        #expect(partial.isReady)
    }

    @Test func openingTheSameFilesAgainKeepsThePositionAndOtherFilesStartOver() async throws {
        let directory = makeDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = try silentFile(seconds: 4, in: directory)
        let player = PickyMeetingPlayback()
        player.load(paths: [first])
        await player.finishLoading()
        player.seek(toMs: 2_000)
        player.load(paths: [first])
        await player.finishLoading()
        #expect(player.positionMs == 2_000)

        player.load(paths: [try silentFile(seconds: 2, in: directory)])

        await player.finishLoading()
        #expect(player.positionMs == 0 && abs(player.durationMs - 2_000) < 50)
    }
}
