//
//  PickyConversationTypes.swift
//  Picky
//
//  The virtual meeting's conversation engine as the rest of the app sees it (docs/virtual-meeting-implementation.md 6.3):
//  the facade protocol, the values it takes and gives, and the live state a card or a dock row draws. The engine knows
//  nothing about the Host protocol; the meeting coordinator turns these values into its commands and back.
//

import Foundation
import Observation

nonisolated enum PickyConversationMode: String, Equatable, Sendable {
    /// The user holds the voice shortcut while speaking.
    case pushToTalk
    /// The microphone stays open; the end of speech is found by listening (macOS 26 and later).
    case handsFree
}

/// `meetingCaptureRequested` `start` with its `conversation`.
nonisolated struct PickyConversationStart: Equatable, Sendable {
    var meetingID: String
    /// The meeting's generation; reply sentences of another generation are dropped.
    var generation: Int
    var folder: URL
    var mode: PickyConversationMode
    /// The other side's name in the live lines (`Picky` when no persona was chosen).
    var personaName: String
    /// The last turn the Host has an utterance for; the user's next utterance is `turn + 1`.
    var turn: Int
    /// A reply to `turn` is being written now: the engine waits for it instead of listening.
    var replyPending: Bool
    /// How long the meeting's recording already is (a continued meeting). The tracks and every time go on from there.
    var offsetMs: Int
}

/// The user said or typed something. `submitMeetingUtterance`.
nonisolated struct PickyConversationUtterance: Equatable, Sendable {
    var generation: Int
    var turn: Int
    var text: String
    /// Recording positions, milliseconds. A typed line has the moment it was sent as both.
    var startMs: Int
    var endMs: Int
    var typed: Bool
}

/// One sentence of the persona the user heard, to its end or until it was cut. `reportMeetingSpoken`.
nonisolated struct PickyConversationSpoken: Equatable, Sendable {
    var generation: Int
    var turn: Int
    var text: String
    var startMs: Int
    var endMs: Int
    var interrupted: Bool
}

/// The user talked over the reply to `turn`. `cancelMeetingReply`.
nonisolated struct PickyConversationCancel: Equatable, Sendable {
    var generation: Int
    var turn: Int
}

/// `meetingReplyChunk`.
nonisolated struct PickyConversationReplyChunk: Equatable, Sendable {
    nonisolated enum Kind: String, Equatable, Sendable {
        case text, done, error
    }

    var generation: Int
    var turn: Int
    var index: Int
    var kind: Kind
    /// `text`: the sentence. `error`: why, from the Host.
    var text: String?
}

/// Who has the floor, for the dock row and the card's status line.
nonisolated enum PickyConversationFloor: Equatable, Sendable {
    case off
    /// The microphone is taking the user's words.
    case listening
    /// Push-to-talk: nobody speaks and the key is up.
    case waitingForKey
    /// The reply is being written.
    case thinking
    /// The persona's voice is playing.
    case speaking
    case paused
}

nonisolated enum PickyConversationSpeaker: String, Equatable, Sendable {
    case me
    case persona
}

nonisolated struct PickyConversationLine: Identifiable, Equatable, Sendable {
    let id: Int
    var speaker: PickyConversationSpeaker
    /// For the persona, the name the meeting was started with.
    var name: String
    var text: String
    /// False while the recognizer may still change the user's words.
    var isFinal: Bool
    var turn: Int
}

/// Why the engine could not do its part. The card shows `copy`; the reply failing is the Host's to say
/// (`meetingReplyChunk` `error`), so the engine only passes its reason on.
nonisolated enum PickyConversationFailure: Equatable, Sendable {
    /// The reply to the user's last words could not be written.
    case replyFailed(reason: String?)
    /// A sentence of the reply could not be spoken by any voice.
    case voiceFailed
    /// The words could not be recognized (the recognizer or the dictation provider failed).
    case listeningFailed(String)
    /// The audio stopped on its own (a device change it could not recover from).
    case audioStopped(String)

    @MainActor var copy: PickyMeetingCopy {
        switch self {
        case .replyFailed: PickyMeetingCopy("meeting.virtual.failure.reply")
        case .voiceFailed: PickyMeetingCopy("meeting.virtual.failure.voice")
        case .listeningFailed: PickyMeetingCopy("meeting.virtual.failure.listening")
        case .audioStopped: PickyMeetingCopy("meeting.virtual.failure.audio")
        }
    }
}

nonisolated enum PickyConversationError: Error, Equatable, Sendable {
    /// Hands-free needs SpeechAnalyzer, which needs macOS 26.
    case handsFreeNeedsNewerMacOS
    /// The language of the app has no on-device recognizer.
    case languageUnsupported
    case speechRecognitionDenied
}

extension PickyConversationError: LocalizedError {
    nonisolated var errorDescription: String? {
        switch self {
        case .handsFreeNeedsNewerMacOS: "Hands-free needs macOS 26 or later. Use push to talk instead."
        case .languageUnsupported: "Speech recognition does not support this language on this Mac."
        case .speechRecognitionDenied: "Speech Recognition is off for Picky. Turn it on in System Settings > Privacy & Security > Speech Recognition."
        }
    }
}

/// What a card or a dock row draws while a virtual meeting runs.
@MainActor
@Observable
final class PickyConversationLive {
    /// Enough for a card; the transcript keeps the rest.
    static let maximumLines = 80

    private(set) var lines: [PickyConversationLine] = []
    private(set) var floor: PickyConversationFloor = .off
    /// Recorded time, paused time not counted, a continued meeting's earlier part included.
    private(set) var elapsed: TimeInterval = 0
    private(set) var isMicOpen = false
    private(set) var failure: PickyConversationFailure?
    /// The engine is getting ready before the conversation starts: permissions, the dictation provider, or the recognizer's
    /// language model (a one-time download the first time hands-free is used). `floor` is `.off` meanwhile.
    private(set) var isPreparing = false

