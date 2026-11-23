//
//  PickyConversationListener.swift
//  Picky
//
//  How the engine hears the user. Push-to-talk uses the dictation provider the user chose in Settings, fed with the
//  meeting's microphone while the key is down. Hands-free uses macOS 26's SpeechAnalyzer on the microphone with voice
//  processing on, and ends the user's words after a settled result and 1.2 seconds of quiet (`PickyConversationTurnDetector`).
//
//  Hands-free finds the start of speech from the recognizer's first unsettled result rather than from the sound level:
//  in the first second of the persona's voice, voice processing still lets some of it through (plan 7.1), loud enough for a
//  level threshold but never transcribed. Apple's voice detector (`SpeechDetector`, at the recommended medium level) stands
//  in front of the recognizer from macOS 27 and drops most of that leftover; what still comes through as punctuation alone
//  is not taken for words (`PickyConversationSpeech`). The recognizer's results still tell when words start and stop.
//
//  Neither listener is covered by unit tests (they need a microphone and a recognizer); the timing rule they use is.
//

import AVFoundation
import Foundation
import Speech

@MainActor
protocol PickyConversationListening: AnyObject {
    /// The user started to speak, or pressed the key.
    var onBegan: (() -> Void)? { get set }
    /// The words so far, while they may still change.
    var onHearing: ((String) -> Void)? { get set }
    /// The user stopped: what was understood (recording positions in ms), or nil when nothing was.
    var onEnded: ((PickyTalkMachine.Heard?) -> Void)? { get set }
    var onMicOpen: ((Bool) -> Void)? { get set }
    var onFailure: ((PickyConversationFailure) -> Void)? { get set }
    /// Before the recording starts: permissions, the provider or the recognizer's language model.
    func prepare() async throws
    /// The recording runs (after start and after each resume).
    func listen()
    func pause()
    func stop()
    /// Push-to-talk only.
    func pushToTalk(_ isDown: Bool)
    /// Before a pause or the end: words still being heard end now, within `limit`, and come out through `onEnded` (what was
    /// understood so far when the recognizer is slower than that). Returns at once when nothing is being heard.
    func settle(within limit: Duration) async
}

// MARK: Hands-free

@MainActor
final class PickyConversationHandsFreeListener: PickyConversationListening {
    var onBegan: (() -> Void)?
    var onHearing: ((String) -> Void)?
    var onEnded: ((PickyTalkMachine.Heard?) -> Void)?
    var onMicOpen: ((Bool) -> Void)?
    var onFailure: ((PickyConversationFailure) -> Void)?

    private let mic: PickyConversationMicSink
    private let locale: () -> Locale
    private var detector = PickyConversationTurnDetector()
    private var feed: PickyMeetingLiveFeed?
    private var speech: Any?
    private var timer: Task<Void, Never>?
    private var stretch = 0

    init(mic: PickyConversationMicSink, locale: @escaping () -> Locale = { PickyMeetingLanguage.speechLocale() }) {
        self.mic = mic
        self.locale = locale
    }

    func prepare() async throws {
        guard #available(macOS 26.0, *) else { throw PickyConversationError.handsFreeNeedsNewerMacOS }
        guard await SpeechTranscriber.supportedLocale(equivalentTo: locale()) != nil else { throw PickyConversationError.languageUnsupported }
        // The first stretch starts now, so the language model is installed before the recording begins; the feed keeps
        // what the microphone says until the recognizer is ready.
        try await startStretch()
    }

    func listen() {
        onMicOpen?(true)
        startTimer()
        guard feed == nil else { return }
        Task { [weak self] in
            do {
                try await self?.startStretch()
            } catch {
                self?.onFailure?(.listeningFailed(error.localizedDescription))
            }
        }
    }

    func pause() {
        endStretch()
        onMicOpen?(false)
    }

    func stop() {
        endStretch()
        onMicOpen?(false)
    }

    func pushToTalk(_ isDown: Bool) {}

