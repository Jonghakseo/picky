//
//  PickyMeetingCapture.swift
//  Picky
//
//  The main-actor recorder the app's meeting coordinator drives: one capture at a time, ADTS tracks while
//  recording, m4a files when it stops, and a live transcript for the HUD. Audio work stays in
//  `PickyMeetingCaptureEngine`; this class owns the lifecycle, the elapsed clock, and the live recognizer.
//

import Foundation

@MainActor
final class PickyMeetingCapture: PickyMeetingCapturing {
    let live = PickyMeetingLiveTranscript()
    var onUnexpectedStop: ((PickyMeetingCaptureError) -> Void)?
    private(set) var activeMeetingID: String?

    private let locale: () -> Locale
    private var engine: PickyMeetingCaptureEngine?
    private var layout: PickyMeetingFolderLayout?
    private var feed: PickyMeetingLiveFeed?
    private var liveSpeech: Any?
    private var clock: Task<Void, Never>?
    private var isPaused = false
    private var startedAtUptime: TimeInterval = 0

    /// `locale` is read when a recording starts: the live recognizer follows the app's language.
    init(locale: @escaping () -> Locale = { PickyMeetingLanguage.speechLocale() }) {
        self.locale = locale
    }

    private static var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }

    func start(meetingID: String, folder: URL) async throws {
        if let active = activeMeetingID { throw PickyMeetingCaptureError.alreadyRecording(meetingID: active) }
        activeMeetingID = meetingID
        isPaused = false
        let layout = PickyMeetingFolderLayout(folder: folder)
        self.layout = layout

        var unavailable: PickyMeetingLiveUnavailableReason?
        if #unavailable(macOS 26.0) { unavailable = .needsNewerMacOS }
        startedAtUptime = Self.uptime
        live.reset(now: startedAtUptime, unavailable: unavailable)

        let feed = PickyMeetingLiveFeed()
        self.feed = feed
        let live = self.live
        let engine = PickyMeetingCaptureEngine(
            layout: layout,
            feedsLiveView: unavailable == nil,
            callbacks: .init(
                liveSamples: { start, samples in feed.feed(start: start, samples: samples) },
                levels: { system, mic in
                    let now = ProcessInfo.processInfo.systemUptime
                    Task { @MainActor in live.observeLevel(max(system, mic), at: now) }
                },
                stopped: { [weak self] error in
                    Task { @MainActor [weak self] in self?.engineStopped(error) }
                }
            )
        )
        self.engine = engine
        do {
            try await engine.start()
        } catch {
            reset()
            throw error
        }
        startedAtUptime = Self.uptime
        live.reset(now: startedAtUptime, unavailable: unavailable)
        startClock()
        if unavailable == nil { startLiveSpeech(feed: feed, engine: engine) }
    }

    func pause() async throws {
        guard let engine else { throw PickyMeetingCaptureError.notRecording }
        guard !isPaused else { throw PickyMeetingCaptureError.alreadyPaused }
        engine.pause()
        isPaused = true
    }

    func resume() async throws {
        guard let engine else { throw PickyMeetingCaptureError.notRecording }
        guard isPaused else { throw PickyMeetingCaptureError.notPaused }
        engine.resume()
        isPaused = false
        live.resumed(now: Self.uptime)
    }

    func stop() async throws -> PickyMeetingCaptureResult {
        guard let engine, let layout else { throw PickyMeetingCaptureError.notRecording }
        clock?.cancel()
        clock = nil
        let stopped = await engine.stop()
        feed?.close()
        await finishLiveSpeech()
        live.updateElapsed(Double(stopped.durationMs) / 1_000, now: Self.uptime)
        reset()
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

    // MARK: Private

    private func reset() {
        activeMeetingID = nil
        engine = nil
        layout = nil
        feed = nil
        isPaused = false
    }

    private func engineStopped(_ error: PickyMeetingCaptureError) {
        guard activeMeetingID != nil else { return }
        clock?.cancel()
        clock = nil
        onUnexpectedStop?(error)
    }

    private func startClock() {
        clock?.cancel()
        clock = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self else { return }
                guard !Task.isCancelled, let engine = self.engine, !self.isPaused else { continue }
                self.live.updateElapsed(engine.recordedDuration, now: Self.uptime)
            }
        }
    }

    private func startLiveSpeech(feed: PickyMeetingLiveFeed, engine: PickyMeetingCaptureEngine) {
        guard #available(macOS 26.0, *) else { return }
        let locale = locale()
        Task { @MainActor [weak self] in
            do {
                let speech = try await PickyMeetingLiveSpeech.start(
                    locale: locale,
                    onResult: { result in
                        // The recognizer's clock starts at the first sample fed to it; `origin` maps it to the recording.
                        let origin = feed.originSeconds
                        let speaker = result.start.flatMap { start in
                            let levels = engine.levels(from: origin + start, to: origin + (result.end ?? start))
                            return PickyMeetingSpeakerAttribution.speaker(systemDB: levels.system, micDB: levels.mic)
                        }
                        let now = ProcessInfo.processInfo.systemUptime
                        Task { @MainActor in
                            self?.live.apply(text: result.text, isFinal: result.isFinal, speaker: speaker, now: now)
                        }
                    },
                    onFailure: { error in
                        Task { @MainActor in self?.live.markUnavailable(.failed(error.localizedDescription)) }
                    }
                )
                guard let self, self.feed === feed, feed.install({ speech.feed($0) }) else {
                    await speech.cancel()
                    return
                }
                self.liveSpeech = speech
            } catch PickyMeetingLiveSpeech.Failure.languageUnsupported {
                self?.live.markUnavailable(.languageUnsupported)
            } catch {
                self?.live.markUnavailable(.failed(error.localizedDescription))
            }
        }
    }

    private func finishLiveSpeech() async {
        guard #available(macOS 26.0, *), let speech = liveSpeech as? PickyMeetingLiveSpeech else { return }
        liveSpeech = nil
        await speech.finish()
    }
}
