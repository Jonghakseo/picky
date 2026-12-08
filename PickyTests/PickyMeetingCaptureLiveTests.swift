//
//  PickyMeetingCaptureLiveTests.swift
//  PickyTests
//
//  The live view's rules (plan 3.2, 4.5): how its health follows sound and text, which lines it keeps, and how
//  pausing keeps recorded time and tracks aligned.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingCaptureLiveTests {
    private let speech: Float = -20
    private let quiet: Float = -80

    @Test func soundWithNoTextForTwentySecondsIsStalledAndTextClearsIt() {
        var monitor = PickyMeetingLiveHealthMonitor(startedAt: 0)

        for second in stride(from: 0.0, through: 25, by: 1) { monitor.observeLevel(speech, at: second) }

        #expect(monitor.health(at: 19) == .listening)
        #expect(monitor.health(at: 25) == .stalled)

        monitor.observeText(at: 25.5)
        #expect(monitor.health(at: 26) == .listening)
    }

    @Test func twentySecondsWithoutSoundOnEitherTrackIsSilentAndSoundClearsIt() {
        var monitor = PickyMeetingLiveHealthMonitor(startedAt: 100)

        #expect(monitor.health(at: 119) == .listening)
        #expect(monitor.health(at: 120) == .silent)

        monitor.observeLevel(speech, at: 121)
        #expect(monitor.health(at: 122) == .listening)
    }

    @Test func roomNoiseAloneDoesNotCountAsSound() {
        var monitor = PickyMeetingLiveHealthMonitor(startedAt: 0)

        for second in stride(from: 0.0, through: 30, by: 1) { monitor.observeLevel(quiet, at: second) }

        #expect(monitor.health(at: 30) == .silent)
    }

    @Test func aCoughAfterALongQuietSpellDoesNotLookLikeAStalledRecognizer() {
        var monitor = PickyMeetingLiveHealthMonitor(startedAt: 0)
        monitor.observeText(at: 1)

        monitor.observeLevel(speech, at: 30) // one cough, nothing else

        #expect(monitor.health(at: 31) == .listening)
        #expect(monitor.health(at: 60) != .stalled)
    }

    @Test func textKeepsTheRecognizerHealthyWhileSpeechContinues() {
        var monitor = PickyMeetingLiveHealthMonitor(startedAt: 0)

        for second in stride(from: 0.0, through: 60, by: 1) {
            monitor.observeLevel(speech, at: second)
            if Int(second) % 10 == 0 { monitor.observeText(at: second) }
        }

        #expect(monitor.health(at: 60) == .listening)
    }

    @Test func theViewReportsStalledAndSilentThroughItsPublishedHealth() {
        let live = PickyMeetingLiveTranscript()
        live.reset(now: 0)

        for second in stride(from: 0.0, through: 22, by: 1) { live.observeLevel(speech, at: second) }
        #expect(live.health == .stalled)

        live.updateElapsed(60, now: 60)
        #expect(live.health == .silent)
    }

    @Test func belowMacOS26ThereIsNoLiveViewAndHealthSaysSo() {
        let live = PickyMeetingLiveTranscript()

        live.reset(now: 0, unavailable: .needsNewerMacOS)
        live.observeLevel(speech, at: 5)
        live.updateElapsed(60, now: 60)

        #expect(live.health == .unavailable(.needsNewerMacOS))
    }

    @Test func aVolatileResultIsReplacedByTheNextOneAndSettlesWhenFinal() {
        let live = PickyMeetingLiveTranscript()
        live.reset(now: 0)

        live.apply(text: "안녕", isFinal: false, speaker: .them, now: 1)
        live.apply(text: "안녕하세요", isFinal: false, speaker: .them, now: 2)
        live.apply(text: "안녕하세요.", isFinal: true, speaker: .them, now: 3)
        live.apply(text: "네", isFinal: false, speaker: .me, now: 4)

        #expect(live.lines.map(\.text) == ["안녕하세요.", "네"])
        #expect(live.lines.map(\.isFinal) == [true, false])
        #expect(live.lines.map(\.speaker) == [.them, .me])
    }

    @Test func theViewKeepsOnlyTheLastFiftyLines() {
        let live = PickyMeetingLiveTranscript()
        live.reset(now: 0)

        for index in 0..<120 { live.apply(text: "줄 \(index)", isFinal: true, speaker: nil, now: Double(index)) }

        #expect(live.lines.count == PickyMeetingLiveTranscript.maximumLines)
        #expect(live.lines.first?.text == "줄 70")
        #expect(live.lines.last?.text == "줄 119")
    }

    // MARK: Timeline

    @Test func pausedTimeIsNotRecordedAndTheTracksStayOnOneTimeline() {
        var timeline = PickyMeetingCaptureTimeline(origin: 1_000)

        timeline.pause(at: 1_010)
        timeline.resume(at: 1_070)

        #expect(timeline.position(at: 1_005) == 5)
        #expect(timeline.position(at: 1_030) == nil) // dropped while paused
        #expect(timeline.position(at: 1_075) == 15) // the minute of pause is not in the audio
        #expect(timeline.recordedDuration(at: 1_100) == 40)
    }

    @Test func aStillOpenPauseCountsTowardNothing() {
        var timeline = PickyMeetingCaptureTimeline(origin: 0)

        timeline.pause(at: 20)

        #expect(timeline.recordedDuration(at: 500) == 20)
        #expect(timeline.position(at: 500) == nil)
    }

    @Test func theLiveMixAlignsTracksByPositionAndNeverWaitsLongForASlowTrack() {
        var mixer = PickyMeetingTrackMixer(maxSkewSeconds: 0.5)
        let rate = Int(PickyMeetingAudio.sampleRate)

        // The microphone starts a quarter second late; the system track is already one second in.
        mixer.append(.system, start: 0, samples: [Float](repeating: 0.25, count: rate))
        mixer.append(.mic, start: rate / 4, samples: [Float](repeating: 0.5, count: rate / 2))
        let mixed = mixer.drain()

        // Mixed up to the slower track's end (0.75 s): silence plus the system track, then both added.
        #expect(mixed.count == rate * 3 / 4)
        #expect(mixed[0] == 0.25)
        #expect(mixed[rate / 4] == 0.75)

        // A track that never shows up delays nothing for more than the allowed skew.
        var lonely = PickyMeetingTrackMixer(maxSkewSeconds: 0.5)
        lonely.append(.system, start: 0, samples: [Float](repeating: 0.25, count: rate))
        #expect(lonely.drain().count == rate / 2)
    }

    // MARK: - Live feed hand-over

    /// Records what the recognizer's sink received and whether two calls ever overlapped.
    private nonisolated final class SinkProbe: @unchecked Sendable {
        private let lock = NSLock()
        private var active = 0
        private(set) var maxActive = 0
        private(set) var received: [Float] = []
        var onFirstCall: (() -> Void)?
        private(set) var concurrentFeedArrived = false

        func recordConcurrentFeed(_ result: DispatchTimeoutResult) {
            lock.withLock { concurrentFeedArrived = result == .success }
        }

        func call(_ samples: [Float]) {
            lock.withLock {
                active += 1
                maxActive = max(maxActive, active)
            }
            if let hook = lock.withLock({ () -> (() -> Void)? in defer { onFirstCall = nil }; return onFirstCall }) { hook() }
            lock.withLock {
                received += samples
                active -= 1
            }
        }
    }

    @Test func audioArrivingWhileTheBacklogReplaysKeepsItsOrderAndNeverOverlapsTheSink() {
        let feed = PickyMeetingLiveFeed()
        feed.feed(start: 0, samples: [1])
        feed.feed(start: 1, samples: [2])
        let probe = SinkProbe()
        // The capture queue delivers one more chunk while the first backlog chunk is still being converted.
        probe.onFirstCall = {
            let delivered = DispatchSemaphore(value: 0)
            DispatchQueue.global().async {
                feed.feed(start: 2, samples: [3])
                delivered.signal()
            }
            probe.recordConcurrentFeed(delivered.wait(timeout: .now() + 5))
        }

        #expect(feed.install { probe.call($0) })
        feed.feed(start: 3, samples: [4])

        #expect(probe.received == [1, 2, 3, 4])
        #expect(probe.maxActive == 1)
        #expect(feed.originSeconds == 0)
        #expect(probe.concurrentFeedArrived)
    }
}