    func settle(within limit: Duration) async {
        guard detector.inProgress else { return }
        // Words still unsettled get a moment to settle, so the turn is the recognizer's last word on them.
        let deadline = ContinuousClock.now + limit
        while detector.inProgress, detector.hasUnsettledWords, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(30))
        }
        deliver(detector.finishNow())
    }

    // MARK: Private

    private func startStretch() async throws {
        guard #available(macOS 26.0, *) else { throw PickyConversationError.handsFreeNeedsNewerMacOS }
        stretch += 1
        let current = stretch
        let feed = PickyMeetingLiveFeed()
        self.feed = feed
        mic.setSamplesHandler { start, samples in feed.feed(start: start, samples: samples) }
        do {
            let speech = try await PickyMeetingLiveSpeech.start(
                locale: locale(),
                skipsNonSpeech: true,
                onResult: { [weak self] result in
                    let origin = feed.originSeconds
                    let heardAt = feed.latestSeconds
                    let now = ProcessInfo.processInfo.systemUptime
                    Task { @MainActor [weak self] in
                        guard let self, self.stretch == current else { return }
                        self.observe(result, origin: origin, heardAt: heardAt, now: now)
                    }
                },
                onFailure: { [weak self] error in
                    Task { @MainActor [weak self] in
                        guard let self, self.stretch == current else { return }
                        self.onFailure?(.listeningFailed(error.localizedDescription))
                    }
                }
            )
            guard stretch == current, feed.install({ speech.feed($0) }) else {
                await speech.cancel()
                return
            }
            self.speech = speech
        } catch PickyMeetingLiveSpeech.Failure.languageUnsupported {
            if stretch == current { self.feed = nil }
            throw PickyConversationError.languageUnsupported
        } catch {
            if stretch == current { self.feed = nil }
            throw error
        }
    }

    private func endStretch() {
        stretch += 1
        timer?.cancel()
        timer = nil
        mic.setSamplesHandler(nil)
        feed?.close()
        feed = nil
        detector.reset()
        if #available(macOS 26.0, *), let speech = speech as? PickyMeetingLiveSpeech {
            Task { await speech.cancel() }
        }
        speech = nil
    }

    private func observe(_ result: PickyMeetingLiveSpeechResult, origin: TimeInterval, heardAt: TimeInterval, now: TimeInterval) {
        let began = detector.observe(
            text: result.text,
            isFinal: result.isFinal,
            start: result.start.map { origin + $0 },
            end: result.end.map { origin + $0 },
            heardAt: heardAt,
            at: now
        )
        if began { onBegan?() }
        if detector.inProgress { onHearing?(detector.hearing) }
    }

    private func startTimer() {
        timer?.cancel()
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(150))
                guard let self, !Task.isCancelled else { return }
                self.checkEnd()
            }
        }
    }

    private func checkEnd() {
        deliver(detector.checkOrAbandon(at: ProcessInfo.processInfo.systemUptime))
    }

    private func deliver(_ outcome: PickyConversationTurnDetector.Outcome) {
        switch outcome {
        case .none:
            return
        case .nothing:
            onEnded?(nil)
        case .words(let text, let start, let end):
            let startMs = Int(((start ?? end ?? 0) * 1_000).rounded())
            let endMs = Int(((end ?? start ?? 0) * 1_000).rounded())
            onEnded?(PickyTalkMachine.Heard(text: text, startMs: startMs, endMs: max(startMs, endMs)))
        }
    }
}

// MARK: Push-to-talk

/// Hands the microphone to a dictation session that is still starting: buffers wait until it is ready, then go to it in order,
/// from one thread at a time.
nonisolated final class PickyConversationDictationRelay: @unchecked Sendable {
    /// What a session that is slow to start can miss at most.
    static let maximumPendingBuffers = 600

    private let lock = NSLock()
    private var session: (any BuddyStreamingTranscriptionSession)?
    private var pending: [AVAudioPCMBuffer] = []
    private var closed = false

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        guard !closed else { lock.unlock(); return }
        if let session {
            lock.unlock()
            session.appendAudioBuffer(buffer)
            return
        }
        pending.append(buffer)
        if pending.count > Self.maximumPendingBuffers { pending.removeFirst() }
        lock.unlock()
    }

    func attach(_ newSession: any BuddyStreamingTranscriptionSession) {
        while true {
            lock.lock()
            guard !closed else { lock.unlock(); return }
            let backlog = pending
            pending = []
            if backlog.isEmpty {
                session = newSession
                lock.unlock()
                return
            }
            lock.unlock()
            for buffer in backlog { newSession.appendAudioBuffer(buffer) }
        }
    }

    func close() {
        lock.withLock {
            closed = true
            session = nil
            pending = []
        }
    }
}

