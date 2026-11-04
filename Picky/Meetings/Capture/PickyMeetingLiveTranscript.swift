//
//  PickyMeetingLiveTranscript.swift
//  Picky
//
//  What the HUD shows while a meeting records: the last lines Apple's live recognizer wrote, who spoke, and whether
//  the live text is healthy (plan 3.2, 4.5). The recording itself never depends on it.
//

import Combine
import Foundation

nonisolated struct PickyMeetingLiveLine: Identifiable, Equatable, Sendable {
    let id: Int
    var speaker: PickyMeetingTrackSpeaker?
    var text: String
    /// False while the recognizer may still change the words.
    var isFinal: Bool
    /// Where in the recording the line began, in milliseconds (paused time not counted), so a promise found in it can be placed.
    var atMs: Int = 0
}

/// Why there is no live view.
nonisolated enum PickyMeetingLiveUnavailableReason: Equatable, Sendable {
    /// SpeechAnalyzer needs macOS 26. Below it there is no live view; the final transcript still works.
    case needsNewerMacOS
    case languageUnsupported
    case failed(String)
}

nonisolated enum PickyMeetingLiveHealth: Equatable, Sendable {
    case listening
    /// Sound comes in but the recognizer wrote nothing for a while.
    case stalled
    /// Both tracks are silent.
    case silent
    case unavailable(PickyMeetingLiveUnavailableReason)
}

/// Decides `PickyMeetingLiveHealth` from when sound and text last appeared. The clock is the caller's, so the
/// timing rules are testable without waiting.
nonisolated struct PickyMeetingLiveHealthMonitor: Equatable, Sendable {
    /// "No text for 20 s" and "no sound for 20 s" (plan 4.5).
    static let patience: TimeInterval = 20
    /// Sound above this is speech, not room noise.
    static let audibleDB: Float = -45
    /// A pause in sound longer than this ends a stretch of speech; a new stretch starts the stall timer again.
    static let speechGap: TimeInterval = 5

    private let startedAt: TimeInterval
    private var lastAudibleAt: TimeInterval?
    private var audibleSince: TimeInterval?
    private var lastTextAt: TimeInterval?

    init(startedAt: TimeInterval) {
        self.startedAt = startedAt
    }

    /// `levelDB` is the louder of the two tracks.
    mutating func observeLevel(_ levelDB: Float, at time: TimeInterval) {
        guard levelDB > Self.audibleDB else { return }
        if audibleSince == nil || lastAudibleAt.map({ time - $0 > Self.speechGap }) ?? true {
            audibleSince = time
        }
        lastAudibleAt = time
    }

    /// The recognizer produced text, finished or not.
    mutating func observeText(at time: TimeInterval) {
        lastTextAt = time
        audibleSince = nil
    }

    func health(at time: TimeInterval) -> PickyMeetingLiveHealth {
        if time - (lastAudibleAt ?? startedAt) >= Self.patience { return .silent }
        if let since = audibleSince, let last = lastAudibleAt,
           time - last <= Self.speechGap, time - since >= Self.patience {
            return .stalled
        }
        return .listening
    }
}

@MainActor
final class PickyMeetingLiveTranscript: ObservableObject {
    /// Enough for a card and a dock line; older lines live in the final transcript.
    static let maximumLines = 50

    @Published private(set) var lines: [PickyMeetingLiveLine] = []
    @Published private(set) var health: PickyMeetingLiveHealth = .listening
    /// Recorded time, paused time not counted.
    @Published private(set) var elapsed: TimeInterval = 0

    private var monitor = PickyMeetingLiveHealthMonitor(startedAt: 0)
    private var nextLineID = 0
    private var unavailable: PickyMeetingLiveUnavailableReason?

    /// Starts a new recording's view. `now` is any monotonic clock the later calls also use.
    func reset(now: TimeInterval, unavailable: PickyMeetingLiveUnavailableReason? = nil) {
        lines = []
        elapsed = 0
        monitor = PickyMeetingLiveHealthMonitor(startedAt: now)
        self.unavailable = unavailable
        health = unavailable.map(PickyMeetingLiveHealth.unavailable) ?? .listening
    }

    /// Marks the live view as gone (the recognizer failed to start or stopped); the recording continues.
    func markUnavailable(_ reason: PickyMeetingLiveUnavailableReason) {
        unavailable = reason
        health = .unavailable(reason)
    }

    /// A pause stops the live feed, so the silence timers restart from the moment recording resumes.
    func resumed(now: TimeInterval) {
        monitor = PickyMeetingLiveHealthMonitor(startedAt: now)
        refreshHealth(at: now)
    }

    func observeLevel(_ levelDB: Float, at now: TimeInterval) {
        monitor.observeLevel(levelDB, at: now)
        refreshHealth(at: now)
    }

    func updateElapsed(_ seconds: TimeInterval, now: TimeInterval) {
        elapsed = seconds
        refreshHealth(at: now)
    }

    /// A recognizer result. A volatile result replaces the previous volatile line; a final one settles it.
    func apply(text: String, isFinal: Bool, speaker: PickyMeetingTrackSpeaker?, now: TimeInterval) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        monitor.observeText(at: now)
        if let last = lines.last, !last.isFinal {
            lines[lines.count - 1].text = trimmed
            lines[lines.count - 1].speaker = speaker
            lines[lines.count - 1].isFinal = isFinal
        } else {
            lines.append(PickyMeetingLiveLine(id: nextLineID, speaker: speaker, text: trimmed, isFinal: isFinal, atMs: Int((elapsed * 1_000).rounded())))
            nextLineID += 1
        }
        if lines.count > Self.maximumLines { lines.removeFirst(lines.count - Self.maximumLines) }
        refreshHealth(at: now)
    }

    private func refreshHealth(at now: TimeInterval) {
        let next = unavailable.map(PickyMeetingLiveHealth.unavailable) ?? monitor.health(at: now)
        if next != health { health = next }
    }
}
