//
//  PickyStreamingSpeechPlayback.swift
//  Picky
//
//  Plays remote text-to-speech audio while it downloads. ElevenLabs, OpenAI,
//  and Azure OpenAI return raw 16-bit little-endian mono PCM over chunked HTTP,
//  so the first sound starts at the first chunk instead of after the whole
//  sentence has been synthesized (ElevenLabs eleven_v4: about 0.8s instead of
//  1.9 to 2.6s for a 50 to 75 character Korean sentence, measured 2026-10-31).
//

import AVFoundation
import Foundation

/// Plays a stream of 16-bit little-endian mono PCM chunks.
@MainActor
protocol PickyPCMStreamPlaying: AnyObject {
    /// Prepares for a new utterance. `onFailure` runs if the audio output
    /// cannot start, after which nothing queued for this utterance is heard.
    func start(sampleRate: Double, onFailure: @escaping () -> Void)
    /// Queues raw samples. Byte counts are always even.
    func enqueue(_ samples: Data)
    /// Called once no more samples will arrive; `onPlaybackFinished` runs after
    /// every queued sample has been heard.
    func finishInput(onPlaybackFinished: @escaping () -> Void)
    func stop()
}

/// A non-2xx answer, carried out of the download's background task as plain
/// values and mapped to the provider's own error on the main actor.
nonisolated struct PickyStreamingHTTPFailure: Error, Sendable {
    let statusCode: Int
    let body: String
}

/// One streamed synthesis request. It downloads even with no consumer attached,
/// so a prefetched sentence keeps its audio until `speak` claims it, and a
/// consumer that attaches late first receives everything already downloaded.
@MainActor
final class PickyStreamingAudioDownload {
    enum State {
        case running
        case finished
        case failed(Error)
    }

    /// Delivered chunk size: 50ms at 24kHz. Small enough that the first sound is
    /// not held back, large enough to avoid scheduling thousands of buffers.
    nonisolated static let chunkByteCount = 2_400

    private(set) var state: State = .running
    private var chunks: [Data] = []
    private var onChunk: ((Data) -> Void)?
    private var onComplete: ((Error?) -> Void)?
    private var task: Task<Void, Never>?
    /// Maps an HTTP failure to the provider's error, on the main actor.
    private let httpError: (Int, String) -> Error
    /// Runs once when the download finishes or fails (never after `cancel`),
    /// so the owner can hand its connection slot to the next request.
    private var onSettled: (() -> Void)?

    /// True while the request still holds a connection to the provider.
    var isRunning: Bool { task != nil }

    var hasFailed: Bool {
        if case .failed = state { return true }
        return false
    }

