//
//  BuddyTranscriptionSilenceGuard.swift
//  Picky
//
//  Whisper-family speech-to-text models write text for audio that holds no
//  speech, most often a video outro such as "시청해주셔서 감사합니다." A push-to-talk
//  press that caught only room noise must not become a message the user never
//  said, so network providers check the recording before they send it and the
//  transcript after it comes back.
//

import Foundation

enum BuddyTranscriptionSilenceGuard {
    /// 20 ms windows: short enough to see a single syllable, long enough to
    /// average out sample-level noise.
    private static let windowSeconds = 0.02
    /// -50 dBFS RMS. A quiet room on a built-in microphone stays well below
    /// it; even soft speech close to the microphone goes above it.
    private static let speechWindowRMS = 32_768.0 * 0.003_162
    /// 100 ms of speech-level windows in total, so one click or bump of the
    /// desk does not count as speech.
    private static let minimumSpeechSeconds = 0.1

    /// Whether 16-bit little-endian mono PCM holds enough audio at speech level
    /// to be worth transcribing.
    static func containsSpeechLevelAudio(_ pcm16MonoAudio: Data, sampleRate: Int) -> Bool {
        guard sampleRate > 0 else { return !pcm16MonoAudio.isEmpty }
        let windowSampleCount = max(1, Int(Double(sampleRate) * windowSeconds))
        let requiredWindowCount = max(1, Int((minimumSpeechSeconds / windowSeconds).rounded(.up)))
        let thresholdPower = speechWindowRMS * speechWindowRMS

        return pcm16MonoAudio.withUnsafeBytes { rawBuffer -> Bool in
            let sampleCount = rawBuffer.count / MemoryLayout<Int16>.size
            var speechWindowCount = 0
            var windowStart = 0
            while windowStart < sampleCount {
                let windowEnd = min(windowStart + windowSampleCount, sampleCount)
                var sumOfSquares = 0.0
                for index in windowStart..<windowEnd {
                    let sample = Double(Int16(littleEndian: rawBuffer.loadUnaligned(
                        fromByteOffset: index * MemoryLayout<Int16>.size,
                        as: Int16.self
                    )))
                    sumOfSquares += sample * sample
                }
                if sumOfSquares / Double(windowEnd - windowStart) >= thresholdPower {
                    speechWindowCount += 1
                    if speechWindowCount >= requiredWindowCount { return true }
                }
                windowStart = windowEnd
            }
            return false
        }
    }

    /// Phrases Whisper-family models produce for silence or noise. Each is
    /// matched against the whole transcript with spacing and punctuation
    /// removed, so a real request that merely contains one is kept.
    private static let silenceHallucinationPatterns = [
        "시청(해|하여)?주셔서(정말)?(대단히)?(감사|고맙)(합|습)니다",
        "구독(과|이랑|하고)?좋아요(그리고)?(알림설정(까지)?)?부탁(드립니다|드려요|해요)",
        "다음영상에서(만나요|뵙겠습니다|봐요)",
        "(mbc|kbs|sbs|ytn|jtbc)뉴스[가-힣]{2,4}입니다",
        "thank(s|you)(verymuch|somuch)?forwatching",
        "pleasesubscribe(tomychannel)?",
        "ご視聴ありがとうございました",
        "谢谢(大家)?(收看|观看)",
    ]

    private static let silenceHallucinationExpression = "^(?:" + silenceHallucinationPatterns.joined(separator: "|") + ")+$"

    static func isSilenceHallucination(_ transcript: String) -> Bool {
        let normalized = String(
            String.UnicodeScalarView(
                transcript.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }
            )
        )
        guard !normalized.isEmpty else { return false }
        return normalized.range(of: silenceHallucinationExpression, options: .regularExpression) != nil
    }

    /// The transcript, or an empty one when the model wrote a known silence
    /// phrase instead of what was said.
    static func removingSilenceHallucination(from transcript: String, provider: String) -> String {
        guard isSilenceHallucination(transcript) else { return transcript }
        PickyLog.notice(
            .latency,
            prefix: "⏱️ Picky latency —",
            message: "event=sttTranscriptDropped provider=\(provider) reason=silenceHallucination chars=\(transcript.count)"
        )
        return ""
    }
}
