//
//  BuddyTranscriptionAudioTestSupport.swift
//  PickyTests
//
//  Microphone buffers for transcription provider tests. Network providers
//  skip recordings with nothing at speech level, so tests that expect a
//  request feed a tone.
//

import AVFoundation

enum BuddyTranscriptionAudioTestSupport {
    /// Float32 mono buffer holding a 220 Hz tone at the given peak amplitude
    /// (0.1 is about -23 dBFS RMS, an ordinary speaking level).
    static func toneBuffer(frames: AVAudioFrameCount, sampleRate: Double = 16_000, amplitude: Float = 0.1) -> AVAudioPCMBuffer {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        buffer.frameLength = frames
        let samples = buffer.floatChannelData![0]
        for index in 0..<Int(frames) {
            samples[index] = amplitude * sin(Float(index) * 2 * .pi * 220 / Float(sampleRate))
        }
        return buffer
    }
}
