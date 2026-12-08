//
//  PickyConversationAudioEngine.swift
//  Picky
//
//  The one AVAudioEngine of a virtual meeting (docs/virtual-meeting-plan.md 3.8, 7.1): it plays the persona's voice, writes
//  what it played to the system track, and takes the user's microphone to the mic track and to the recognizer.
//
//  Hands-free turns on voice processing so the persona's voice is removed from the microphone (7.1, 7.2). With it on, the
//  three things the spike found hold here: the mixer reaches the output through a mono connection, the sample rate is read
//  from the microphone side, and only channel 0 of the microphone is used. Push-to-talk does not turn it on and opens the
//  microphone only while the key is down, in an engine of its own (the persona stops speaking when the key goes down).
//
//  Every engine call and every write runs on one serial queue; the main-actor owner talks to it through async methods, so
//  the main actor never waits behind `AVAudioPlayerNode.stop()` (up to 460 ms) or the AAC encoder.
//
//  This file is not covered by unit tests (it needs a microphone and an output device); its rules that can be, are in
//  `PickyConversationRecordingClock` and `PickyConversationTracks`.
//

import AVFoundation
import CoreMedia
import Foundation

nonisolated final class PickyConversationAudioEngine: @unchecked Sendable {
    struct Hooks: Sendable {
        /// The microphone as 16 kHz mono, with the sample index of the first sample in the recording (a continued meeting's
        /// earlier part counted). Called on the engine's queue, in order.
        var micSamples: @Sendable (_ start: Int, _ samples: [Float]) -> Void = { _, _ in }
        /// The microphone as the device gives it (channel 0 only), for a dictation provider. Called on the engine's queue.
        var micBuffer: @Sendable (AVAudioPCMBuffer) -> Void = { _ in }
        /// The audio stopped and could not start again.
        var stopped: @Sendable (String) -> Void = { _ in }
        /// Buffers that were queued for the player were dropped by the engine itself (it restarted after a device change);
        /// their `onPlayed` never runs. Called on the engine's queue.
        var playbackDropped: @Sendable () -> Void = {}
    }

    struct Stopped: Sendable {
        var startedAt: Date
        var endedAt: Date
        var durationMs: Int
    }

    private let queue = DispatchQueue(label: "com.jonghakseo.picky.meeting.conversation", qos: .userInitiated)
    private let layout: PickyMeetingFolderLayout
    private let handsFree: Bool
    private let offsetMs: Int

    // Everything below is touched on `queue` only, apart from `snapshot` (behind `snapshotLock`).
    private var hooks = Hooks()
    private var engine: AVAudioEngine?
    private let player = AVAudioPlayerNode()
    private var playerFormat: AVAudioFormat?
    private var micEngine: AVAudioEngine?
    private var clock: PickyConversationRecordingClock
    private var writers: [PickyMeetingTrackRole: PickyMeetingTrackWriter] = [:]
    /// One converter per source format, kept across buffers so a sentence's pieces join without a click; reset only when the
    /// sound is cut or the engine restarts.
    private var converters: [AVAudioFormat: AVAudioConverter] = [:]
    private var scheduleEpoch = 0
    /// Buffers of the current epoch not heard yet.
    private var unplayed = 0
    private var paused = false
    /// The devices changed while paused: the engine is rebuilt for them before it starts again.
    private var configurationChangedWhilePaused = false
    private var failed = false
    private var startedAt = Date()
    private var configurationObserver: NSObjectProtocol?

    private let snapshotLock = NSLock()
    private var snapshot: PickyConversationRecordingClock

    init(layout: PickyMeetingFolderLayout, handsFree: Bool, offsetMs: Int) {
        self.layout = layout
        self.handsFree = handsFree
        self.offsetMs = offsetMs
        clock = PickyConversationRecordingClock(origin: Self.hostSeconds(), offsetMs: offsetMs)
        snapshot = clock
    }

    deinit {
        if let configurationObserver { NotificationCenter.default.removeObserver(configurationObserver) }
    }

    static func hostSeconds() -> TimeInterval {
        CMClockGetTime(CMClockGetHostTimeClock()).seconds
    }

    /// Recorded milliseconds now, the earlier part of a continued meeting included. Safe from any thread.
    var positionMs: Int {
        let now = Self.hostSeconds()
        return snapshotLock.withLock { snapshot }.milliseconds(at: now)
    }

    // MARK: Lifecycle (called from the owner; each runs on the queue)

    func start(hooks: Hooks, writers: [PickyMeetingTrackRole: PickyMeetingTrackWriter]) async throws {
        try await onQueue { [self] in
            self.hooks = hooks
            self.writers = writers
            // Position zero is set before the first tap can fire.
            clock = PickyConversationRecordingClock(origin: Self.hostSeconds(), offsetMs: offsetMs)
            startedAt = Date()
            publish()
            do {
                try buildAndStartEngine()
            } catch {
                tearDownEngines()
                throw PickyMeetingCaptureError.captureFailed(error.localizedDescription)
            }
        }
    }

    func pause() async {
        try? await onQueue { [self] in
            guard !paused else { return }
            paused = true
            clock.pause(at: Self.hostSeconds())
            publish()
            closeMicOnQueue()
            // Stopping releases the microphone while paused; push-to-talk's output engine only has the player.
            engine?.stop()
        }
    }

    func resume() async throws {
        try await onQueue { [self] in
            guard paused else { return }
            guard let engine else { throw PickyMeetingCaptureError.notRecording }
            if configurationChangedWhilePaused {
                configurationChangedWhilePaused = false
                if reconfigure(engine) { hooks.playbackDropped() }
                engine.prepare()
            }
            do {
                try engine.start()
                player.play()
            } catch {
                throw PickyMeetingCaptureError.captureFailed(error.localizedDescription)
            }
            paused = false
            clock.resume(at: Self.hostSeconds())
            publish()
        }
    }

    /// Stops the audio, pads both tracks to one length, and closes them (they stay in `recording/` for the archive).
    func stop() async -> Stopped {
        (try? await onQueue { [self] in
            let now = Self.hostSeconds()
            clock.end(at: now)
            publish()
            tearDownEngines()
            let total = clock.duration(at: now)
            for role in PickyMeetingFolderLayout.capturedRoles {
                guard let writer = writers[role] else { continue }
                if !failed { _ = try? writer.pad(toSeconds: total) }
                writer.close()
                if writer.capturedSamples == 0, writer.writtenSamples == 0 { try? FileManager.default.removeItem(at: layout.adts(role)) }
            }
            writers = [:]
            let wallEnd = Date()
            return Stopped(startedAt: startedAt, endedAt: max(wallEnd, startedAt), durationMs: Int((total * 1_000).rounded()))
        }) ?? Stopped(startedAt: startedAt, endedAt: Date(), durationMs: offsetMs)
    }

    // MARK: Push-to-talk microphone

    func openMic() async throws {
        try await onQueue { [self] in
            guard !handsFree, micEngine == nil, !paused else { return }
            let mic = AVAudioEngine()
            let input = mic.inputNode
            mic.prepare()
            let format = input.inputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                throw PickyMeetingCaptureError.captureFailed("no microphone input")
            }
            installMicTap(on: input)
            do {
                try mic.start()
            } catch {
                input.removeTap(onBus: 0)
                throw PickyMeetingCaptureError.captureFailed(error.localizedDescription)
            }
            micEngine = mic
        }
    }

    func closeMic() async {
        try? await onQueue { [self] in closeMicOnQueue() }
    }

    // MARK: Playback

    /// Plays `buffer` after what is already queued. `onPlayed` runs once it was heard, never for a buffer dropped by
    /// `interrupt()` or by a restart after a device change (that one calls `Hooks.playbackDropped`). Called from any thread.
    func schedule(_ buffer: AVAudioPCMBuffer, onPlayed: @escaping @Sendable () -> Void) {
        // Each buffer is freshly made and never touched again by its producer: ownership moves to `queue`.
        nonisolated(unsafe) let buffer = buffer
        queue.async { [self] in
            guard engine != nil, let converted = convertForPlayer(buffer) else {
                onPlayed()
                return
            }
            let epoch = scheduleEpoch
            unplayed += 1
            // The handler holds the engine until it has run. It always did: the implicit `self` of
            // `unplayed` used to capture the engine strongly here, next to a `[weak self]` that never went nil.
            player.scheduleBuffer(converted, completionCallbackType: .dataPlayedBack) { [self] _ in
                queue.async { [self] in
                    guard epoch == scheduleEpoch else { return }
                    unplayed -= 1
                    onPlayed()
                }
            }
            if !player.isPlaying, !paused { player.play() }
        }
    }

    /// Drops everything queued or playing.
    func interrupt() {
        queue.async { [self] in
            scheduleEpoch += 1
            unplayed = 0
            resetConverters()
            guard engine != nil else { return }
            player.stop()
            if !paused { player.play() }
        }
    }

    // MARK: Queue

    private func onQueue<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                do { continuation.resume(returning: try work()) } catch { continuation.resume(throwing: error) }
            }
        }
    }

    private func publish() {
        let current = clock
        snapshotLock.withLock { snapshot = current }
    }

    private func buildAndStartEngine() throws {
        let engine = AVAudioEngine()
        engine.attach(player)
        let rate: Double
        if handsFree {
            let input = engine.inputNode
            try input.setVoiceProcessingEnabled(true)
            rate = input.outputFormat(forBus: 0).sampleRate
            guard rate > 0 else { throw PickyMeetingCaptureError.captureFailed("no microphone input") }
        } else {
            let outputRate = engine.outputNode.outputFormat(forBus: 0).sampleRate
            rate = outputRate > 0 ? outputRate : 48_000
        }
        guard let mono = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else {
            throw PickyMeetingCaptureError.captureFailed("no audio format at \(rate) Hz")
        }
        playerFormat = mono
        connect(engine, format: mono)
        engine.prepare()
        try engine.start()
        player.play()
        self.engine = engine
        observeConfigurationChanges(of: engine)
    }

    private func connect(_ engine: AVAudioEngine, format: AVAudioFormat) {
        engine.connect(player, to: engine.mainMixerNode, format: format)
        if handsFree {
            // Voice processing does not start on the mixer's default stereo connection (-10875); mono does (plan 7.1).
            engine.connect(engine.mainMixerNode, to: engine.outputNode, format: format)
        }
        player.removeTap(onBus: 0)
        player.installTap(onBus: 0, bufferSize: 4_096, format: format) { [weak self] buffer, when in
            guard let self, let copy = Self.channelZero(of: buffer) else { return }
            let pts = Self.endTime(of: buffer, when: when)
            self.queue.async { self.write(.system, copy, endingAt: pts) }
        }
        if handsFree { installMicTap(on: engine.inputNode) }
    }

    private func installMicTap(on input: AVAudioInputNode) {
        input.removeTap(onBus: 0)
        // `format: nil` takes the bus's own format; a stale cached one can silently reject the tap (BuddyDictationManager).
        input.installTap(onBus: 0, bufferSize: 2_048, format: nil) { [weak self] buffer, when in
            guard let self, let copy = Self.channelZero(of: buffer) else { return }
            let pts = Self.endTime(of: buffer, when: when)
            self.queue.async {
                guard !self.paused else { return }
                self.hooks.micBuffer(copy)
                self.write(.mic, copy, endingAt: pts)
            }
        }
    }

    private func write(_ role: PickyMeetingTrackRole, _ buffer: AVAudioPCMBuffer, endingAt end: TimeInterval) {
        guard !failed, let writer = writers[role] else { return }
        let seconds = Double(buffer.frameLength) / buffer.format.sampleRate
        guard let position = clock.position(at: end - seconds), position > clock.offset - 0.05 else { return }
        do {
            let placed = try writer.append(buffer, position: max(clock.offset, position))
            if role == .mic { hooks.micSamples(placed.start, placed.samples) }
        } catch {
            fail(error.localizedDescription)
        }
    }

    private func convertForPlayer(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let target = playerFormat, buffer.frameLength > 0 else { return nil }
        if buffer.format == target { return buffer }
        let converter: AVAudioConverter
        if let cached = converters[buffer.format] {
            converter = cached
        } else {
            guard let made = AVAudioConverter(from: buffer.format, to: target) else { return nil }
            converters[buffer.format] = made
            converter = made
        }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * target.sampleRate / buffer.format.sampleRate) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        var supplied = false
        var conversionError: NSError?
        // `.noDataNow`, not `.endOfStream`: the converter keeps its state, so the next piece of the sentence continues this one.
        let status = converter.convert(to: output, error: &conversionError) { _, inputStatus in
            if supplied {
                inputStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, output.frameLength > 0 else { return nil }
        return output
    }

    private func resetConverters() {
        for converter in converters.values { converter.reset() }
    }

    private func closeMicOnQueue() {
        guard let mic = micEngine else { return }
        mic.inputNode.removeTap(onBus: 0)
        mic.stop()
        micEngine = nil
    }

    private func tearDownEngines() {
        closeMicOnQueue()
        if let configurationObserver {
            NotificationCenter.default.removeObserver(configurationObserver)
            self.configurationObserver = nil
        }
        guard let engine else { return }
        scheduleEpoch += 1
        unplayed = 0
        player.removeTap(onBus: 0)
        if handsFree { engine.inputNode.removeTap(onBus: 0) }
        player.stop()
        engine.stop()
        if handsFree { try? engine.inputNode.setVoiceProcessingEnabled(false) }
        engine.detach(player)
        self.engine = nil
    }

    private func observeConfigurationChanges(of engine: AVAudioEngine) {
        // Connecting or removing a device (AirPods, a display's speakers) stops the engine.
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: nil
        ) { [weak self] _ in
            guard let self else { return }
            self.queue.async { self.restartAfterConfigurationChange() }
        }
    }

    private func restartAfterConfigurationChange() {
        guard let engine, !failed else { return }
        // A paused engine is stopped on purpose; `resume()` rebuilds it for the devices there are then.
        if paused {
            configurationChangedWhilePaused = true
            return
        }
        guard !engine.isRunning else { return }
        let dropped = reconfigure(engine)
        do {
            engine.prepare()
            try engine.start()
            player.play()
        } catch {
            fail(error.localizedDescription)
        }
        // The sentence those buffers belonged to ends where its sound did; without this it would wait for them forever.
        if dropped { hooks.playbackDropped() }
    }

    /// Fits the stopped engine to the current devices: the queued sound is dropped, the converters start over, and the player is
    /// connected again when the sample rate changed. Returns whether queued sound was dropped.
    private func reconfigure(_ engine: AVAudioEngine) -> Bool {
        let dropped = unplayed > 0
        scheduleEpoch += 1
        unplayed = 0
        resetConverters()
        player.stop()
        let rate = handsFree ? engine.inputNode.outputFormat(forBus: 0).sampleRate : engine.outputNode.outputFormat(forBus: 0).sampleRate
        if rate > 0, let mono = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1), mono != playerFormat {
            playerFormat = mono
            converters = [:]
            engine.disconnectNodeOutput(player)
            if handsFree { engine.disconnectNodeOutput(engine.mainMixerNode) }
            connect(engine, format: mono)
        }
        return dropped
    }

    private func fail(_ message: String) {
        guard !failed else { return }
        failed = true
        hooks.stopped(message)
    }

    // MARK: Buffers

    /// Channel 0 of `buffer` as a mono buffer of its own: voice processing turns a MacBook's microphone into nine channels
    /// with the same content (plan 7.1), and a tap's buffer is only valid inside its block.
    static func channelZero(of buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let frames = buffer.frameLength
        guard frames > 0, let source = buffer.floatChannelData?[0],
              let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: buffer.format.sampleRate, channels: 1, interleaved: false),
              let copy = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: frames) else { return nil }
        copy.frameLength = frames
        copy.floatChannelData![0].update(from: source, count: Int(frames))
        return copy
    }

    /// Host-clock time of the end of a tap's buffer.
    private static func endTime(of buffer: AVAudioPCMBuffer, when: AVAudioTime) -> TimeInterval {
        let seconds = Double(buffer.frameLength) / buffer.format.sampleRate
        if when.isHostTimeValid { return AVAudioTime.seconds(forHostTime: when.hostTime) + seconds }
        return hostSeconds()
    }
}