/// What push-to-talk needs of the meeting's audio: the recording position and the microphone it opens while the key is down.
@MainActor
protocol PickyConversationPushToTalkAudio: AnyObject {
    var positionMs: Int { get }
    var mic: PickyConversationMicSink { get }
    func openMic() async throws
    func closeMic() async
}

extension PickyConversationAudio: PickyConversationPushToTalkAudio {}

@MainActor
final class PickyConversationPushToTalkListener: PickyConversationListening {
    /// A press shorter than this is a slip of the finger.
    static let minimumPress: TimeInterval = 0.3

    var onBegan: (() -> Void)?
    var onHearing: ((String) -> Void)?
    var onEnded: ((PickyTalkMachine.Heard?) -> Void)?
    var onMicOpen: ((Bool) -> Void)?
    var onFailure: ((PickyConversationFailure) -> Void)?

    private let audio: any PickyConversationPushToTalkAudio
    private let makeProvider: @MainActor () -> any BuddyTranscriptionProvider
    private var provider: (any BuddyTranscriptionProvider)?
    private var listening = false
    private var press: Press?

    private final class Press {
        let id = UUID()
        let startMs: Int
        let startedAt: TimeInterval
        var endMs: Int?
        let relay = PickyConversationDictationRelay()
        var session: (any BuddyStreamingTranscriptionSession)?
        var latest = ""
        var finalText: String?
        var finalizing = false
        var fallback: Task<Void, Never>?

        init(startMs: Int, startedAt: TimeInterval) {
            self.startMs = startMs
            self.startedAt = startedAt
        }
    }

    init(audio: any PickyConversationPushToTalkAudio, makeProvider: @escaping @MainActor () -> any BuddyTranscriptionProvider = { BuddyTranscriptionProviderFactory.makeDefaultProvider() }) {
        self.audio = audio
        self.makeProvider = makeProvider
    }

    func prepare() async throws {
        var chosen = makeProvider()
        if !chosen.isConfigured { chosen = AppleSpeechTranscriptionProvider() }
        if chosen.requiresSpeechRecognitionPermission { try await Self.requireSpeechRecognition() }
        provider = chosen
    }

    func listen() {
        listening = true
    }

    func pause() {
        listening = false
        abandonPress()
    }

    func stop() {
        listening = false
        abandonPress()
        audio.mic.setBufferHandler(nil)
    }

    func pushToTalk(_ isDown: Bool) {
        if isDown { keyDown() } else { keyUp() }
    }

