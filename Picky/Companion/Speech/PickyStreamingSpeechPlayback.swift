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

    init(
        request: URLRequest,
        urlSession: URLSession,
        httpError: @escaping (_ statusCode: Int, _ body: String) -> Error
    ) {
        self.httpError = httpError
        // Read off the main actor; only whole chunks hop back to it.
        task = Task.detached(priority: .userInitiated) { [weak self] in
            do {
                let (bytes, response) = try await urlSession.bytes(for: request)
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
        onChunk = nil
        onComplete = nil
        callback?(error)
    }
}

/// Sentence playback shared by the streaming providers: one active utterance,
/// a small cache of prefetched downloads, and the finish rules below.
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
    /// One player is reused for every sentence; `stop` resets it between them.
    private lazy var player: any PickyPCMStreamPlaying = makePlayer()

    private var active: ActiveUtterance?
    private var prefetched: [String: PickyStreamingAudioDownload] = [:]
    private var prefetchOrder: [String] = []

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
        maxPrefetchEntries: Int = 3
    ) {
        self.providerLabel = providerLabel
        self.sampleRate = sampleRate
        self.urlSession = urlSession
        self.makePlayer = makePlayer ?? { PickyAVAudioEnginePCMStreamPlayer() }
        self.httpError = httpError
        self.maxPrefetchEntries = maxPrefetchEntries
    }

    var isSpeaking: Bool { active != nil }

    /// Starts `key`'s audio, reusing its prefetched download when there is one.
    /// Replaces the current utterance without calling its `onFinish`. Other
    /// prefetched sentences stay warm.
    func speak(key: String, request: () throws -> URLRequest, onFinish: @escaping (Bool) -> Void) -> Bool {
        let reused = takePrefetched(key)
        cancelActive()

        let download: PickyStreamingAudioDownload
        if let reused {
            download = reused
        } else {
            do {
                download = PickyStreamingAudioDownload(request: try request(), urlSession: urlSession, httpError: httpError)
            } catch {
                print("🔊 \(providerLabel) TTS request build failed: \(error.localizedDescription)")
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
        return true
    }

    func prefetch(key: String, request: () throws -> URLRequest) {
        guard prefetched[key] == nil, let built = try? request() else { return }
        while prefetchOrder.count >= maxPrefetchEntries, let stale = prefetchOrder.first {
            prefetchOrder.removeFirst()
            prefetched.removeValue(forKey: stale)?.cancel()
        }
        prefetched[key] = PickyStreamingAudioDownload(request: built, urlSession: urlSession, httpError: httpError)
        prefetchOrder.append(key)
    }

    /// Stops playback and drops every prefetched download, without callbacks.
    func stop() {
        cancelActive()
        for download in prefetched.values { download.cancel() }
        prefetched.removeAll()
        prefetchOrder.removeAll()
    }

    private func takePrefetched(_ key: String) -> PickyStreamingAudioDownload? {
        guard let download = prefetched.removeValue(forKey: key) else { return nil }
        prefetchOrder.removeAll { $0 == key }
        return download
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
        utterance.queuedBytes += evenCount
        utterance.player.enqueue(Data(bytes.prefix(evenCount)))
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
