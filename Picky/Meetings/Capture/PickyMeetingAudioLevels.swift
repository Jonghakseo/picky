//
//  PickyMeetingAudioLevels.swift
//  Picky
//
//  Pure audio arithmetic shared by capture and transcription: dBFS levels, a coarse level envelope of a track, and
//  the "me or them" decision (plan 3.2).
//

import Foundation

nonisolated enum PickyMeetingAudio {
    /// Every meeting track is stored and transcribed as 16 kHz mono.
    static let sampleRate = 16_000.0
    /// AAC at 32 kbit/s is about 17 MB an hour per track (plan 5.1).
    static let archiveBitRate = 32_000
    static let floorDB: Float = -100

    /// Mean-square power of `samples` in dBFS.
    static func rmsDB(_ samples: UnsafeBufferPointer<Float>) -> Float {
        guard !samples.isEmpty else { return floorDB }
        var sum: Float = 0
        for sample in samples { sum += sample * sample }
        return powerDB(sum / Float(samples.count))
    }

    static func rmsDB(_ samples: [Float]) -> Float {
        samples.withUnsafeBufferPointer { rmsDB($0) }
    }

    static func powerDB(_ meanSquare: Float) -> Float {
        max(floorDB, 10 * log10(max(meanSquare, 1e-10)))
    }
}

/// Loudness of one track over time, one value per 100 ms. A one-hour track needs 36,000 values, so the transcriber
/// can ask "how loud was this track during that sentence" without holding the audio in memory.
nonisolated struct PickyMeetingLevelEnvelope: Equatable, Sendable {
    static let frameSeconds = 0.1
    static let samplesPerFrame = Int(PickyMeetingAudio.sampleRate * frameSeconds)

    /// Mean square per finished frame.
    private(set) var meanSquares: [Float] = []
    private var partialSum: Float = 0
    private var partialCount = 0

    init() {}

    var frameCount: Int { meanSquares.count + (partialCount > 0 ? 1 : 0) }
    var seconds: TimeInterval { Double(meanSquares.count) * Self.frameSeconds + Double(partialCount) / PickyMeetingAudio.sampleRate }

    mutating func append(_ samples: UnsafeBufferPointer<Float>) {
        for sample in samples {
            partialSum += sample * sample
            partialCount += 1
            if partialCount == Self.samplesPerFrame {
                meanSquares.append(partialSum / Float(Self.samplesPerFrame))
                partialSum = 0
                partialCount = 0
            }
        }
    }

    mutating func append(_ samples: [Float]) {
        samples.withUnsafeBufferPointer { append($0) }
    }

    /// Loudness in dBFS between two times (seconds). Nil when the track has no audio there.
    func rmsDB(from start: TimeInterval, to end: TimeInterval) -> Float? {
        let lower = max(0, Int((start / Self.frameSeconds).rounded(.down)))
        let upper = max(lower + 1, Int((end / Self.frameSeconds).rounded(.up)))
        var sum: Float = 0
        var count = 0
        for index in lower..<min(upper, frameCount) {
            sum += index < meanSquares.count ? meanSquares[index] : partialSum / Float(max(partialCount, 1))
            count += 1
        }
        guard count > 0 else { return nil }
        return PickyMeetingAudio.powerDB(sum / Float(count))
    }

    /// Loudness of every frame in dBFS (the mix envelope feeds chunk planning).
    var frameDBs: [Float] {
        var values = meanSquares.map(PickyMeetingAudio.powerDB)
        if partialCount > 0 { values.append(PickyMeetingAudio.powerDB(partialSum / Float(partialCount))) }
        return values
    }
}

/// "Me" or "them" for a stretch of speech from how loud each recorded track was (plan 3.2).
nonisolated enum PickyMeetingSpeakerAttribution {
    /// Both tracks below this are room noise; the stretch gets no speaker.
    static let silenceDB: Float = -50
    /// The microphone must beat the system track by this much to count as "me". The microphone also hears the other
    /// side through the speakers, so a tie belongs to them.
    static let dominanceDB: Float = 6

    static func speaker(systemDB: Float?, micDB: Float?) -> PickyMeetingTrackSpeaker? {
        switch (systemDB, micDB) {
        case (nil, nil):
            return nil
        case (let system?, nil):
            return system < silenceDB ? nil : .them
        case (nil, let mic?):
            return mic < silenceDB ? nil : .me
        case (let system?, let mic?):
            if max(system, mic) < silenceDB { return nil }
            return mic - system > dominanceDB ? .me : .them
        }
    }

    /// For a segment between two times; `envelopes` holds the recorded tracks. A single `original` file has none.
    static func speaker(
        from start: TimeInterval,
        to end: TimeInterval,
        envelopes: [PickyMeetingTrackRole: PickyMeetingLevelEnvelope]
    ) -> PickyMeetingTrackSpeaker? {
        guard envelopes[.system] != nil || envelopes[.mic] != nil else { return nil }
        return speaker(
            systemDB: envelopes[.system]?.rmsDB(from: start, to: end),
            micDB: envelopes[.mic]?.rmsDB(from: start, to: end)
        )
    }
}