    @ObservationIgnored private var nextLineID = 0

    func reset() {
        lines = []
        floor = .off
        elapsed = 0
        isMicOpen = false
        failure = nil
        isPreparing = false
    }

    func setPreparing(_ value: Bool) {
        if isPreparing != value { isPreparing = value }
    }

    func setFloor(_ value: PickyConversationFloor) {
        if floor != value { floor = value }
    }

    func setElapsed(_ seconds: TimeInterval) {
        if elapsed != seconds { elapsed = seconds }
    }

    func setMicOpen(_ value: Bool) {
        if isMicOpen != value { isMicOpen = value }
    }

    func setFailure(_ value: PickyConversationFailure?) {
        if failure != value { failure = value }
    }

    /// The user's words while the recognizer still works on them; replaces the previous unsettled line.
    func showHearing(_ text: String, turn: Int) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let last = lines.last, last.speaker == .me, !last.isFinal {
            if trimmed.isEmpty {
                lines.removeLast()
            } else {
                lines[lines.count - 1].text = trimmed
            }
            return
        }
        guard !trimmed.isEmpty else { return }
        append(PickyConversationLine(id: 0, speaker: .me, name: "", text: trimmed, isFinal: false, turn: turn))
    }

    /// Drops an unsettled line of the user's (nothing was understood).
    func clearHearing() {
        if let last = lines.last, last.speaker == .me, !last.isFinal { lines.removeLast() }
    }

    /// The user's settled words: spoken ones replace the unsettled line when there is one; a typed line goes before it.
    func showUtterance(_ text: String, turn: Int, typed: Bool = false) {
        let line = PickyConversationLine(id: 0, speaker: .me, name: "", text: text, isFinal: true, turn: turn)
        guard let last = lines.last, last.speaker == .me, !last.isFinal else { return append(line) }
        if typed { return insert(line, at: lines.count - 1) }
        lines[lines.count - 1].text = text
        lines[lines.count - 1].isFinal = true
        lines[lines.count - 1].turn = turn
    }

    /// A sentence of the persona started playing. Sentences of one reply read as one line.
    func showSpoken(_ text: String, turn: Int, name: String) {
        if let index = lines.lastIndex(where: { $0.speaker == .persona }), index == lines.count - 1, lines[index].turn == turn {
            lines[index].text += " " + text
            return
        }
        // An unsettled line of the user's stays the last one: it is what is being said now.
        let line = PickyConversationLine(id: 0, speaker: .persona, name: name, text: text, isFinal: true, turn: turn)
        if let last = lines.last, last.speaker == .me, !last.isFinal {
            insert(line, at: lines.count - 1)
        } else {
            append(line)
        }
    }

    private func append(_ line: PickyConversationLine) {
        insert(line, at: lines.count)
    }

    private func insert(_ line: PickyConversationLine, at index: Int) {
        let numbered = PickyConversationLine(id: nextLineID, speaker: line.speaker, name: line.name, text: line.text, isFinal: line.isFinal, turn: line.turn)
        nextLineID += 1
        lines.insert(numbered, at: index)
        if lines.count > Self.maximumLines { lines.removeFirst(lines.count - Self.maximumLines) }
    }
}

/// One virtual meeting at a time. All calls are on the main actor; audio work runs off it.
@MainActor
protocol PickyMeetingConversing: AnyObject {
    var activeMeetingID: String? { get }
    var live: PickyConversationLive { get }
    /// `submitMeetingUtterance`.
    var onUtterance: ((PickyConversationUtterance) -> Void)? { get set }
    /// `reportMeetingSpoken`.
    var onSpoken: ((PickyConversationSpoken) -> Void)? { get set }
    /// `cancelMeetingReply`.
    var onCancelReply: ((PickyConversationCancel) -> Void)? { get set }
    /// Hands-free: nobody spoke for five minutes. The engine does not pause by itself; the coordinator sends
    /// `pauseMeetingRecording` with `reason: "silence"`, and the Host's pause comes back as `pause()`.
    var onSilence: (() -> Void)? { get set }
    /// The audio stopped on its own and could not start again. The tracks written so far are kept; `stop()` still archives them.
    var onUnexpectedStop: ((Error) -> Void)? { get set }
    func start(_ request: PickyConversationStart) async throws
    /// The meeting whose `start` is still getting ready (`live.isPreparing`); nil otherwise.
    var preparingMeetingID: String? { get }
    /// Gives up getting ready: the pending `start` throws `CancellationError` at once and leaves no meeting active. Nothing while
    /// no start is getting ready.
    func cancelPreparation()
    func pause() async
    func resume(turn: Int, replyPending: Bool) async throws
    /// The archived tracks, as the recording engine returns them. `durationMs` includes a continued meeting's earlier part.
    func stop() async throws -> PickyMeetingCaptureResult
    func receive(_ chunk: PickyConversationReplyChunk)
    func submitTyped(_ text: String)
    /// The voice shortcut, while a push-to-talk meeting runs.
    func pushToTalk(_ isDown: Bool)
    /// Hands-free: the voice shortcut went to the main Picky. While held the meeting stops listening (words it had begun to hear are
    /// dropped); the persona's voice and the recording go on.
    func holdListening(_ held: Bool)
}

extension PickyMeetingConversing {
    /// An engine that gets ready at once has nothing to give up.
    var preparingMeetingID: String? { nil }
    func cancelPreparation() {}
}
