//
//  PickyMeetingAudioMixdown.swift
//  Picky
//
//  Reads meeting audio the way transcription needs it: every file as 16 kHz mono, the tracks added into one mix on
//  disk, and a coarse loudness envelope per track and for the mix. Nothing holds a whole recording in memory.
//

import AVFoundation
import CoreMedia
import Foundation

/// A temporary 16-bit PCM mix plus what the planner and the speaker attribution need. `delete()` when done.
nonisolated struct PickyMeetingMixdown: Sendable {
    let url: URL
    let frames: Int
    let mixEnvelope: PickyMeetingLevelEnvelope
    /// The recorded tracks' levels (empty for a single imported file, which has no speakers to tell apart).
    let speakerEnvelopes: [PickyMeetingTrackRole: PickyMeetingLevelEnvelope]

    var seconds: TimeInterval { Double(frames) / PickyMeetingAudio.sampleRate }
    var durationMs: Int { Int((seconds * 1_000).rounded()) }

    func delete() {
        try? FileManager.default.removeItem(at: url)
    }
}

/// Any file AVFoundation opens (audio, or the first audio track of a video) as 16 kHz mono blocks.
nonisolated final class PickyMeetingAudioDecoder {
    private let reader: AVAssetReader
    private let output: AVAssetReaderTrackOutput
    private var leftover: [Float] = []
    private var finished = false

    init(url: URL) async throws {
        let asset = AVURLAsset(url: url)
        let track: AVAssetTrack?
        do {
            track = try await asset.loadTracks(withMediaType: .audio).first
        } catch {
            throw PickyMeetingTranscriptionError.unreadableAudio("\(url.lastPathComponent): \(error.localizedDescription)")
        }
        guard let track else { throw PickyMeetingTranscriptionError.unreadableAudio("\(url.lastPathComponent) has no audio track") }
        do {
            reader = try AVAssetReader(asset: asset)
        } catch {
            throw PickyMeetingTranscriptionError.unreadableAudio("\(url.lastPathComponent): \(error.localizedDescription)")
        }
        output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: PickyMeetingAudio.sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsNonInterleaved: false,
            AVLinearPCMIsBigEndianKey: false,
        ])
        reader.add(output)
        guard reader.startReading() else {
            throw PickyMeetingTranscriptionError.unreadableAudio("\(url.lastPathComponent): \(reader.error?.localizedDescription ?? "cannot read")")
        }
    }

    /// Up to `count` samples; fewer at the end, empty once the file is done.
    func next(_ count: Int) throws -> [Float] {
        while leftover.count < count, !finished {
            guard let buffer = output.copyNextSampleBuffer() else {
                finished = true
                if reader.status == .failed {
                    throw PickyMeetingTranscriptionError.unreadableAudio(reader.error?.localizedDescription ?? "read failed")
                }
                break
            }
            guard let block = buffer.dataBuffer else { continue }
            let length = CMBlockBufferGetDataLength(block)
            var chunk = [Float](repeating: 0, count: length / MemoryLayout<Float>.size)
            chunk.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!) }
            leftover += chunk
        }
        let take = min(count, leftover.count)
        let block = Array(leftover.prefix(take))
        leftover.removeFirst(take)
        return block
    }
}