    func settle(within limit: Duration) async {
        guard let press else { return }
        let id = press.id
        // A key still down counts as released now.
        if !press.finalizing { keyUp() }
        let deadline = ContinuousClock.now + limit
        while self.press?.id == id, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(20))
        }
        // The final text did not come in time: the words heard so far are the turn.
        finish(id: id, heard: true)
    }

    // MARK: Private

    private func keyDown() {
        // A press while the last one is still being transcribed is ignored: its words come first.
        guard listening, press == nil, let provider else { return }
        let press = Press(startMs: audio.positionMs, startedAt: ProcessInfo.processInfo.systemUptime)
        self.press = press
        let relay = press.relay
        audio.mic.setBufferHandler { buffer in relay.append(buffer) }
        onBegan?()
        onMicOpen?(true)
        let id = press.id
        Task { [weak self] in
            do {
                try await self?.audio.openMic()
            } catch {
                guard let self, self.press?.id == id else { return }
                self.onFailure?(.listeningFailed(error.localizedDescription))
                self.finish(id: id, heard: false)
            }
        }
        Task { [weak self] in
            do {
                let session = try await provider.startStreamingSession(
                    hints: BuddyTranscriptionHints(),
                    onTranscriptUpdate: { text in
                        Task { @MainActor [weak self] in self?.update(id: id, text: text) }
                    },
                    onFinalTranscriptReady: { text in
                        Task { @MainActor [weak self] in self?.settled(id: id, text: text) }
                    },
                    onError: { error in
                        Task { @MainActor [weak self] in self?.failed(id: id, error: error) }
                    }
                )
                guard let self, let current = self.press, current.id == id else {
                    session.cancel()
                    return
                }
                current.session = session
                current.relay.attach(session)
                if current.finalizing { self.requestFinal(current) }
            } catch {
                self?.sessionDidNotStart(id: id, error: error)
            }
        }
    }

    private func keyUp() {
        guard let press, !press.finalizing else { return }
        press.endMs = audio.positionMs
        press.finalizing = true
        onMicOpen?(false)
        let id = press.id
        let slip = ProcessInfo.processInfo.systemUptime - press.startedAt < Self.minimumPress
        Task { [weak self] in
            await self?.audio.closeMic()
            guard let self, let current = self.press, current.id == id else { return }
            if slip {
                self.finish(id: id, heard: false)
            } else if current.session != nil {
                self.requestFinal(current)
            }
            // Otherwise the session asks for its final text as soon as it is ready.
        }
    }

    private func requestFinal(_ press: Press) {
        guard press.fallback == nil, let session = press.session else { return }
        session.requestFinalTranscript()
        let id = press.id
        let delay = session.finalTranscriptFallbackDelaySeconds
        press.fallback = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            self?.finish(id: id, heard: true)
        }
    }

    private func update(id: UUID, text: String) {
        guard let press, press.id == id else { return }
        press.latest = text
        onHearing?(text)
    }

    private func settled(id: UUID, text: String) {
        guard let press, press.id == id else { return }
        press.finalText = text
        if press.finalizing { finish(id: id, heard: true) }
    }

    private func failed(id: UUID, error: Error) {
        guard let press, press.id == id else { return }
        if press.finalizing, !press.latest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            finish(id: id, heard: true)
            return
        }
        onFailure?(.listeningFailed(error.localizedDescription))
        if press.finalizing { finish(id: id, heard: false) }
    }

    /// Nothing will hear this press: it ends here, with nothing heard, so the key's next press starts a new one.
    private func sessionDidNotStart(id: UUID, error: Error) {
        guard let press, press.id == id else { return }
        onFailure?(.listeningFailed(error.localizedDescription))
        finish(id: id, heard: false)
    }

    private func finish(id: UUID, heard: Bool) {
        guard let press, press.id == id else { return }
        self.press = nil
        press.fallback?.cancel()
        press.relay.close()
        press.session?.cancel()
        audio.mic.setBufferHandler(nil)
        if !press.finalizing {
            onMicOpen?(false)
            Task { [audio] in await audio.closeMic() }
        }
        let text = (press.finalText ?? press.latest).trimmingCharacters(in: .whitespacesAndNewlines)
        guard heard, PickyConversationSpeech.hasWords(text) else {
            onEnded?(nil)
            return
        }
        let endMs = press.endMs ?? audio.positionMs
        onEnded?(PickyTalkMachine.Heard(text: text, startMs: press.startMs, endMs: max(press.startMs, endMs)))
    }

    private func abandonPress() {
        guard let press else { return }
        self.press = nil
        press.fallback?.cancel()
        press.relay.close()
        press.session?.cancel()
        audio.mic.setBufferHandler(nil)
        onMicOpen?(false)
        Task { [audio] in await audio.closeMic() }
    }

    private static func requireSpeechRecognition() async throws {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            return
        case .notDetermined:
            let status = try? await PickySystemPermissionGateway.shared.requestSpeechRecognitionAuthorization()
            if status == .authorized { return }
            throw PickyConversationError.speechRecognitionDenied
        default:
            throw PickyConversationError.speechRecognitionDenied
        }
    }
}
