//
//  PickyMeetingVoiceAttribution.swift
//  Picky
//
//  Puts the diarizer's voices on a finished transcript. A line with timed words is split where the voice changes (a stretch
//  shorter than `minimumTurnMilliseconds` stays with its neighbor, so a word or two of crosstalk does not cut a sentence); a
//  line without words takes the voice it overlaps most. Then the voices meet the tracks' me/them: when exactly one voice is
//  mostly on the microphone and another mostly on the system track, that one is the user and its lines read `me` with no
//  number. The other voices are numbered 1, 2, ... in the order they are first heard.
//

import Foundation

/// A stretch the diarizer gave to one voice; `voice` is its own cluster id, in no particular order.
nonisolated struct PickyMeetingVoiceTurn: Equatable, Sendable {
    var startMs: Int
    var endMs: Int
    var voice: Int
}

nonisolated enum PickyMeetingVoiceAttribution {
    /// A voice run inside a line shorter than this joins the run next to it instead of starting a line of its own.
    static let minimumTurnMilliseconds = 1_000
    /// A word that overlaps no turn takes the nearest one within this distance.
    static let nearestTurnMilliseconds = 1_000

    static func apply(_ turns: [PickyMeetingVoiceTurn], to segments: [PickyMeetingTranscribedSegment]) -> [PickyMeetingTranscribedSegment] {
        guard !turns.isEmpty else { return segments }
        let sorted = turns.sorted { $0.startMs < $1.startMs }
        let pieces = segments.flatMap { split($0, turns: sorted) }
        return numbered(pieces)
    }

    // MARK: Splitting lines

    private static func split(_ segment: PickyMeetingTranscribedSegment, turns: [PickyMeetingVoiceTurn]) -> [PickyMeetingTranscribedSegment] {
        guard !segment.words.isEmpty else {
            var whole = segment
            whole.voice = voice(from: segment.startMs, to: segment.endMs, turns: turns)
            return [whole]
        }
        var labels = segment.words.map { voice(from: $0.startMs, to: $0.endMs, turns: turns) }
        // A word between turns keeps the voice around it.
        for index in labels.indices where labels[index] == nil {
            if let previous = labels[..<index].last(where: { $0 != nil }) {
                labels[index] = previous
            } else if let next = labels[index...].first(where: { $0 != nil }) {
                labels[index] = next
            }
        }
        var runs = runs(of: segment.words, labels: labels)
        absorbShortRuns(&runs)
        guard runs.count > 1 else {
            var whole = segment
            whole.voice = runs.first?.voice
            return [whole]
        }
        return runs.compactMap { run in
            let words = Array(segment.words[run.range])
            let text = words.map(\.text).joined().trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, let first = words.first, let last = words.last else { return nil }
            return PickyMeetingTranscribedSegment(
                startMs: first.startMs, endMs: last.endMs, speaker: segment.speaker, voice: run.voice,
                text: text, suspect: segment.suspect, words: words
            )
        }
    }

    private struct Run {
        var range: Range<Int>
        var voice: Int?
        var startMs: Int
        var endMs: Int
        var milliseconds: Int { endMs - startMs }
    }

    private static func runs(of words: [PickyMeetingTimedWord], labels: [Int?]) -> [Run] {
        var runs: [Run] = []
        for index in words.indices {
            if var last = runs.last, last.voice == labels[index] {
                last.range = last.range.lowerBound..<(index + 1)
                last.endMs = words[index].endMs
                runs[runs.count - 1] = last
            } else {
                runs.append(Run(range: index..<(index + 1), voice: labels[index], startMs: words[index].startMs, endMs: words[index].endMs))
            }
        }
        return runs
    }

    /// Folds every run shorter than the minimum into its longer neighbor, shortest first, and joins neighbors that end up alike.
    private static func absorbShortRuns(_ runs: inout [Run]) {
        while runs.count > 1, let index = runs.indices.filter({ runs[$0].milliseconds < minimumTurnMilliseconds }).min(by: { runs[$0].milliseconds < runs[$1].milliseconds }) {
            let before = index > 0 ? index - 1 : nil
            let after = index + 1 < runs.count ? index + 1 : nil
            let target: Int
            switch (before, after) {
            case (let b?, let a?): target = runs[b].milliseconds >= runs[a].milliseconds ? b : a
            case (let b?, nil): target = b
            case (nil, let a?): target = a
            case (nil, nil): return
            }
            let low = min(index, target), high = max(index, target)
            runs[low] = Run(
                range: runs[low].range.lowerBound..<runs[high].range.upperBound, voice: runs[target].voice,
                startMs: runs[low].startMs, endMs: runs[high].endMs
            )
            runs.remove(at: high)
            // The merged run can now touch a neighbor with the same voice.
            if low + 1 < runs.count, runs[low + 1].voice == runs[low].voice { merge(&runs, at: low) }
            if low > 0, runs[low - 1].voice == runs[low].voice { merge(&runs, at: low - 1) }
        }
    }

    private static func merge(_ runs: inout [Run], at index: Int) {
        runs[index] = Run(
            range: runs[index].range.lowerBound..<runs[index + 1].range.upperBound, voice: runs[index].voice,
            startMs: runs[index].startMs, endMs: runs[index + 1].endMs
        )
        runs.remove(at: index + 1)
    }

    /// The voice that overlaps `start..<end` the longest; a zero-length or uncovered stretch takes the nearest turn within reach.
    private static func voice(from start: Int, to end: Int, turns: [PickyMeetingVoiceTurn]) -> Int? {
        var overlap: [Int: Int] = [:]
        for turn in turns where turn.startMs < end && turn.endMs > start {
            overlap[turn.voice, default: 0] += min(turn.endMs, end) - max(turn.startMs, start)
        }
        if let best = overlap.max(by: { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }) { return best.key }
        let middle = (start + end) / 2
        let nearest = turns.min { distance($0, to: middle) < distance($1, to: middle) }
        guard let nearest, distance(nearest, to: middle) <= nearestTurnMilliseconds else { return nil }
        return nearest.voice
    }

    private static func distance(_ turn: PickyMeetingVoiceTurn, to ms: Int) -> Int {
        ms < turn.startMs ? turn.startMs - ms : (ms > turn.endMs ? ms - turn.endMs : 0)
    }

    // MARK: Voices and tracks

    private static func numbered(_ pieces: [PickyMeetingTranscribedSegment]) -> [PickyMeetingTranscribedSegment] {
        var onMic: [Int: Int] = [:]
        var onSystem: [Int: Int] = [:]
        for piece in pieces {
            guard let voice = piece.voice else { continue }
            let length = max(1, piece.endMs - piece.startMs)
            switch piece.speaker {
            case .me: onMic[voice, default: 0] += length
            case .them: onSystem[voice, default: 0] += length
            case nil: break
            }
        }
        let voices = Set(pieces.compactMap(\.voice))
        let mostlyMic = voices.filter { onMic[$0, default: 0] > onSystem[$0, default: 0] }
        let mostlySystem = voices.filter { onSystem[$0, default: 0] > onMic[$0, default: 0] }
        // Only a call with the user alone on the microphone tells who the user is; a room around one microphone does not.
        let user = mostlyMic.count == 1 && !mostlySystem.isEmpty ? mostlyMic.first : nil

        var numbers: [Int: Int] = [:]
        for piece in pieces.sorted(by: { $0.startMs < $1.startMs }) {
            guard let voice = piece.voice, voice != user, numbers[voice] == nil else { continue }
            numbers[voice] = numbers.count + 1
        }
        return pieces.map { piece in
            var named = piece
            guard let voice = piece.voice else { return named }
            if let user {
                named.speaker = voice == user ? .me : .them
            }
            named.voice = voice == user ? nil : numbers[voice]
            return named
        }
    }
}
