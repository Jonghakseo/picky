//
//  PickyTalkMachine.swift
//  Picky
//
//  The app's side of the virtual meeting's talk loop as a pure reducer: an event and the time it happened go in, the next
//  state and the effects to carry out come out. It follows the app's actions of tools/virtual-meeting/tla/VirtualTalk.tla
//  (mode "full") one for one:
//
//    AStart          .start
//    APauseReq       .pauseRequested
//    AResumeReq      .resumeRequested
//    AStopReq        .stopRequested           (the capture's `finished` report is the coordinator's, after `stop()`)
//    AText/ADone/AErr .reply
//    ASentenceEnds   .sentenceEnded, .sentenceCut
//    USpeak          .userEnded with words
//    UCutIn          .userBegan while a sentence is playing
//
//  Two things the model leaves out are added without changing its messages:
//
//  - A sentence counts as heard once its sound started (`.sentenceStarted`). A sentence that is cut before any of it played
//    is not reported, and the user starting to speak cuts the reply only while a sentence is sounding.
//  - While the user speaks (`.userBegan` until `.userEnded`), arriving sentences wait instead of playing over them. If
//    nothing was understood, the waiting reply plays; if words were, the reply is cancelled as in USpeak.
//
//  The messages leave in the order the model checks: the cut sentence's report, the cancel, then the new utterance.
//

import Foundation