    /// - Parameter retryDelays: waits before each new attempt after HTTP 429.
    ///   Providers answer 429 when the account's concurrent request limit is
    ///   reached or they are busy (ElevenLabs: `too_many_concurrent_requests`
    ///   or `system_busy`, https://elevenlabs.io/docs/help-center/technical/api-error-code-429),
    ///   both of which usually clear within a second.
    init(
        request: URLRequest,
        urlSession: URLSession,
        retryDelays: [Duration] = [],
        httpError: @escaping (_ statusCode: Int, _ body: String) -> Error,
        onSettled: (() -> Void)? = nil
    ) {
        self.httpError = httpError
        self.onSettled = onSettled
        // Read off the main actor; only whole chunks hop back to it.
        task = Task.detached(priority: .userInitiated) { [weak self] in
            do {
                var attempt = 0
                var (bytes, response) = try await urlSession.bytes(for: request)
                while let http = response as? HTTPURLResponse, http.statusCode == 429, attempt < retryDelays.count {
                    let delay = retryDelays[attempt]
                    attempt += 1
                    PickyLog.notice(
                        .speech,
                        prefix: "🔊",
                        message: "streaming TTS got HTTP 429, retry \(attempt)/\(retryDelays.count) after \(delay)"
                    )
                    bytes.task.cancel()
                    try await Task.sleep(for: delay)
                    (bytes, response) = try await urlSession.bytes(for: request)
                }
                if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                    var body = Data()
                    for try await byte in bytes {
                        body.append(byte)
                        if body.count >= 4_096 { break }
                    }
                    throw PickyStreamingHTTPFailure(statusCode: http.statusCode, body: String(data: body, encoding: .utf8) ?? "")
                }
                var pending = Data()
                pending.reserveCapacity(Self.chunkByteCount)
                for try await byte in bytes {
                    pending.append(byte)
                    if pending.count >= Self.chunkByteCount {
                        try Task.checkCancellation()
                        let chunk = pending
                        await self?.deliver(chunk)
                        pending = Data()
                        pending.reserveCapacity(Self.chunkByteCount)
                    }
                }
                try Task.checkCancellation()
                let tail = pending
                await self?.finishDownload(tail: tail)
            } catch {
                guard !Task.isCancelled else { return }
                await self?.complete(error)
            }
        }
    }

    /// Attaches the single consumer. Already-downloaded chunks are replayed
    /// synchronously; if the download already ended, `onComplete` runs too.
    func attach(onChunk: @escaping (Data) -> Void, onComplete: @escaping (Error?) -> Void) {
        for chunk in chunks { onChunk(chunk) }
        chunks.removeAll()
        switch state {
        case .running:
            self.onChunk = onChunk
            self.onComplete = onComplete
        case .finished:
            onComplete(nil)
        case .failed(let error):
            onComplete(error)
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
        onChunk = nil
        onComplete = nil
        onSettled = nil
        chunks.removeAll()
    }

    private func finishDownload(tail: Data) {
        if !tail.isEmpty { deliver(tail) }
        complete(nil)
    }

    private func deliver(_ chunk: Data) {
        guard task != nil else { return }
        if let onChunk {
            onChunk(chunk)
        } else {
            chunks.append(chunk)
        }
    }

    private func complete(_ rawError: Error?) {
        guard task != nil else { return }
        let error = (rawError as? PickyStreamingHTTPFailure).map { httpError($0.statusCode, $0.body) } ?? rawError
        state = error.map(State.failed) ?? .finished
        task = nil
        let callback = onComplete
        let settled = onSettled
        onChunk = nil
        onComplete = nil
        onSettled = nil
        callback?(error)
        settled?()
    }
}

/// Sentence playback shared by the streaming providers: one active utterance,
/// an ordered queue of prefetched sentences, and the finish rules below.
///
/// - At most `maxConcurrentDownloads` requests are open at once, one of them
///   reserved for the sentence being spoken. A long reply queues every
///   sentence at once; sending them all would exceed the provider account's
///   concurrency limit (ElevenLabs Free allows 2 text-to-speech requests in
///   parallel) and turn the next sentences into instant HTTP 429 failures.
///   Prefetches therefore start in reply order, the next sentence first, and
///   the rest wait instead of being sent and cancelled.
/// - A 429 is retried after a short backoff before the sentence counts as failed.
/// - A prefetch that failed is not reused; the sentence is requested again
///   when its turn comes.
///
/// - A download that fails before any audio was queued reports `false`, so the
///   fallback provider can speak the sentence instead.
/// - A download that fails after audio started plays what arrived and reports
///   `true`. Reporting failure there would make the fallback repeat the whole
///   sentence over the part the user already heard.
@MainActor
final class PickyStreamingSpeechPlayback {
    private let providerLabel: String
    private let sampleRate: Double
    private let urlSession: URLSession
    private let makePlayer: () -> any PickyPCMStreamPlaying
    private let httpError: (Int, String) -> Error
    private let maxPrefetchEntries: Int
    private let maxConcurrentDownloads: Int
    private let retryDelays: [Duration]
    /// One player is reused for every sentence; `stop` resets it between them.
    private lazy var player: any PickyPCMStreamPlaying = makePlayer()

