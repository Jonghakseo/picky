//
//  PickyGroqChunkPlanner.swift
//  Picky
//
//  Decides what goes to Groq (plan 3.2, 8.2, 8.7): the whole recording in one request when it fits the meeting's
//  share of the hour, otherwise pieces no longer than that share cut at quiet points. Silence at both ends of
//  every piece is dropped, keeping 300 ms, because Whisper large-v3 once skipped a whole piece that began with
//  3.6 s of silence.
//

import Foundation

nonisolated enum PickyGroqChunkPlanner {
    /// A stretch of the recording to send, in seconds on the recording's timeline.
    struct Chunk: Equatable, Sendable {
        var start: TimeInterval
        var end: TimeInterval
        var seconds: TimeInterval { end - start }
    }

    /// A request may not be longer than the meeting's share of an hour (an 85-minute request could never be sent).
    static let maximumChunkSeconds = 4_800.0
    /// Groq's free-tier upload limit.
    static let maximumUploadBytes = 25_000_000
    /// AAC at 32 kbit/s is 4,000 B/s; 10% on top covers container overhead.
    static let estimatedUploadBytesPerSecond = 4_400.0
    /// Sound above this is speech; the same threshold the spike trimmed with.
    static let speechDB: Float = -45
    /// Silence kept at each end of a piece.
    static let keptSilence = 0.3
    /// A cut looks for the quietest moment in this long a stretch before the maximum length.
    static let cutSearchSeconds = 60.0

    /// The longest piece to send: the share of the hour, or less if the upload limit would be hit first.
    static var effectiveMaximumChunkSeconds: Double {
        min(maximumChunkSeconds, Double(maximumUploadBytes) / estimatedUploadBytesPerSecond)
    }

    /// `frameDBs` is the mix's loudness per `frameSeconds`. Pieces that hold no speech are left out.
    static func plan(
        frameDBs: [Float],
        frameSeconds: TimeInterval = PickyMeetingLevelEnvelope.frameSeconds,
        maximumChunkSeconds: Double = effectiveMaximumChunkSeconds
    ) -> [Chunk] {
        let total = frameDBs.count
        guard total > 0 else { return [] }
        let maxFrames = max(1, Int((maximumChunkSeconds / frameSeconds).rounded(.down)))
        let searchFrames = max(1, min(Int(cutSearchSeconds / frameSeconds), maxFrames / 3))
        let kept = Int((keptSilence / frameSeconds).rounded())

        var chunks: [Chunk] = []
        var start = 0
        while start < total {
            var end = total
            if total - start > maxFrames {
                let upper = start + maxFrames
                let lower = max(start + 1, upper - searchFrames)
                let quietest = (lower..<upper).min { frameDBs[$0] < frameDBs[$1] } ?? upper
                end = max(start + 1, quietest)
            }
            if let first = (start..<end).first(where: { frameDBs[$0] > speechDB }),
               let last = (start..<end).last(where: { frameDBs[$0] > speechDB }) {
                let from = max(start, first - kept)
                let to = min(end, last + 1 + kept)
                chunks.append(Chunk(start: Double(from) * frameSeconds, end: Double(to) * frameSeconds))
            }
            start = end
        }
        return chunks
    }
}

/// Groq's `prompt` field: names and terms that Whisper otherwise spells wrong (plan 8.6: with the names in the
/// prompt the people, the company, and the jargon came out right; without them they did not).
nonisolated enum PickyMeetingGroqPrompt {
    static let maximumTokens = 224

    /// Terms in the order given, without repeats, as many as fit `maximumTokens`. Nil when there are none.
    static func make(vocabulary: [String], maximumTokens: Int = maximumTokens) -> String? {
        var seen = Set<String>()
        var used = 0
        var terms: [String] = []
        for raw in vocabulary {
            let term = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !term.isEmpty, seen.insert(term.lowercased()).inserted else { continue }
            let cost = estimatedTokens(term) + 1 // the separator
            if used + cost > maximumTokens { break }
            used += cost
            terms.append(term)
        }
        return terms.isEmpty ? nil : terms.joined(separator: ", ")
    }

    /// Whisper's tokenizer spends about a token per three Latin letters and up to two on a Korean syllable. Counting
    /// high keeps the prompt under the limit without loading a tokenizer.
    static func estimatedTokens(_ text: String) -> Int {
        var ascii = 0
        var other = 0
        for scalar in text.unicodeScalars {
            if scalar.isASCII { ascii += 1 } else { other += 1 }
        }
        return Int((Double(ascii) / 3).rounded(.up)) + other * 2
    }
}
