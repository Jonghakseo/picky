//
//  PickyConversationTiming.swift
//  Picky
//
//  The engine's time rules as plain values, so they are tested without a microphone or a clock: where the user's words
//  end in hands-free, when five quiet minutes have passed, and how a host-clock time becomes a recording position.
//

import Foundation

/// What a recognizer heard counts as words only with a letter or a digit in it. A recognizer also answers faint sound (the
/// other side's voice left over after echo cancellation, a breath, a key) with a lone "." or "?", which is nothing said.
nonisolated enum PickyConversationSpeech {
    static func hasWords(_ text: String) -> Bool {
        text.unicodeScalars.contains { CharacterSet.alphanumerics.contains($0) }
    }
}

/// Hands-free: decides from the recognizer's results when the user started and finished saying something. Words are done
/// when a settled result is in and neither new words nor unsettled ones came for `endSilence` seconds.
nonisolated struct PickyConversationTurnDetector: Equatable, Sendable {
    /// Quiet after settled words that ends them (docs/virtual-meeting-implementation.md 6.3).
    static let endSilence: TimeInterval = 1.2

    nonisolated enum Outcome: Equatable, Sendable {
        case none
        /// Words were said. Times are on the recognizer's clock, seconds.
        case words(text: String, start: TimeInterval?, end: TimeInterval?)
        /// Something was heard but no words came of it (a cough, a word the recognizer dropped).
        case nothing
    }

    private(set) var inProgress = false
    private var settled: [String] = []
    private var unsettled = false

    /// The recognizer's latest words may still change.
    var hasUnsettledWords: Bool { inProgress && unsettled }
    private var lastActivity: TimeInterval = 0
    private var start: TimeInterval?
    private var end: TimeInterval?
    /// The earliest the utterance can have started: `leadIn` before its first words arrived.
    private var earliestStart: TimeInterval?

    /// How long before its first result an utterance can have started. The recognizer times a result from the start of its
    /// audio range, which opens where the previous utterance ended, so without this bound the words of an answer are placed
    /// at the start of the other side's whole reply.
    static let leadIn: TimeInterval = 1.5

    /// The text the user sees while speaking: the settled words and the unsettled tail.
    private(set) var hearing = ""

    /// One recognizer result. True when it is the first sign of a new utterance. `heardAt` is the recording position at which
    /// the result arrived, on the clock of `start` and `end`.
    mutating func observe(
        text: String, isFinal: Bool, start resultStart: TimeInterval?, end resultEnd: TimeInterval?, heardAt: TimeInterval? = nil, at now: TimeInterval
    ) -> Bool {
        // Punctuation alone is no words: it neither starts an utterance (so it does not interrupt the other side) nor adds to one.
        let trimmed = PickyConversationSpeech.hasWords(text) ? text.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        // An empty settled result only settles what was unsettled; an empty unsettled one says nothing.
        guard !trimmed.isEmpty || (isFinal && inProgress) else { return false }
        let began = !inProgress
        if began { earliestStart = heardAt.map { max(0, $0 - Self.leadIn) } }
        inProgress = true
        lastActivity = now
        if let resultStart { start = min(start ?? resultStart, resultStart) }
        if let resultEnd { end = max(end ?? resultEnd, resultEnd) }
        if isFinal {
            if !trimmed.isEmpty { settled.append(trimmed) }
            unsettled = false
            hearing = settled.joined(separator: " ")
        } else {
            unsettled = true
            hearing = (settled + [trimmed]).joined(separator: " ")
        }
        return began
    }

    /// Called on a timer. Ends the utterance once it went quiet.
    mutating func check(at now: TimeInterval) -> Outcome {
        guard inProgress, !unsettled, now - lastActivity >= Self.endSilence else { return .none }
        let outcome: Outcome = settled.isEmpty
            ? .nothing
            : .words(text: settled.joined(separator: " "), start: boundedStart, end: end)
        reset()
        return outcome
    }

    /// The recognizer's start, no earlier than `earliestStart` and no later than the end.
    private var boundedStart: TimeInterval? {
        guard let earliestStart else { return start }
        let bounded = max(start ?? earliestStart, earliestStart)
        return end.map { min(bounded, $0) } ?? bounded
    }

    /// An unsettled result that never settles (the recognizer lost it) ends as nothing after this long.
    static let abandonAfter: TimeInterval = 8

    /// Like `check`, and also gives up on words that stayed unsettled for `abandonAfter`.
    mutating func checkOrAbandon(at now: TimeInterval) -> Outcome {
        let outcome = check(at: now)
        guard outcome == .none, inProgress, unsettled, now - lastActivity >= Self.abandonAfter else { return outcome }
        unsettled = false
        return check(at: now)
    }

    /// Ends the utterance now, whatever its state (the meeting pauses or ends): the settled words with an unsettled tail.
    mutating func finishNow() -> Outcome {
        guard inProgress else { return .none }
        let text = hearing.trimmingCharacters(in: .whitespacesAndNewlines)
        let outcome: Outcome = text.isEmpty ? .nothing : .words(text: text, start: boundedStart, end: end)
        reset()
        return outcome
    }

    mutating func reset() {
        inProgress = false
        settled = []
        unsettled = false
        start = nil
        end = nil
        earliestStart = nil
        hearing = ""
    }
}

/// Hands-free: five minutes in which nobody spoke. It only runs while the user has the floor and nothing is said; it fires
/// once, and again only after something happened.
nonisolated struct PickyConversationSilenceClock: Equatable, Sendable {
    static let limit: TimeInterval = 5 * 60

    private var quietSince: TimeInterval
    private var fired = false

    init(now: TimeInterval) {
        quietSince = now
    }

    /// Somebody spoke, or the floor was not the user's.
    mutating func activity(at now: TimeInterval) {
        quietSince = now
        fired = false
    }

    /// `quiet`: the user has the floor and is not speaking. True once when the limit is reached.
    mutating func check(at now: TimeInterval, quiet: Bool) -> Bool {
        guard quiet else {
            activity(at: now)
            return false
        }
        guard !fired, now - quietSince >= Self.limit else { return false }
        fired = true
        return true
    }
}

/// Recording positions of a conversation: the capture timeline (paused time not counted) after the part a continued
/// meeting already has.
nonisolated struct PickyConversationRecordingClock: Equatable, Sendable {
    let offset: TimeInterval
    private(set) var timeline: PickyMeetingCaptureTimeline
    private(set) var endedAt: TimeInterval?

    init(origin: TimeInterval, offsetMs: Int) {
        offset = Double(offsetMs) / 1_000
        timeline = PickyMeetingCaptureTimeline(origin: origin)
    }

    var isPaused: Bool { timeline.isPaused }

    mutating func pause(at time: TimeInterval) { timeline.pause(at: time) }
    mutating func resume(at time: TimeInterval) { timeline.resume(at: time) }
    mutating func end(at time: TimeInterval) { if endedAt == nil { endedAt = time } }

    /// Seconds into the recording at the host-clock time `time`; nil inside a pause or after the end.
    func position(at time: TimeInterval) -> TimeInterval? {
        if let endedAt, time > endedAt { return nil }
        return timeline.position(at: time).map { offset + $0 }
    }

    /// Seconds recorded up to `time`, the earlier part included.
    func duration(at time: TimeInterval) -> TimeInterval {
        offset + timeline.recordedDuration(at: min(time, endedAt ?? time))
    }

    func milliseconds(at time: TimeInterval) -> Int {
        Int((duration(at: time) * 1_000).rounded())
    }
}