    private var active: ActiveUtterance?
    /// Diagnostics: told when the spoken utterance's first samples reach the output.
    var milestoneHandler: ((PickySpeechPlaybackMilestone) -> Void)?
    /// Prefetched sentences in reply order, started or still waiting for a slot.
    private var prefetchOrder: [String] = []
    private var prefetched: [String: PickyStreamingAudioDownload] = [:]
    private var waitingPrefetches: [String: URLRequest] = [:]

    private final class ActiveUtterance {
        let id = UUID()
        let download: PickyStreamingAudioDownload
        let player: any PickyPCMStreamPlaying
        var onFinish: ((Bool) -> Void)?
        var queuedBytes = 0
        var carry = Data()

        init(download: PickyStreamingAudioDownload, player: any PickyPCMStreamPlaying, onFinish: @escaping (Bool) -> Void) {
            self.download = download
            self.player = player
            self.onFinish = onFinish
        }
    }

    init(
        providerLabel: String,
        sampleRate: Double,
        urlSession: URLSession,
        makePlayer: (() -> any PickyPCMStreamPlaying)? = nil,
        httpError: @escaping (Int, String) -> Error,
        maxPrefetchEntries: Int = 16,
        maxConcurrentDownloads: Int = 2,
        retryDelays: [Duration] = [.milliseconds(400), .milliseconds(1_200)]
    ) {
        self.providerLabel = providerLabel
        self.sampleRate = sampleRate
        self.urlSession = urlSession
        self.makePlayer = makePlayer ?? { PickyAVAudioEnginePCMStreamPlayer() }
        self.httpError = httpError
        self.maxPrefetchEntries = maxPrefetchEntries
        self.maxConcurrentDownloads = max(2, maxConcurrentDownloads)
        self.retryDelays = retryDelays
    }

    var isSpeaking: Bool { active != nil }

    /// Starts `key`'s audio, reusing its prefetched download when there is one.
    /// Replaces the current utterance without calling its `onFinish`. Sentences
    /// queued before `key` were skipped, so their prefetches are dropped; later
    /// ones stay queued.
    func speak(key: String, request: () throws -> URLRequest, onFinish: @escaping (Bool) -> Void) -> Bool {
        let reused = takePrefetched(key)
        cancelActive()

        let download: PickyStreamingAudioDownload
        if let reused {
            download = reused
        } else {
            do {
                download = makeDownload(try request())
            } catch {
                print("🔊 \(providerLabel) TTS request build failed: \(error.localizedDescription)")
                startWaitingPrefetches()
                return false
            }
        }

        let player = self.player
        let utterance = ActiveUtterance(download: download, player: player, onFinish: onFinish)
        active = utterance
        let utteranceID = utterance.id
        player.start(sampleRate: sampleRate) { [weak self, providerLabel] in
            print("🔊 \(providerLabel) TTS audio output failed to start")
            self?.finish(utteranceID: utteranceID, didFinish: false)
        }
        download.attach(
            onChunk: { [weak self] chunk in self?.enqueue(chunk, utteranceID: utteranceID) },
            onComplete: { [weak self] error in self?.downloadEnded(error, utteranceID: utteranceID) }
        )
        startWaitingPrefetches()
        return true
    }

    /// Queues `key` behind the sentences already queued. Its request starts as
    /// soon as a connection slot is free. A full queue ignores the sentence; it
    /// is then requested when spoken.
    func prefetch(key: String, request: () throws -> URLRequest) {
        guard prefetched[key] == nil, waitingPrefetches[key] == nil,
              prefetchOrder.count < maxPrefetchEntries,
              let built = try? request() else { return }
        waitingPrefetches[key] = built
        prefetchOrder.append(key)
        startWaitingPrefetches()
    }

