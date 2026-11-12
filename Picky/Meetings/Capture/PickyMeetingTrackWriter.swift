//
//  PickyMeetingTrackWriter.swift
//  Picky
//
//  Writes one captured track as ADTS AAC, 16 kHz mono, 32 kbit/s, while recording. ADTS is the one compressed
//  format that stays readable after `kill -9` (plan 8.6: a crash loses at most half a second), so a crash costs
//  almost nothing. The finished recording is converted to m4a by `PickyMeetingCaptureArchive`.
//

import AVFoundation
import Foundation

/// Used on the capture queue only.
nonisolated final class PickyMeetingTrackWriter {
    /// A hole in the stream longer than this is filled with silence so the track keeps the shared timeline.
    static let gapTolerance = 0.05

    let url: URL
    private var file: AVAudioFile?
    private var converter: AVAudioConverter?
    private var converterSource: AVAudioFormat?
    private let outputFormat: AVAudioFormat
    /// Samples written so far, padding included.
    private(set) var writtenSamples = 0
    /// Samples that came from the stream (a track that only got padding has nothing worth keeping).
    private(set) var capturedSamples = 0

    init(url: URL) throws {
        self.url = url
        outputFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: PickyMeetingAudio.sampleRate, channels: 1, interleaved: false)!
        file = try AVAudioFile(
            forWriting: url,
            settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: PickyMeetingAudio.sampleRate,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: PickyMeetingAudio.archiveBitRate,
            ],
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
    }

    /// Converts `buffer` to 16 kHz mono and appends it at `position` seconds. The returned samples (silence for a gap,
    /// then the audio) start at `start` on the track's timeline.
    func append(_ buffer: AVAudioPCMBuffer, position: TimeInterval) throws -> (start: Int, samples: [Float]) {
        var samples = try convert(buffer)
        let captured = samples.count
        let target = Int((position * PickyMeetingAudio.sampleRate).rounded())
        let start = writtenSamples
        if writtenSamples == 0 || Double(target - writtenSamples) / PickyMeetingAudio.sampleRate > Self.gapTolerance {
            let gap = target - writtenSamples
            if gap > 0 { samples.insert(contentsOf: [Float](repeating: 0, count: gap), at: 0) }
        }
        capturedSamples += captured
        try write(samples)
        return (start, samples)
    }

    /// Silence up to `seconds`, so every track ends together. Nothing to add when the track is already that long.
    func pad(toSeconds seconds: TimeInterval) throws -> (start: Int, samples: [Float])? {
        let missing = Int((seconds * PickyMeetingAudio.sampleRate).rounded()) - writtenSamples
        guard missing > 0 else { return nil }
        let start = writtenSamples
        let silence = [Float](repeating: 0, count: missing)
        try write(silence)
        return (start, silence)
    }

    func close() {
        file = nil
    }

    private func write(_ samples: [Float]) throws {
        guard let file, !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: AVAudioFrameCount(samples.count)) else { return }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
        try file.write(from: buffer)
        writtenSamples += samples.count
    }

    private func convert(_ input: AVAudioPCMBuffer) throws -> [Float] {
        if converterSource != input.format {
            guard let made = AVAudioConverter(from: input.format, to: outputFormat) else {
                throw PickyMeetingCaptureError.captureFailed("cannot convert \(input.format) to 16 kHz mono")
            }
            converter = made
            converterSource = input.format
        }
        guard let converter else { return [] }
        let ratio = PickyMeetingAudio.sampleRate / input.format.sampleRate
        let capacity = AVAudioFrameCount(Double(input.frameLength) * ratio) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return [] }
        var supplied = false
        var conversionError: NSError?
        let status = converter.convert(to: output, error: &conversionError) { _, inputStatus in
            if supplied {
                inputStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            inputStatus.pointee = .haveData
            return input
        }
        if status == .error {
            throw PickyMeetingCaptureError.captureFailed(conversionError?.localizedDescription ?? "audio conversion failed")
        }
        guard output.frameLength > 0, let channel = output.floatChannelData?[0] else { return [] }
        return Array(UnsafeBufferPointer(start: channel, count: Int(output.frameLength)))
    }
}
