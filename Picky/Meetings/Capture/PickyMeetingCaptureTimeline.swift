//
//  PickyMeetingCaptureTimeline.swift
//  Picky
//
//  Maps ScreenCaptureKit sample times (the host clock) to positions in the recorded audio. A pause drops audio
//  without ending the stream, so recorded audio has no hole for it: positions, transcript times, and the
//  durations the Host stores all count recorded time only, and both tracks stay the same length.
//

import Foundation

nonisolated struct PickyMeetingCaptureTimeline: Equatable, Sendable {
    /// Host-clock time of position zero.
    let origin: TimeInterval
    private var pauses: [(start: TimeInterval, end: TimeInterval?)] = []

    init(origin: TimeInterval) {
        self.origin = origin
    }

    static func == (lhs: PickyMeetingCaptureTimeline, rhs: PickyMeetingCaptureTimeline) -> Bool {
        lhs.origin == rhs.origin
            && lhs.pauses.count == rhs.pauses.count
            && zip(lhs.pauses, rhs.pauses).allSatisfy { $0.start == $1.start && $0.end == $1.end }
    }

    var isPaused: Bool { pauses.last.map { $0.end == nil } ?? false }

    mutating func pause(at time: TimeInterval) {
        guard !isPaused else { return }
        pauses.append((start: time, end: nil))
    }

    mutating func resume(at time: TimeInterval) {
        guard isPaused, let last = pauses.indices.last else { return }
        pauses[last].end = max(time, pauses[last].start)
    }

    /// Seconds of recorded audio before the host-clock time `time`; nil when `time` falls inside a pause.
    func position(at time: TimeInterval) -> TimeInterval? {
        var skipped: TimeInterval = 0
        for pause in pauses {
            if time < pause.start { break }
            guard let end = pause.end else { return nil }
            if time < end { return nil }
            skipped += end - pause.start
        }
        return time - origin - skipped
    }

    /// Recorded seconds up to `time`, paused time not counted.
    func recordedDuration(at time: TimeInterval) -> TimeInterval {
        var skipped: TimeInterval = 0
        for pause in pauses where pause.start < time {
            skipped += min(pause.end ?? time, time) - pause.start
        }
        return max(0, time - origin - skipped)
    }
}

/// Adds the tracks into one mono stream for the live view, aligned by position. A track that lags behind the other
/// by more than `maxSkew` is mixed with silence for the missing part, so the live text never waits on one track.
nonisolated struct PickyMeetingTrackMixer {
    private let roles: [PickyMeetingTrackRole]
    private let maxSkew: Int
    private var pending: [PickyMeetingTrackRole: [Float]] = [:]
    private(set) var emitted = 0

    init(roles: [PickyMeetingTrackRole] = PickyMeetingFolderLayout.capturedRoles, maxSkewSeconds: TimeInterval = 0.5) {
        self.roles = roles
        self.maxSkew = Int(maxSkewSeconds * PickyMeetingAudio.sampleRate)
        for role in roles { pending[role] = [] }
    }

    private func end(of role: PickyMeetingTrackRole) -> Int {
        emitted + (pending[role]?.count ?? 0)
    }

    /// `start` is the sample position of `samples[0]` on the shared timeline.
    mutating func append(_ role: PickyMeetingTrackRole, start: Int, samples: [Float]) {
        var buffer = pending[role] ?? []
        var incoming = samples[...]
        var offset = start - emitted
        if offset < 0 { // already mixed past this point
            incoming = incoming.dropFirst(min(-offset, incoming.count))
            offset = 0
        }
        if offset > buffer.count { buffer += [Float](repeating: 0, count: offset - buffer.count) }
        let overlap = min(buffer.count - offset, incoming.count)
        if overlap > 0 { // a track fed twice for one stretch: keep the newer samples
            for index in 0..<overlap { buffer[offset + index] = incoming[incoming.startIndex + index] }
            incoming = incoming.dropFirst(overlap)
        }
        buffer.append(contentsOf: incoming)
        pending[role] = buffer
    }

    /// The next stretch every track has reached (or that a lagging track is allowed to miss), mixed.
    mutating func drain(flush: Bool = false) -> [Float] {
        let ends = roles.map(end(of:))
        guard let maxEnd = ends.max(), let minEnd = ends.min() else { return [] }
        let limit = flush ? maxEnd : max(minEnd, maxEnd - maxSkew)
        let count = limit - emitted
        guard count > 0 else { return [] }
        var mixed = [Float](repeating: 0, count: count)
        for role in roles {
            guard var buffer = pending[role] else { continue }
            let take = min(count, buffer.count)
            for index in 0..<take { mixed[index] += buffer[index] }
            buffer.removeFirst(take)
            pending[role] = buffer
        }
        for index in mixed.indices { mixed[index] = max(-1, min(1, mixed[index])) }
        emitted = limit
        return mixed
    }
}