    /// Stops playback and drops every prefetched download, without callbacks.
    func stop() {
        cancelActive()
        for download in prefetched.values { download.cancel() }
        prefetched.removeAll()
        waitingPrefetches.removeAll()
        prefetchOrder.removeAll()
    }

    private func makeDownload(_ request: URLRequest) -> PickyStreamingAudioDownload {
        PickyStreamingAudioDownload(
            request: request,
            urlSession: urlSession,
            retryDelays: retryDelays,
            httpError: httpError,
            onSettled: { [weak self] in self?.startWaitingPrefetches() }
        )
    }

    /// Takes `key`'s usable prefetch out of the queue and drops every sentence
    /// queued before it. A failed prefetch is discarded so the caller requests
    /// the sentence again; one still waiting for a slot starts now as the
    /// active request.
    private func takePrefetched(_ key: String) -> PickyStreamingAudioDownload? {
        guard let index = prefetchOrder.firstIndex(of: key) else { return nil }
        for skipped in prefetchOrder[..<index] {
            prefetched.removeValue(forKey: skipped)?.cancel()
            waitingPrefetches.removeValue(forKey: skipped)
        }
        prefetchOrder.removeFirst(index + 1)
        if let waiting = waitingPrefetches.removeValue(forKey: key) {
            return makeDownload(waiting)
        }
        guard let download = prefetched.removeValue(forKey: key) else { return nil }
        guard !download.hasFailed else { return nil }
        return download
    }

    /// Starts queued prefetches in reply order while a slot is free. One slot
    /// always stays reserved for the sentence being spoken.
    private func startWaitingPrefetches() {
        let prefetchSlots = maxConcurrentDownloads - 1
        var running = prefetched.values.filter(\.isRunning).count
        for key in prefetchOrder where running < prefetchSlots {
            guard let request = waitingPrefetches.removeValue(forKey: key) else { continue }
            prefetched[key] = makeDownload(request)
            running += 1
        }
    }

    private func cancelActive() {
        guard let utterance = active else { return }
        active = nil
        utterance.onFinish = nil
        utterance.download.cancel()
        utterance.player.stop()
    }

    private func enqueue(_ chunk: Data, utteranceID: UUID) {
        guard let utterance = active, utterance.id == utteranceID else { return }
        // A sample can straddle two chunks; keep its odd byte for the next one.
        var bytes = utterance.carry
        bytes.append(chunk)
        let evenCount = bytes.count & ~1
        utterance.carry = evenCount < bytes.count ? Data(bytes.suffix(1)) : Data()
        guard evenCount > 0 else { return }
        let isFirstAudio = utterance.queuedBytes == 0
        utterance.queuedBytes += evenCount
        utterance.player.enqueue(Data(bytes.prefix(evenCount)))
        // The output node is already playing, so the first queued buffer is heard at once.
        if isFirstAudio {
            milestoneHandler?(PickySpeechPlaybackMilestone(kind: .audioStarted, provider: providerLabel.lowercased()))
        }
    }

    private func downloadEnded(_ error: Error?, utteranceID: UUID) {
        guard let utterance = active, utterance.id == utteranceID else { return }
        if utterance.queuedBytes == 0 {
            if let error {
                print("🔊 \(providerLabel) TTS failed: \(error.localizedDescription)")
            } else {
                print("🔊 \(providerLabel) TTS returned no audio")
            }
            finish(utteranceID: utteranceID, didFinish: false)
            return
        }
        if let error {
            print("🔊 \(providerLabel) TTS stream ended early after \(utterance.queuedBytes) bytes; playing what arrived: \(error.localizedDescription)")
        }
        utterance.player.finishInput { [weak self] in
            self?.finish(utteranceID: utteranceID, didFinish: true)
        }
    }

    private func finish(utteranceID: UUID, didFinish: Bool) {
        guard let utterance = active, utterance.id == utteranceID else { return }
        active = nil
        utterance.download.cancel()
        utterance.player.stop()
        let callback = utterance.onFinish
        utterance.onFinish = nil
        callback?(didFinish)
        startWaitingPrefetches()
    }
}

