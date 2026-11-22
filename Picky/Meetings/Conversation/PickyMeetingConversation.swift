//
//  PickyMeetingConversation.swift
//  Picky
//
//  The conversation engine of a virtual meeting (docs/virtual-meeting-implementation.md 6.3): it runs the talk machine and
//  carries out what it decides with the recording, the voice, and the listener. Everything the rest of the app needs is in
//  `PickyMeetingConversing`; the three parts sit behind protocols so the wiring is tested with fakes.
//

import Foundation

@MainActor
final class PickyMeetingConversation: PickyMeetingConversing {
    struct Parts {
        var recording: any PickyConversationRecording
        var speaker: any PickyConversationSpeaking
        var listener: any PickyConversationListening
    }

    let live = PickyConversationLive()
    var onUtterance: ((PickyConversationUtterance) -> Void)?
    var onSpoken: ((PickyConversationSpoken) -> Void)?
    var onCancelReply: ((PickyConversationCancel) -> Void)?
    var onSilence: (() -> Void)?
    var onUnexpectedStop: ((Error) -> Void)?
    private(set) var activeMeetingID: String?

    /// How long pausing or ending waits for the words the user is finishing (a released key's final text, the end of a sentence
    /// in hands-free), so they are sent before the pause or the end instead of being dropped.
    static let settleLimit: Duration = .milliseconds(1_500)

    private let makeParts: @MainActor (PickyConversationMode) -> Parts
    private let uptime: () -> TimeInterval
    private let tickInterval: Duration
    private var parts: Parts?
    private var machine = PickyTalkMachine()
    private var mode: PickyConversationMode = .pushToTalk
    private var personaName = ""
    private var silence = PickyConversationSilenceClock(now: 0)
    private var clock: Task<Void, Never>?
    /// Bumped whenever the voice is told to speak or stop, so a late callback of an earlier sentence is ignored.
    private var speechToken = 0
    private var pendingEvents: [PickyTalkMachine.Event] = []
    private var handling = false
    /// Hands-free: the voice shortcut went to the main Picky, so the meeting does not listen until it is released.
    private var listeningHeld = false
    /// The start that is getting ready, so it can be given up.
    private var preparation: Preparation?

    init(
        makeParts: @escaping @MainActor (PickyConversationMode) -> Parts = PickyMeetingConversation.liveParts,
        uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        tickInterval: Duration = .milliseconds(250)
    ) {
        self.makeParts = makeParts
        self.uptime = uptime
        self.tickInterval = tickInterval
    }

    static func liveParts(_ mode: PickyConversationMode) -> Parts {
        let audio = PickyConversationAudio(mode: mode)
        let voice = PickyConversationVoice(provider: PickyConversationVoiceFactory.make(output: audio.output), output: audio.output)
        let listener: any PickyConversationListening = switch mode {
        case .handsFree: PickyConversationHandsFreeListener(mic: audio.mic)
        case .pushToTalk: PickyConversationPushToTalkListener(audio: audio)
        }
        return Parts(recording: audio, speaker: voice, listener: listener)
    }

    // MARK: PickyMeetingConversing

    func start(_ request: PickyConversationStart) async throws {
        if let active = activeMeetingID { throw PickyMeetingCaptureError.alreadyRecording(meetingID: active) }
        if request.mode == .handsFree {
            guard #available(macOS 26.0, *) else { throw PickyConversationError.handsFreeNeedsNewerMacOS }
        }
        activeMeetingID = request.meetingID
        live.reset()
        live.setPreparing(true)
        let parts = makeParts(request.mode)
        wire(parts)
        do {
            try await prepare(parts.listener, meetingID: request.meetingID)
            try await parts.recording.start(folder: request.folder, offsetMs: request.offsetMs)
        } catch {
            parts.listener.stop()
            activeMeetingID = nil
            live.setPreparing(false)
            throw error
        }
        live.setPreparing(false)
        self.parts = parts
        mode = request.mode
        personaName = request.personaName
        machine = PickyTalkMachine()
        listeningHeld = false
        silence = PickyConversationSilenceClock(now: uptime())
        handle(.start(generation: request.generation, turn: request.turn, replyPending: request.replyPending))
        parts.listener.listen()
        startClock()
        refresh()
    }

