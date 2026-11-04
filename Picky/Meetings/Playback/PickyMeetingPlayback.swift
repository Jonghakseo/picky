//
//  PickyMeetingPlayback.swift
//  Picky
//
//  Plays a meeting's saved audio for the Hub's transcript tab (docs/meeting-mode-plan.md 4.5: a playback bar, and a tap on a
//  line's time seeks). A recorded meeting has two tracks (the other side's sound and the user's microphone), which play together;
//  an imported one has its one original file. Each file is an `AVAudioPlayer`, started on one shared device time so the tracks
//  stay together, and a seek moves them all.
//

import AVFoundation
import Combine
import Foundation

@MainActor
final class PickyMeetingPlayback: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    /// The audio opened: there is something to play.
    @Published private(set) var isReady = false
    @Published private(set) var isPlaying = false
    @Published private(set) var positionMs = 0
    /// The longest file's length.
    @Published private(set) var durationMs = 0

    private var players: [AVAudioPlayer] = []
    private var loadedPaths: [String] = []
    private var ticker: Timer?
    private var startedAt = Date.distantPast

    /// Opens the files, once: asking again for the same files keeps the position. A file that cannot be opened (deleted, damaged)
    /// is left out; when none opens the player stays unready and the page hides it.
    func load(paths: [String]) {
        guard paths != loadedPaths else { return }
        stop()
        loadedPaths = paths
        players = paths.compactMap { path in
            guard FileManager.default.fileExists(atPath: path), let player = try? AVAudioPlayer(contentsOf: URL(fileURLWithPath: path)) else { return nil }
            player.prepareToPlay()
            return player
        }
        durationMs = Int((players.map(\.duration).max() ?? 0) * 1_000)
        positionMs = 0
        isReady = !players.isEmpty && durationMs > 0
    }

    func togglePlay() {
        isPlaying ? pause() : play()
    }

    func play() {
        guard isReady, !isPlaying else { return }
        // Playing from the end starts over.
        if positionMs >= durationMs - 50 { setPosition(0) }
        startTogether()
        isPlaying = true
        startTicker()
    }

    func pause() {
        guard isPlaying else { return }
        players.forEach { $0.pause() }
        syncPosition()
        isPlaying = false
        stopTicker()
    }

    /// Moves every track to `milliseconds` (clamped to the recording). Playing goes on from there.
    func seek(toMs milliseconds: Int) {
        guard isReady else { return }
        let wasPlaying = isPlaying
        if wasPlaying { players.forEach { $0.pause() } }
        setPosition(milliseconds)
        if wasPlaying { startTogether() }
    }

    /// Seeks to a fraction of the recording, for the scrubber.
    func seek(toFraction fraction: Double) {
        seek(toMs: Int(Double(durationMs) * min(1, max(0, fraction))))
    }

    /// Stops, keeping the files open.
    func stop() {
        players.forEach { $0.stop() }
        isPlaying = false
        stopTicker()
    }

    // MARK: - Private

    private func setPosition(_ milliseconds: Int) {
        let clamped = min(max(0, milliseconds), durationMs)
        for player in players { player.currentTime = min(Double(clamped) / 1_000, player.duration) }
        positionMs = clamped
    }

    /// Starts every track on the same device time a moment ahead, so a track that was prepared later does not trail.
    private func startTogether() {
        guard let first = players.first else { return }
        let start = first.deviceCurrentTime + 0.05
        for player in players { player.play(atTime: start) }
        startedAt = Date()
    }

    private func syncPosition() {
        guard let leader = players.max(by: { $0.duration < $1.duration }) else { return }
        positionMs = min(durationMs, Int(leader.currentTime * 1_000))
    }

    private func startTicker() {
        stopTicker()
        ticker = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
    }

    private func stopTicker() {
        ticker?.invalidate()
        ticker = nil
    }

    private func tick() {
        syncPosition()
        // A player reports not playing until its start time passes, so only a settled one can mean the end.
        guard Date().timeIntervalSince(startedAt) > 0.3 else { return }
        if players.allSatisfy({ !$0.isPlaying }) {
            isPlaying = false
            stopTicker()
            if positionMs >= durationMs - 300 { positionMs = durationMs }
        }
    }
}