/// `AVAudioEngine` player for streamed PCM.
///
/// Every engine call runs on `PickyPCMEngineController`'s serial queue:
/// `AVAudioPlayerNode.stop()` alone blocks for 120 to 460ms (measured), which
/// on the main actor would freeze the HUD at every sentence end and barge-in.
/// The main actor only counts which buffers are still unheard.
@MainActor
final class PickyAVAudioEnginePCMStreamPlayer: PickyPCMStreamPlaying {
    private let controller = PickyPCMEngineController()
    /// Bumped per utterance and on stop, so late callbacks are ignored.
    private var generation = 0
    private var unheardBuffers = 0
    private var inputFinished = false
    private var onPlaybackFinished: (() -> Void)?

    func start(sampleRate: Double, onFailure: @escaping () -> Void) {
        generation += 1
        unheardBuffers = 0
        inputFinished = false
        onPlaybackFinished = nil
        let generation = generation
        controller.start(sampleRate: sampleRate, generation: generation) { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.generation == generation else { return }
                onFailure()
            }
        }
    }

    func enqueue(_ samples: Data) {
        unheardBuffers += 1
        let generation = generation
        controller.schedule(samples, generation: generation) { [weak self] in
            Task { @MainActor [weak self] in self?.bufferPlayed(generation: generation) }
        }
    }

    func finishInput(onPlaybackFinished: @escaping () -> Void) {
        inputFinished = true
        self.onPlaybackFinished = onPlaybackFinished
        finishIfDrained()
    }

    func stop() {
        // Only an interrupted utterance has buffers to throw away. After a
        // natural finish the node keeps running so the next sentence starts on
        // it at once.
        let interrupted = unheardBuffers > 0
        generation += 1
        unheardBuffers = 0
        inputFinished = false
        onPlaybackFinished = nil
        controller.stop(generation: generation, discardQueuedAudio: interrupted)
    }

    private func bufferPlayed(generation: Int) {
        guard generation == self.generation, unheardBuffers > 0 else { return }
        unheardBuffers -= 1
        finishIfDrained()
    }

    private func finishIfDrained() {
        guard inputFinished, unheardBuffers == 0, let callback = onPlaybackFinished else { return }
        onPlaybackFinished = nil
        callback()
    }
}