    var preparingMeetingID: String? { preparation?.meetingID }

    func cancelPreparation() {
        preparation?.finish(.failure(CancellationError()))
    }

    /// The listener gets ready (the first hands-free meeting downloads the recognizer's language model) unless the preparation is
    /// given up first: then `start` goes on at once, and the listener's late readiness is dropped by its `stop()`.
    private func prepare(_ listener: any PickyConversationListening, meetingID: String) async throws {
        let work = Task { @MainActor in try await listener.prepare() }
        defer { preparation = nil }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let pending = Preparation(meetingID: meetingID, work: work, continuation: continuation)
            preparation = pending
            Task { @MainActor in pending.finish(await work.result) }
        }
    }

    func pause() async {
        await settleWords()
        guard let parts else { return }
        handle(.pauseRequested)
        parts.listener.pause()
        stopVoice()
        await parts.recording.pause()
        refresh()
    }

    func resume(turn: Int, replyPending: Bool) async throws {
        guard let parts else { throw PickyMeetingCaptureError.notRecording }
        try await parts.recording.resume()
        handle(.resumeRequested(turn: turn, replyPending: replyPending))
        silence.activity(at: uptime())
        if !listeningHeld { parts.listener.listen() }
        refresh()
    }

    func stop() async throws -> PickyMeetingCaptureResult {
        await settleWords()
        guard let parts else { throw PickyMeetingCaptureError.notRecording }
        handle(.stopRequested)
        parts.listener.stop()
        stopVoice()
        clock?.cancel()
        clock = nil
        defer {
            self.parts = nil
            activeMeetingID = nil
            listeningHeld = false
            live.setFloor(.off)
            live.setMicOpen(false)
        }
        let result = try await parts.recording.stop()
        live.setElapsed(Double(result.durationMs) / 1_000)
        return result
    }

    func receive(_ chunk: PickyConversationReplyChunk) {
        handle(.reply(chunk))
    }

    func submitTyped(_ text: String) {
        guard let parts, machine.isLive else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let now = parts.recording.positionMs
        silence.activity(at: uptime())
        handle(.userEnded(PickyTalkMachine.Heard(text: trimmed, startMs: now, endMs: now, typed: true)))
    }

    func pushToTalk(_ isDown: Bool) {
        guard let parts, mode == .pushToTalk else { return }
        guard machine.isLive || !isDown else { return }
        parts.listener.pushToTalk(isDown)
    }

    func holdListening(_ held: Bool) {
        guard let parts, mode == .handsFree, held != listeningHeld else { return }
        listeningHeld = held
        if held {
            parts.listener.pause()
            // Words the user had begun are dropped: they were meant for the main Picky. A reply that waited for them plays.
            live.clearHearing()
            if machine.holding { handle(.userEnded(nil)) }
        } else {
            // The time spent talking to the main Picky is not the meeting's silence.
            silence.activity(at: uptime())
            if machine.phase != .paused, machine.phase != .off { parts.listener.listen() }
        }
        refresh()
    }

    /// The words being heard become the user's turn before the floor is taken away: the utterance leaves before the pause or the end.
    private func settleWords() async {
        guard let parts, machine.isLive else { return }
        await parts.listener.settle(within: Self.settleLimit)
    }

    // MARK: Wiring

    private func wire(_ parts: Parts) {
        parts.listener.onBegan = { [weak self] in
            guard let self else { return }
            silence.activity(at: uptime())
            handle(.userBegan)
        }
        parts.listener.onHearing = { [weak self] text in
            guard let self, machine.isLive else { return }
            live.showHearing(text, turn: machine.turn + 1)
        }
        parts.listener.onEnded = { [weak self] heard in
            guard let self else { return }
            silence.activity(at: uptime())
            if heard == nil { live.clearHearing() }
            handle(.userEnded(heard))
            if !machine.isLive { live.clearHearing() }
        }
        parts.listener.onMicOpen = { [weak self] open in
            self?.live.setMicOpen(open)
            self?.refresh()
        }
        parts.listener.onFailure = { [weak self] failure in
            self?.live.setFailure(failure)
        }
        parts.recording.onUnexpectedStop = { [weak self] message in
            guard let self else { return }
            live.setFailure(.audioStopped(message))
            onUnexpectedStop?(PickyMeetingCaptureError.captureFailed(message))
        }
    }

    /// Runs one event through the machine and carries out its effects. An event raised while effects are being carried out
    /// (a voice that fails at once) waits for them, so messages leave in the machine's order.
    private func handle(_ event: PickyTalkMachine.Event) {
        pendingEvents.append(event)
        guard !handling else { return }
        handling = true
        defer { handling = false }
        while !pendingEvents.isEmpty {
            let next = pendingEvents.removeFirst()
            let now = parts?.recording.positionMs ?? 0
            for effect in machine.handle(next, at: now) { apply(effect) }
        }
        refresh()
    }

    private func apply(_ effect: PickyTalkMachine.Effect) {
        switch effect {
        case .speak(let sentence):
            guard let speaker = parts?.speaker else { return }
            speechToken += 1
            let token = speechToken
            speaker.speak(
                sentence.text,
                turn: sentence.turn,
                onStarted: { [weak self] in
                    guard let self, speechToken == token else { return }
                    handle(.sentenceStarted)
                },
                onCut: { [weak self] in
                    guard let self, speechToken == token else { return }
                    handle(.sentenceCut)
                },
                onFinish: { [weak self] played in
                    guard let self, speechToken == token else { return }
                    handle(.sentenceEnded(played: played))
                }
            )
        case .prefetch(let text):
            parts?.speaker.prefetch(text)
        case .stopSpeaking:
            stopVoice()
        case .spoken(let spoken):
            onSpoken?(spoken)
        case .cancelReply(let cancel):
            onCancelReply?(cancel)
        case .utterance(let utterance):
            live.showUtterance(utterance.text, turn: utterance.turn, typed: utterance.typed)
            onUtterance?(utterance)
        case .showSpoken(let sentence):
            silence.activity(at: uptime())
            live.showSpoken(sentence.text, turn: sentence.turn, name: personaName)
        case .failed(let failure):
            live.setFailure(failure)
        case .clearFailure:
            live.setFailure(nil)
        }
    }

    private func stopVoice() {
        speechToken += 1
        parts?.speaker.stop()
    }

    private func startClock() {
        clock?.cancel()
        clock = Task { [weak self, tickInterval] in
            while !Task.isCancelled {
                try? await Task.sleep(for: tickInterval)
                guard let self, !Task.isCancelled else { return }
                tick()
            }
        }
    }

    private func tick() {
        guard parts != nil else { return }
        refresh()
        guard mode == .handsFree else { return }
        if listeningHeld { silence.activity(at: uptime()) }
        let quiet = machine.phase == .listening && !machine.holding && !listeningHeld
        if silence.check(at: uptime(), quiet: quiet) { onSilence?() }
    }

    private func refresh() {
        if let parts { live.setElapsed(Double(parts.recording.positionMs) / 1_000) }
        live.setFloor(floor)
    }

    /// One preparation of a start: it ends once, by the listener being ready, failing, or the preparation being given up.
    private final class Preparation {
        let meetingID: String
        private let work: Task<Void, Error>
        private var continuation: CheckedContinuation<Void, Error>?

        init(meetingID: String, work: Task<Void, Error>, continuation: CheckedContinuation<Void, Error>) {
            self.meetingID = meetingID
            self.work = work
            self.continuation = continuation
        }

        func finish(_ result: Result<Void, Error>) {
            guard let continuation else { return }
            self.continuation = nil
            if case .failure = result { work.cancel() }
            continuation.resume(with: result)
        }
    }

    private var floor: PickyConversationFloor {
        switch machine.phase {
        case .off: .off
        case .paused: .paused
        case .listening: mode == .pushToTalk && !live.isMicOpen ? .waitingForKey : .listening
        case .thinking: machine.holding ? .listening : .thinking
        case .speaking: machine.isSounding ? .speaking : (machine.holding ? .listening : .thinking)
        }
    }
}
