//
//  PickyMeetingCaptureEngine.swift
//  Picky
//
//  ScreenCaptureKit two-track capture (plan 3.1): the other side's audio as the system track and the user's voice
//  as the microphone track, each written to ADTS while recording. macOS 15 and later take the microphone from the
//  same stream (`captureMicrophone`); macOS 14 takes it from AVAudioEngine. All audio work runs on one serial
//  queue; the main-actor `PickyMeetingCapture` owns the engine and talks to it through these methods.
//

import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

nonisolated final class PickyMeetingCaptureEngine: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    struct Callbacks: Sendable {
        /// Mixed 16 kHz mono samples for the live view, with the sample position of the first one.
        var liveSamples: @Sendable (_ start: Int, _ samples: [Float]) -> Void
        /// The louder level (dBFS) each track reached since the last call, about four times a second.
        var levels: @Sendable (_ system: Float, _ mic: Float) -> Void
        /// The stream ended without being asked to, or a track could not be written.
        var stopped: @Sendable (PickyMeetingCaptureError) -> Void
    }

    struct Stopped: Sendable {
        var startedAt: Date
        var endedAt: Date
        var durationMs: Int
    }

    static let levelInterval: TimeInterval = 0.25

    private let queue = DispatchQueue(label: "com.jonghakseo.picky.meeting.capture", qos: .userInitiated)
    private let layout: PickyMeetingFolderLayout
    private let callbacks: Callbacks
    private let feedsLiveView: Bool

    // Everything below is touched on `queue` only, apart from `stream`, `micEngine`, and `startedAt` (the owner's calls).
    private var timeline = PickyMeetingCaptureTimeline(origin: PickyMeetingCaptureEngine.hostSeconds()) {
        didSet { publishDuration() }
    }
    private var writers: [PickyMeetingTrackRole: PickyMeetingTrackWriter] = [:]
    private var envelopes: [PickyMeetingTrackRole: PickyMeetingLevelEnvelope] = [:]
    private var mixer = PickyMeetingTrackMixer()
    private var peaks: [PickyMeetingTrackRole: Float] = [.system: PickyMeetingAudio.floorDB, .mic: PickyMeetingAudio.floorDB]
    private var lastLevelFlush: TimeInterval = 0
    private var failed = false
    private var endedAtHost: TimeInterval? {
        didSet { publishDuration() }
    }
    /// What `recordedDuration` reads from any thread: a copy of the timeline that `queue` keeps current, so the main
    /// actor never waits behind the AAC encoding and disk writes on `queue`.
    private let durationLock = NSLock()
    private var durationSnapshot = (timeline: PickyMeetingCaptureTimeline(origin: PickyMeetingCaptureEngine.hostSeconds()), endedAtHost: TimeInterval?.none)
    private var stream: SCStream?
    private var micEngine: AVAudioEngine?
    private var startedAt = Date()

    init(layout: PickyMeetingFolderLayout, feedsLiveView: Bool, callbacks: Callbacks) {
        self.layout = layout
        self.feedsLiveView = feedsLiveView
        self.callbacks = callbacks
        super.init()
    }

    static func hostSeconds() -> TimeInterval {
        CMClockGetTime(CMClockGetHostTimeClock()).seconds
    }

    // MARK: Lifecycle

    func start() async throws {
        let fileManager = FileManager.default
        if PickyMeetingFolderLayout.capturedRoles.contains(where: { fileManager.fileExists(atPath: layout.adts($0).path) }) {
            throw PickyMeetingCaptureError.folderUnavailable("an earlier recording was not finished; recover it first")
        }
        try await Self.requireMicrophone()

        let display = try await Self.firstDisplay()
        do {
            try fileManager.createDirectory(at: layout.recording, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: layout.audio, withIntermediateDirectories: true)
            var created: [PickyMeetingTrackRole: PickyMeetingTrackWriter] = [:]
            for role in PickyMeetingFolderLayout.capturedRoles { created[role] = try PickyMeetingTrackWriter(url: layout.adts(role)) }
            queue.sync {
                writers = created
                envelopes = [.system: PickyMeetingLevelEnvelope(), .mic: PickyMeetingLevelEnvelope()]
                mixer = PickyMeetingTrackMixer()
                timeline = PickyMeetingCaptureTimeline(origin: Self.hostSeconds())
            }
        } catch {
            throw PickyMeetingCaptureError.folderUnavailable(error.localizedDescription)
        }

        let configuration = SCStreamConfiguration()
        // The filter needs a display; the picture is never used, so it stays tiny and slow.
        configuration.width = 2
        configuration.height = 2
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        configuration.showsCursor = false
        configuration.capturesAudio = true
        configuration.sampleRate = 48_000
        configuration.channelCount = 2
        configuration.excludesCurrentProcessAudio = true
        var microphoneFromStream = false
        if #available(macOS 15.0, *) {
            configuration.captureMicrophone = true
            microphoneFromStream = true
        }

        let stream = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration, delegate: self)
        do {
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
            if #available(macOS 15.0, *) {
                try stream.addStreamOutput(self, type: .microphone, sampleHandlerQueue: queue)
            }
            if !microphoneFromStream { try startMicrophoneEngine() }
            queue.sync { timeline = PickyMeetingCaptureTimeline(origin: Self.hostSeconds()) }
            try await stream.startCapture()
        } catch {
            stopMicrophoneEngine()
            discardTracks()
            throw Self.map(error)
        }
        self.stream = stream
        startedAt = Date()
    }

    func pause() {
        let now = Self.hostSeconds()
        queue.sync { timeline.pause(at: now) }
    }

    func resume() {
        let now = Self.hostSeconds()
        queue.sync { timeline.resume(at: now) }
    }

    /// Recorded seconds so far, paused time not counted. Safe to call from any thread without waiting for `queue`.
    var recordedDuration: TimeInterval {
        let now = Self.hostSeconds()
        let snapshot = durationLock.withLock { durationSnapshot }
        return snapshot.timeline.recordedDuration(at: snapshot.endedAtHost ?? now)
    }

    private func publishDuration() {
        durationLock.withLock { durationSnapshot = (timeline, endedAtHost) }
    }

    /// Loudness of each track between two recording positions (seconds), for naming the speaker of a live line.
    func levels(from start: TimeInterval, to end: TimeInterval) -> (system: Float?, mic: Float?) {
        queue.sync { (envelopes[.system]?.rmsDB(from: start, to: end), envelopes[.mic]?.rmsDB(from: start, to: end)) }
    }

    /// Ends the stream, pads the tracks to one length, and closes the ADTS files (they stay in `recording/`).
    func stop() async -> Stopped {
        let activeStream = stream
        stream = nil
        if let activeStream { try? await activeStream.stopCapture() } // already stopped when the stream failed
        stopMicrophoneEngine()
        let now = Self.hostSeconds()
        let wallEnd = Date()
        let startedAt = self.startedAt
        return queue.sync {
            let end = endedAtHost ?? now
            let total = timeline.recordedDuration(at: end)
            for role in PickyMeetingFolderLayout.capturedRoles {
                guard let writer = writers[role] else { continue }
                if writer.capturedSamples > 0, !failed, let padding = try? writer.pad(toSeconds: total) { place(role, padding) }
                writer.close()
                if writer.capturedSamples == 0 { try? FileManager.default.removeItem(at: writer.url) }
            }
            if feedsLiveView {
                let rest = mixer.drain(flush: true)
                if !rest.isEmpty { callbacks.liveSamples(mixer.emitted - rest.count, rest) }
            }
            writers = [:]
            let seconds = max(0, total)
            return Stopped(startedAt: startedAt, endedAt: max(wallEnd, startedAt), durationMs: Int((seconds * 1_000).rounded()))
        }
    }

    // MARK: SCStreamOutput

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        let role: PickyMeetingTrackRole
        switch type {
        case .audio:
            role = .system
        default:
            if #available(macOS 15.0, *), type == .microphone {
                role = .mic
            } else {
                return
            }
        }
        guard sampleBuffer.isValid, sampleBuffer.numSamples > 0, let description = sampleBuffer.formatDescription else { return }
        let pts = sampleBuffer.presentationTimeStamp.seconds
        do {
            try sampleBuffer.withAudioBufferList { list, _ in
                let format = AVAudioFormat(cmAudioFormatDescription: description)
                guard let buffer = AVAudioPCMBuffer(pcmFormat: format, bufferListNoCopy: list.unsafePointer) else { return }
                process(role, buffer, at: pts)
            }
        } catch {
            fail(.captureFailed(error.localizedDescription))
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async { [self] in
            if endedAtHost == nil { endedAtHost = Self.hostSeconds() }
            fail(Self.map(error))
        }
    }

    // MARK: Audio (queue only)

    private func process(_ role: PickyMeetingTrackRole, _ buffer: AVAudioPCMBuffer, at pts: TimeInterval) {
        guard !failed, let writer = writers[role], let position = timeline.position(at: pts), position > -0.05 else { return }
        do {
            place(role, try writer.append(buffer, position: max(0, position)))
        } catch let error as PickyMeetingCaptureError {
            fail(error)
        } catch {
            fail(.captureFailed(error.localizedDescription))
        }
    }

    private func place(_ role: PickyMeetingTrackRole, _ placed: (start: Int, samples: [Float])) {
        envelopes[role]?.append(placed.samples)
        peaks[role] = max(peaks[role] ?? PickyMeetingAudio.floorDB, PickyMeetingAudio.rmsDB(placed.samples))
        if feedsLiveView {
            mixer.append(role, start: placed.start, samples: placed.samples)
            let start = mixer.emitted
            let mixed = mixer.drain()
            if !mixed.isEmpty { callbacks.liveSamples(start, mixed) }
        }
        let now = Self.hostSeconds()
        if now - lastLevelFlush >= Self.levelInterval {
            lastLevelFlush = now
            callbacks.levels(peaks[.system] ?? PickyMeetingAudio.floorDB, peaks[.mic] ?? PickyMeetingAudio.floorDB)
            peaks = [.system: PickyMeetingAudio.floorDB, .mic: PickyMeetingAudio.floorDB]
        }
    }

    private func fail(_ error: PickyMeetingCaptureError) {
        guard !failed else { return }
        failed = true
        callbacks.stopped(error)
    }

    // MARK: Microphone before macOS 15

    private func startMicrophoneEngine() throws {
        let engine = AVAudioEngine()
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else { throw PickyMeetingCaptureError.captureFailed("no microphone input") }
        engine.inputNode.installTap(onBus: 0, bufferSize: 4_096, format: format) { [weak self] buffer, time in
            guard let self else { return }
            let pts = time.isHostTimeValid ? AVAudioTime.seconds(forHostTime: time.hostTime) : Self.hostSeconds()
            // The tap's buffer is only valid inside this block, so it is processed before returning.
            queue.sync { self.process(.mic, buffer, at: pts) }
        }
        do {
            try engine.start()
        } catch {
            engine.inputNode.removeTap(onBus: 0)
            throw PickyMeetingCaptureError.captureFailed(error.localizedDescription)
        }
        micEngine = engine
    }

    private func stopMicrophoneEngine() {
        guard let engine = micEngine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        micEngine = nil
    }

    /// A start that failed leaves no ADTS behind, or the next start would refuse the folder.
    private func discardTracks() {
        queue.sync {
            for writer in writers.values {
                writer.close()
                try? FileManager.default.removeItem(at: writer.url)
            }
            writers = [:]
        }
        let leftovers = (try? FileManager.default.contentsOfDirectory(atPath: layout.recording.path)) ?? []
        if leftovers.isEmpty { try? FileManager.default.removeItem(at: layout.recording) }
    }

    // MARK: Permissions and errors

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

    private static func firstDisplay() async throws -> SCDisplay {
        let content: SCShareableContent
        do {
            content = try await PickySystemPermissionGateway.shared.screenShareableContent()
        } catch {
            throw map(error)
        }
        // Some macOS versions report a missing grant as an empty display list.
        guard let display = content.displays.first else {
            throw await WindowPositionManager.hasScreenRecordingPermission() ? PickyMeetingCaptureError.noDisplay : .screenRecordingDenied
        }
        return display
    }

    static func map(_ error: Error) -> PickyMeetingCaptureError {
        if let known = error as? PickyMeetingCaptureError { return known }
        let nsError = error as NSError
        if nsError.domain == SCStreamErrorDomain, nsError.code == SCStreamError.Code.userDeclined.rawValue {
            return .screenRecordingDenied
        }
        return .captureFailed(nsError.localizedDescription)
    }
}