/// Owns the `AVAudioEngine`; all state below is confined to `queue`. It only
/// uses the output side: touching `inputNode` would trigger the microphone
/// permission prompt.
nonisolated final class PickyPCMEngineController: @unchecked Sendable {
    /// The engine stops after this long without a new utterance.
    private static let idleStopDelay: TimeInterval = 3

    private let queue = DispatchQueue(label: "com.jonghakseo.picky.streaming-tts-engine", qos: .userInitiated)
    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private var format: AVAudioFormat?
    private var currentGeneration = 0
    /// Scheduled and not yet heard, kept so they can be scheduled again when an
    /// output device change stops the engine.
    private var pending: [(id: Int, buffer: AVAudioPCMBuffer, onPlayed: @Sendable () -> Void)] = []
    private var nextBufferID = 0
    /// Bumped whenever scheduled buffers are dropped (stop, device change), so
    /// their completion callbacks are ignored.
    private var scheduleEpoch = 0
    private var idleStop: DispatchWorkItem?
    private var configurationObserver: NSObjectProtocol?

    init() {
        // Connecting or removing an output device (AirPods, for example) stops
        // the engine and drops scheduled buffers.
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: nil
        ) { [weak self] _ in
            self?.queue.async { self?.restartAfterConfigurationChange() }
        }
    }

    deinit {
        if let configurationObserver {
            NotificationCenter.default.removeObserver(configurationObserver)
        }
    }

    func start(sampleRate: Double, generation: Int, onFailure: @escaping @Sendable () -> Void) {
        queue.async { [self] in
            idleStop?.cancel()
            idleStop = nil
            currentGeneration = generation
            do {
                try ensureRunning(sampleRate: sampleRate)
            } catch {
                print("🔊 Streaming TTS engine failed to start: \(error.localizedDescription)")
                onFailure()
            }
        }
    }

    func schedule(_ samples: Data, generation: Int, onPlayed: @escaping @Sendable () -> Void) {
        queue.async { [self] in
            guard generation == currentGeneration,
                  let format,
                  let buffer = Self.makeBuffer(samples, format: format) else { return }
            let id = nextBufferID
            nextBufferID += 1
            pending.append((id, buffer, onPlayed))
            scheduleOnNode(buffer, id: id)
        }
    }

    func stop(generation: Int, discardQueuedAudio: Bool) {
        queue.async { [self] in
            currentGeneration = generation
            if discardQueuedAudio, !pending.isEmpty {
                scheduleEpoch += 1
                pending.removeAll()
                playerNode.stop()
            }
            scheduleIdleStop()
        }
    }

    private func ensureRunning(sampleRate: Double) throws {
        if format?.sampleRate != sampleRate {
            guard let newFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else {
                throw PickyPCMStreamPlayerError.unsupportedFormat
            }
            if format == nil {
                engine.attach(playerNode)
            } else {
                playerNode.stop()
                engine.disconnectNodeOutput(playerNode)
            }
            engine.connect(playerNode, to: engine.mainMixerNode, format: newFormat)
            format = newFormat
        }
        if !engine.isRunning {
            engine.prepare()
            try engine.start()
        }
        if !playerNode.isPlaying {
            playerNode.play()
        }
    }

    private func scheduleOnNode(_ buffer: AVAudioPCMBuffer, id: Int) {
        let epoch = scheduleEpoch
        // The completion runs on an audio render thread.
        playerNode.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            self?.queue.async { self?.bufferPlayed(id: id, epoch: epoch) }
        }
    }

    private func bufferPlayed(id: Int, epoch: Int) {
        guard epoch == scheduleEpoch, let index = pending.firstIndex(where: { $0.id == id }) else { return }
        let entry = pending.remove(at: index)
        entry.onPlayed()
    }

    private func scheduleIdleStop() {
        idleStop?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.pending.isEmpty else { return }
            self.playerNode.stop()
            self.engine.stop()
        }
        idleStop = work
        queue.asyncAfter(deadline: .now() + Self.idleStopDelay, execute: work)
    }

    private func restartAfterConfigurationChange() {
        guard let format, !pending.isEmpty else { return }
        scheduleEpoch += 1
        playerNode.stop()
        engine.disconnectNodeOutput(playerNode)
        engine.connect(playerNode, to: engine.mainMixerNode, format: format)
        do {
            engine.prepare()
            try engine.start()
        } catch {
            // Report the dropped audio as heard so the utterance still ends.
            print("🔊 Streaming TTS could not restart after an output change: \(error.localizedDescription)")
            let dropped = pending
            pending.removeAll()
            dropped.forEach { $0.onPlayed() }
            return
        }
        playerNode.play()
        // A buffer cut off mid-way starts again from its beginning; at 50ms per
        // buffer that repeats at most a syllable.
        for entry in pending { scheduleOnNode(entry.buffer, id: entry.id) }
    }

    private static func makeBuffer(_ samples: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let frameCount = samples.count / 2
        guard frameCount > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount)),
              let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(frameCount)
        samples.withUnsafeBytes { raw in
            for index in 0..<frameCount {
                let sample = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))
                channel[index] = Float(sample) / 32_768
            }
        }
        return buffer
    }
}

nonisolated enum PickyPCMStreamPlayerError: LocalizedError {
    case unsupportedFormat

    var errorDescription: String? {
        "Unsupported PCM stream format."
    }
}