nonisolated enum PickyMeetingAudioMixer {
    static let blockSamples = Int(PickyMeetingAudio.sampleRate) // one second

    /// Adds the files into one 16-bit mono 16 kHz CAF inside `directory`.
    @concurrent
    static func mix(_ files: [PickyMeetingTrackFile], in directory: URL) async throws -> PickyMeetingMixdown {
        guard !files.isEmpty else { throw PickyMeetingTranscriptionError.unreadableAudio("no audio files") }
        var decoders: [(role: PickyMeetingTrackRole, decoder: PickyMeetingAudioDecoder)] = []
        for file in files { decoders.append((file.role, try await PickyMeetingAudioDecoder(url: file.url))) }

        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("mix-\(UUID().uuidString).caf")
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: PickyMeetingAudio.sampleRate, channels: 1, interleaved: false)!
        let output: AVAudioFile
        do {
            output = try AVAudioFile(
                forWriting: url,
                settings: [
                    AVFormatIDKey: kAudioFormatLinearPCM,
                    AVSampleRateKey: PickyMeetingAudio.sampleRate,
                    AVNumberOfChannelsKey: 1,
                    AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsFloatKey: false,
                ],
                commonFormat: .pcmFormatFloat32,
                interleaved: false
            )
        } catch {
            throw PickyMeetingTranscriptionError.failed("cannot write the mix: \(error.localizedDescription)")
        }

        var mixEnvelope = PickyMeetingLevelEnvelope()
        var trackEnvelopes: [PickyMeetingTrackRole: PickyMeetingLevelEnvelope] = [:]
        var frames = 0
        do {
            while true {
                try Task.checkCancellation()
                var mixed: [Float] = []
                for (role, decoder) in decoders {
                    let block = try decoder.next(blockSamples)
                    guard !block.isEmpty else { continue }
                    if role != .original { trackEnvelopes[role, default: PickyMeetingLevelEnvelope()].append(block) }
                    if mixed.count < block.count { mixed += [Float](repeating: 0, count: block.count - mixed.count) }
                    for index in block.indices { mixed[index] += block[index] }
                }
                if mixed.isEmpty { break }
                for index in mixed.indices { mixed[index] = max(-1, min(1, mixed[index])) }
                mixEnvelope.append(mixed)
                guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(mixed.count)) else { break }
                buffer.frameLength = AVAudioFrameCount(mixed.count)
                mixed.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress!, count: mixed.count) }
                try output.write(from: buffer)
                frames += mixed.count
            }
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
        guard frames > 0 else {
            try? FileManager.default.removeItem(at: url)
            throw PickyMeetingTranscriptionError.unreadableAudio("the audio is empty")
        }
        return PickyMeetingMixdown(url: url, frames: frames, mixEnvelope: mixEnvelope, speakerEnvelopes: trackEnvelopes)
    }

    /// The part of the mix from `start` seconds on, as a mix of its own (for a recognizer that should skip what is done).
    /// The envelopes stay the whole recording's, so times of a transcript of the slice plus `start` match them.
    @concurrent
    static func slice(_ mix: PickyMeetingMixdown, from start: TimeInterval, in directory: URL) async throws -> PickyMeetingMixdown {
        let input = try AVAudioFile(forReading: mix.url)
        let first = AVAudioFramePosition(max(0, start) * PickyMeetingAudio.sampleRate)
        guard input.length > first else { throw PickyMeetingTranscriptionError.failed("empty audio slice") }
        input.framePosition = first
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("mix-\(UUID().uuidString).caf")
        let output = try AVAudioFile(
            forWriting: url,
            settings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: PickyMeetingAudio.sampleRate,
                AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false,
            ],
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
        guard let buffer = AVAudioPCMBuffer(pcmFormat: input.processingFormat, frameCapacity: 16_384) else {
            try? FileManager.default.removeItem(at: url)
            throw PickyMeetingTranscriptionError.failed("no audio buffer")
        }
        var written = 0
        do {
            while input.framePosition < input.length {
                try Task.checkCancellation()
                buffer.frameLength = 0
                try input.read(into: buffer, frameCount: 16_384)
                if buffer.frameLength == 0 { break }
                try output.write(from: buffer)
                written += Int(buffer.frameLength)
            }
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
        return PickyMeetingMixdown(url: url, frames: written, mixEnvelope: mix.mixEnvelope, speakerEnvelopes: mix.speakerEnvelopes)
    }

    /// Encodes `start..<end` seconds of the mix as AAC 16 kHz mono 32 kbit/s m4a, the shape Groq gets (17 MB an hour).
    @concurrent
    static func encodeAAC(_ mix: PickyMeetingMixdown, from start: TimeInterval, to end: TimeInterval, into destination: URL) async throws {
        let input = try AVAudioFile(forReading: mix.url)
        let first = AVAudioFramePosition(max(0, start) * PickyMeetingAudio.sampleRate)
        let last = min(input.length, AVAudioFramePosition(end * PickyMeetingAudio.sampleRate))
        guard last > first else { throw PickyMeetingTranscriptionError.failed("empty audio slice") }
        input.framePosition = first
        try? FileManager.default.removeItem(at: destination)
        let writer = try AVAudioFile(
            forWriting: destination,
            settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: PickyMeetingAudio.sampleRate,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: PickyMeetingAudio.archiveBitRate,
            ],
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
        guard let buffer = AVAudioPCMBuffer(pcmFormat: input.processingFormat, frameCapacity: 16_384) else {
            throw PickyMeetingTranscriptionError.failed("no audio buffer")
        }
        var remaining = last - first
        while remaining > 0 {
            try Task.checkCancellation()
            let count = AVAudioFrameCount(min(remaining, 16_384))
            buffer.frameLength = 0
            try input.read(into: buffer, frameCount: count)
            if buffer.frameLength == 0 { break }
            try writer.write(from: buffer)
            remaining -= AVAudioFramePosition(buffer.frameLength)
        }
    }
}