nonisolated struct PickyTalkMachine: Equatable, Sendable {
    nonisolated enum Phase: Equatable, Sendable {
        case off, listening, thinking, speaking, paused
    }

    nonisolated struct Sentence: Equatable, Sendable {
        var turn: Int
        var index: Int
        var text: String
    }

    /// What the user said, as recognized, or typed.
    nonisolated struct Heard: Equatable, Sendable {
        var text: String
        var startMs: Int
        var endMs: Int
        var typed: Bool = false
    }

    nonisolated enum Event: Equatable, Sendable {
        case start(generation: Int, turn: Int, replyPending: Bool)
        case pauseRequested
        case resumeRequested(turn: Int, replyPending: Bool)
        case stopRequested
        case reply(PickyConversationReplyChunk)
        /// The first sound of the sentence at the head of the queue is out.
        case sentenceStarted
        /// The sentence at the head of the queue ended. `played` is false when no voice could speak it.
        case sentenceEnded(played: Bool)
        /// The sound of the sentence at the head of the queue was dropped before its end (the output device changed and the
        /// audio restarted). It counts as heard up to now, cut, and the reply goes on with the next sentence.
        case sentenceCut
        /// The user started to speak (hands-free) or pressed the key (push-to-talk).
        case userBegan
        /// The user stopped: what was understood, or nil when nothing was.
        case userEnded(Heard?)
    }

    nonisolated enum Effect: Equatable, Sendable {
        /// Play this sentence now (it is the head of the queue).
        case speak(Sentence)
        /// Warm the voice for a sentence that plays later.
        case prefetch(String)
        /// Cut whatever is playing or about to play.
        case stopSpeaking
        case spoken(PickyConversationSpoken)
        case cancelReply(PickyConversationCancel)
        case utterance(PickyConversationUtterance)
        /// A sentence started playing: show it.
        case showSpoken(Sentence)
        case failed(PickyConversationFailure)
        /// The failure shown belongs to an earlier turn.
        case clearFailure
    }

    private(set) var phase: Phase = .off
    private(set) var generation = 0
    private(set) var turn = 0
    /// Sentences of the current reply that arrived and did not finish playing; the first one is playing or next.
    private(set) var queue: [Sentence] = []
    /// The reply's end (or its error) arrived; once the queue empties the user has the floor again.
    private(set) var replyEnded = false
    /// The turn whose reply failed in front of the user (the model's `aErr`).
    private(set) var failedTurn: Int?
    /// The user is speaking: arriving sentences wait.
    private(set) var holding = false
    /// When the head sentence started sounding; nil while it is still being synthesized or waits.
    private(set) var headStartedAtMs: Int?
    /// The head sentence was handed to the voice.
    private(set) var headRequested = false
    private var nextIndex = 0

    var isSounding: Bool { phase == .speaking && headStartedAtMs != nil }
    var isTalking: Bool { phase == .thinking || phase == .speaking }
    var isLive: Bool { phase == .listening || phase == .thinking || phase == .speaking }

    /// `now`: the recording position, milliseconds.
    mutating func handle(_ event: Event, at now: Int) -> [Effect] {
        switch event {
        case .start(let generation, let turn, let replyPending):
            self.generation = generation
            self.turn = turn
            phase = replyPending ? .thinking : .listening
            failedTurn = nil
            clearReply()
            holding = false
            return [.clearFailure]

        case .pauseRequested:
            guard isLive else { return [] }
            let effects = cut(at: now)
            phase = .paused
            clearReply()
            holding = false
            return effects

        case .resumeRequested(let turn, let replyPending):
            guard phase == .paused else { return [] }
            if self.turn > turn {
                // The words the user finished while the pause settled reached the Host after it had built this resume: it
                // answers them once they arrive (it records again by then), so this turn stays and its reply is awaited.
                phase = .thinking
            } else {
                self.turn = turn
                phase = replyPending ? .thinking : .listening
            }
            clearReply()
            holding = false
            return []

        case .stopRequested:
            guard phase != .off else { return [] }
            let effects = phase == .paused ? [] : cut(at: now)
            phase = .off
            clearReply()
            holding = false
            return effects

        case .reply(let chunk):
            return receive(chunk)

        case .sentenceStarted:
            guard phase == .speaking, let head = queue.first, headRequested, headStartedAtMs == nil else { return [] }
            headStartedAtMs = now
            return [.showSpoken(head)]

        case .sentenceEnded(let played):
            guard phase == .speaking, headRequested, let head = queue.first else { return [] }
            var effects: [Effect] = []
            if played {
                effects.append(.spoken(PickyConversationSpoken(
                    generation: generation, turn: head.turn, text: head.text,
                    startMs: headStartedAtMs ?? now, endMs: max(now, headStartedAtMs ?? now), interrupted: false
                )))
                if headStartedAtMs == nil { effects.insert(.showSpoken(head), at: 0) }
            } else {
                failedTurn = turn
                effects.append(.failed(.voiceFailed))
            }
            return effects + advance()

        case .sentenceCut:
            guard phase == .speaking, headRequested, let head = queue.first else { return [] }
            var effects: [Effect] = []
            // Like a cut by the user: a sentence none of which sounded is not reported.
            if let started = headStartedAtMs {
                effects.append(.spoken(PickyConversationSpoken(
                    generation: generation, turn: head.turn, text: head.text,
                    startMs: started, endMs: max(now, started), interrupted: true
                )))
            }
            return effects + advance()

        case .userBegan:
            guard isLive else { return [] }
            holding = true
            guard isSounding else {
                // A sentence still being synthesized would start over the user: it waits with the rest.
                guard phase == .speaking, headRequested else { return [] }
                headRequested = false
                return [.stopSpeaking]
            }
            // UCutIn: the user talks over the sentence that is playing.
            var effects = cut(at: now)
            effects.append(.cancelReply(PickyConversationCancel(generation: generation, turn: turn)))
            phase = .listening
            clearReply()
            return effects

        case .userEnded(let heard):
            let wasHolding = holding
            holding = false
            let text = heard?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard isLive else { return [] }
            guard let heard, !text.isEmpty else {
                // Nothing was said after all: a reply that waited plays now.
                if wasHolding, phase == .speaking, !queue.isEmpty, !headRequested { return speakHead() }
                return []
            }
            // USpeak.
            var effects = cut(at: now)
            if isTalking { effects.append(.cancelReply(PickyConversationCancel(generation: generation, turn: turn))) }
            turn += 1
            effects.append(.utterance(PickyConversationUtterance(
                generation: generation, turn: turn, text: text,
                startMs: heard.startMs, endMs: max(heard.startMs, heard.endMs), typed: heard.typed
            )))
            effects.append(.clearFailure)
            failedTurn = nil
            phase = .thinking
            clearReply()
            return effects
        }
    }

    // MARK: Private

    /// AText, ADone, AErr: only the current turn's reply of the current generation, while waiting for or playing it.
    private mutating func receive(_ chunk: PickyConversationReplyChunk) -> [Effect] {
        guard chunk.generation == generation, isTalking, chunk.turn == turn else { return [] }
        switch chunk.kind {
        case .text:
            let text = (chunk.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            // A sentence seen before (the same index again) is not played twice.
            guard !text.isEmpty, chunk.index >= nextIndex, !replyEnded else { return [] }
            nextIndex = chunk.index + 1
            phase = .speaking
            queue.append(Sentence(turn: chunk.turn, index: chunk.index, text: text))
            if queue.count == 1, !holding { return speakHead() }
            return [.prefetch(text)]
        case .done:
            guard !replyEnded else { return [] }
            return finishReply()
        case .error:
            guard !replyEnded else { return [] }
            failedTurn = turn
            return [.failed(.replyFailed(reason: chunk.text))] + finishReply()
        }
    }

    private mutating func finishReply() -> [Effect] {
        if queue.isEmpty {
            phase = .listening
            replyEnded = false
        } else {
            replyEnded = true
        }
        return []
    }

    /// The head sentence is done with: the next one plays, or the floor goes back to the user once the reply has ended.
    private mutating func advance() -> [Effect] {
        queue.removeFirst()
        headStartedAtMs = nil
        headRequested = false
        if queue.isEmpty {
            if replyEnded {
                phase = .listening
                replyEnded = false
            }
            return []
        }
        return holding ? [] : speakHead()
    }

    private mutating func speakHead() -> [Effect] {
        guard let head = queue.first else { return [] }
        headRequested = true
        headStartedAtMs = nil
        return [.speak(head)]
    }

    /// The model's CutReport, with the sound stopped: the sentence that was sounding counts as heard up to now.
    private func cut(at now: Int) -> [Effect] {
        guard phase == .speaking, !queue.isEmpty else { return [] }
        var effects: [Effect] = [.stopSpeaking]
        if let head = queue.first, let started = headStartedAtMs {
            effects.append(.spoken(PickyConversationSpoken(
                generation: generation, turn: head.turn, text: head.text,
                startMs: started, endMs: max(now, started), interrupted: true
            )))
        }
        return effects
    }

    private mutating func clearReply() {
        queue = []
        replyEnded = false
        headStartedAtMs = nil
        headRequested = false
        nextIndex = 0
    }
}
