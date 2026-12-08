//
//  PickyConversationAudio.swift
//  Picky
//
//  The main-actor side of a virtual meeting's audio: the recording (tracks, pause, stop and archive), the output the
//  persona's voice plays through, and the microphone the listener reads. The engine work itself is in
//  `PickyConversationAudioEngine`.
//

import AVFoundation
import Foundation

/// The recording part of the engine, as the conversation drives it.
@MainActor
protocol PickyConversationRecording: AnyObject {
    /// The audio stopped and could not start again.
    var onUnexpectedStop: ((String) -> Void)? { get set }
    /// Milliseconds recorded so far, paused time not counted, a continued meeting's earlier part included.
    var positionMs: Int { get }
    func start(folder: URL, offsetMs: Int) async throws
    func pause() async
    func resume() async throws
    func stop() async throws -> PickyMeetingCaptureResult
}

/// Where the microphone goes. Set by the listener; called on the audio queue.
nonisolated final class PickyConversationMicSink: @unchecked Sendable {
    private let lock = NSLock()
    private var samplesHandler: (@Sendable (Int, [Float]) -> Void)?
    private var bufferHandler: (@Sendable (AVAudioPCMBuffer) -> Void)?

    func setSamplesHandler(_ handler: (@Sendable (Int, [Float]) -> Void)?) {
        lock.withLock { samplesHandler = handler }
    }

    func setBufferHandler(_ handler: (@Sendable (AVAudioPCMBuffer) -> Void)?) {
        lock.withLock { bufferHandler = handler }
    }

    func samples(start: Int, _ samples: [Float]) {
        lock.withLock { samplesHandler }?(start, samples)
    }

    func buffer(_ buffer: AVAudioPCMBuffer) {
        lock.withLock { bufferHandler }?(buffer)
    }
}

/// What the persona's voices play through. Every buffer goes to the meeting's engine, so voice processing removes it from
/// the microphone and the system track records it.
@MainActor
final class PickyConversationOutput {
    /// Where the buffers go: the meeting's engine while it runs.
    struct Sink {
        /// Queues a buffer; the callback runs (on any thread) once it was heard, never for a dropped one.
        var schedule: (AVAudioPCMBuffer, @escaping @Sendable () -> Void) -> Void
        /// Drops everything queued or playing.
        var interrupt: () -> Void
    }

    /// Runs each time audio is handed to the engine; the voice uses it to learn when a sentence's sound starts.
    var onAudio: (() -> Void)?
    /// Runs when the engine dropped what it had queued by itself (the output device changed and it restarted); those buffers'
    /// `onPlayed` never runs.
    var onDropped: (() -> Void)?
    var sink: Sink?

    /// `onPlayed` runs on the main actor once the buffer was heard; never for a buffer dropped by `interrupt()` or by the engine.
    func schedule(_ buffer: AVAudioPCMBuffer, onPlayed: @escaping @MainActor () -> Void) {
        guard let sink else {
            onPlayed()
            return
        }
        onAudio?()
        sink.schedule(buffer) {
            Task { @MainActor in onPlayed() }
        }
    }

    func interrupt() {
        sink?.interrupt()
    }

    /// The engine dropped its queue.
    func playbackDropped() {
        onDropped?()
    }
}

@MainActor
final class PickyConversationAudio: PickyConversationRecording {
    var onUnexpectedStop: ((String) -> Void)?
    let output = PickyConversationOutput()
    let mic = PickyConversationMicSink()

    private let handsFree: Bool
    private var engine: PickyConversationAudioEngine?
    private var layout: PickyMeetingFolderLayout?
    private var offsetMs = 0

    init(mode: PickyConversationMode) {
        handsFree = mode == .handsFree
    }

    var positionMs: Int { engine?.positionMs ?? offsetMs }

    func start(folder: URL, offsetMs: Int) async throws {
        try await Self.requireMicrophone()
        let layout = PickyMeetingFolderLayout(folder: folder)
        let opened = try await PickyConversationTracks.open(layout, offset: Double(offsetMs) / 1_000)
        // Longer than the Host's length when an unfinished recording had to be archived first.
        let offsetMs = Int((opened.offset * 1_000).rounded())
        let engine = PickyConversationAudioEngine(layout: layout, handsFree: handsFree, offsetMs: offsetMs)
        let mic = mic
        let hooks = PickyConversationAudioEngine.Hooks(
            micSamples: { start, samples in mic.samples(start: start, samples) },
            micBuffer: { buffer in mic.buffer(buffer) },
            stopped: { [weak self] message in
                Task { @MainActor [weak self] in self?.onUnexpectedStop?(message) }
            },
            playbackDropped: { [weak self] in
                Task { @MainActor [weak self] in self?.output.playbackDropped() }
            }
        )
        do {
            try await engine.start(hooks: hooks, writers: opened.writers)
        } catch {
            _ = await engine.stop()
            for role in PickyMeetingFolderLayout.capturedRoles { try? FileManager.default.removeItem(at: layout.adts(role)) }
            try? FileManager.default.removeItem(at: layout.recording)
            throw error
        }
        self.layout = layout
        self.offsetMs = offsetMs
        self.engine = engine
        output.sink = PickyConversationOutput.Sink(
            schedule: { buffer, played in engine.schedule(buffer, onPlayed: played) },
            interrupt: { engine.interrupt() }
        )
    }

    func pause() async {
        await engine?.pause()
    }

    func resume() async throws {
        guard let engine else { throw PickyMeetingCaptureError.notRecording }
        try await engine.resume()
    }

    func stop() async throws -> PickyMeetingCaptureResult {
        guard let engine, let layout else { throw PickyMeetingCaptureError.notRecording }
        output.sink = nil
        self.engine = nil
        self.layout = nil
        let stopped = await engine.stop()
        // A failed archive leaves the ADTS tracks in `recording/`, where recovery picks them up.
        let files = try await PickyMeetingCaptureArchive.archiveRecording(layout)
        guard !files.isEmpty else { throw PickyMeetingCaptureError.archiveFailed("no audio was captured") }
        return PickyMeetingCaptureResult(
            files: files,
            startedAt: stopped.startedAt,
            endedAt: stopped.endedAt,
            durationMs: stopped.durationMs,
            interrupted: false
        )
    }

    /// Push-to-talk: the microphone is open only while the key is down.
    func openMic() async throws {
        try await engine?.openMic()
    }

    func closeMic() async {
        await engine?.closeMic()
    }

    private static func requireMicrophone() async throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return
        case .notDetermined:
            // Privacy prompts go through the gateway, which refuses to show one in unit tests.
            if (try? await PickySystemPermissionGateway.shared.requestMicrophoneAccess()) == true { return }
            throw PickyMeetingCaptureError.microphoneDenied
        default:
            throw PickyMeetingCaptureError.microphoneDenied
        }
    }
}
