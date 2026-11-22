//
//  PickyConversationTimingTests.swift
//  PickyTests
//
//  The conversation engine's time rules: where hands-free words end, when five quiet minutes have passed, and where in the
//  recording a moment falls when the meeting was paused or is a continued one.
//

import Foundation
import Testing
@testable import Picky

/// The rules behind a reference, so a step and its check read as one line inside `#expect`.
private final class Detector {
    private var value = PickyConversationTurnDetector()
    var hearing: String { value.hearing }

    func observe(text: String, isFinal: Bool, start: TimeInterval?, end: TimeInterval?, heardAt: TimeInterval? = nil, at now: TimeInterval) -> Bool {
        value.observe(text: text, isFinal: isFinal, start: start, end: end, heardAt: heardAt, at: now)
    }

    func check(at now: TimeInterval) -> PickyConversationTurnDetector.Outcome { value.check(at: now) }
    func checkOrAbandon(at now: TimeInterval) -> PickyConversationTurnDetector.Outcome { value.checkOrAbandon(at: now) }
    func finishNow() -> PickyConversationTurnDetector.Outcome { value.finishNow() }
}

private final class Silence {
    private var value: PickyConversationSilenceClock

    init(now: TimeInterval) {
        value = PickyConversationSilenceClock(now: now)
    }

    func activity(at now: TimeInterval) { value.activity(at: now) }
    func check(at now: TimeInterval, quiet: Bool) -> Bool { value.check(at: now, quiet: quiet) }
}

struct PickyConversationTimingTests {
    // MARK: End of the user's words (hands-free)

    @Test func wordsEndAfterASettledResultAndOnePointTwoSecondsOfQuiet() {
        let detector = Detector()

        #expect(detector.observe(text: "가격을", isFinal: false, start: 10.0, end: 10.4, at: 100))
        #expect(!detector.observe(text: "가격을 올려야 할까요", isFinal: true, start: 10.0, end: 11.5, at: 100.8))

        #expect(detector.check(at: 101.9) == .none)
        #expect(detector.check(at: 102.0) == .words(text: "가격을 올려야 할까요", start: 10.0, end: 11.5))
        // Nothing is ended twice.
        #expect(detector.check(at: 110) == .none)
    }

    @Test func wordsStillBeingRecognizedKeepTheUtteranceOpen() {
        let detector = Detector()
        _ = detector.observe(text: "첫 문장입니다", isFinal: true, start: 0, end: 1, at: 0)
        _ = detector.observe(text: "그리고", isFinal: false, start: 1.5, end: 1.8, at: 1.0)

        #expect(detector.check(at: 3) == .none)
        #expect(detector.hearing == "첫 문장입니다 그리고")

        _ = detector.observe(text: "그리고 둘째", isFinal: true, start: 1.5, end: 2.4, at: 3.2)
        #expect(detector.check(at: 4.4) == .words(text: "첫 문장입니다 그리고 둘째", start: 0, end: 2.4))
    }

    @Test func soundThatNeverBecameWordsEndsAsNothing() {
        let detector = Detector()
        #expect(detector.observe(text: "음", isFinal: false, start: nil, end: nil, at: 0))
        _ = detector.observe(text: "", isFinal: true, start: nil, end: nil, at: 0.5)

        #expect(detector.check(at: 1.7) == .nothing)
    }

    @Test func wordsThatNeverSettleAreGivenUpOn() {
        let detector = Detector()
        _ = detector.observe(text: "어", isFinal: false, start: nil, end: nil, at: 0)

        #expect(detector.checkOrAbandon(at: 5) == .none)
        #expect(detector.checkOrAbandon(at: 8) == .nothing)
    }

    @Test func pausingOrEndingInTheMiddleOfWordsKeepsWhatWasHeardSoFar() {
        // The user stopped talking less than 1.2 s ago (or is still talking) when the meeting pauses or ends.
        let detector = Detector()
        _ = detector.observe(text: "가격은", isFinal: true, start: 1.0, end: 1.6, at: 10)
        _ = detector.observe(text: "그대로 둘게요", isFinal: false, start: 1.7, end: 2.4, at: 10.5)

        #expect(detector.finishNow() == .words(text: "가격은 그대로 둘게요", start: 1.0, end: 2.4))
        #expect(detector.finishNow() == PickyConversationTurnDetector.Outcome.none)
    }

    @Test func onlyTheFirstResultOfAnUtteranceCountsAsItsStart() {
        let detector = Detector()
        #expect(detector.observe(text: "하나", isFinal: false, start: 0, end: 0.3, at: 0))
        #expect(!detector.observe(text: "하나 둘", isFinal: false, start: 0, end: 0.6, at: 0.3))
        _ = detector.observe(text: "하나 둘", isFinal: true, start: 0, end: 0.6, at: 0.5)
        _ = detector.check(at: 2)

        #expect(detector.observe(text: "셋", isFinal: false, start: 3, end: 3.2, at: 3))
    }

    /// The recognizer answers faint sound with a lone "." (meeting m_5479cb75d5: twice in three minutes, each one cut the
    /// other side off and was answered as if the user had gone quiet).
    @Test func punctuationAloneIsNotAnUtterance() {
        let detector = Detector()
        #expect(!detector.observe(text: ".", isFinal: false, start: 0, end: 0.2, at: 0))
        #expect(!detector.observe(text: " . ", isFinal: true, start: 0, end: 0.2, at: 0.1))
        #expect(detector.check(at: 5) == PickyConversationTurnDetector.Outcome.none)

        #expect(detector.observe(text: "맞아", isFinal: false, start: 6, end: 6.3, at: 6))
        _ = detector.observe(text: "맞아", isFinal: true, start: 6, end: 6.3, at: 6.2)
        _ = detector.observe(text: "?", isFinal: true, start: 6.3, end: 6.5, at: 6.4)
        #expect(detector.check(at: 8) == .words(text: "맞아", start: 6, end: 6.5))
    }

    /// An unsettled result's range opens where the previous utterance ended, long before an answer given after the other
    /// side's reply; a settled one starts at its words (m_5479cb75d5: an answer begun at 0:50 was written at 0:42, the start
    /// of the reply's last sentence; the numbers are the recognizer's for that answer).
    @Test func anUtteranceStartsWhereItsSettledWordsBegin() {
        let detector = Detector()
        #expect(detector.observe(text: "지금은", isFinal: false, start: 25.44, end: 51.4, heardAt: 51.5, at: 0))
        _ = detector.observe(text: "지금은 싸인테일러 가 봤고", isFinal: true, start: 50.46, end: 57.6, heardAt: 58, at: 0.5)
        _ = detector.observe(text: "맞고", isFinal: true, start: 57.84, end: 65.52, heardAt: 66, at: 0.9)

        #expect(detector.check(at: 3) == .words(text: "지금은 싸인테일러 가 봤고 맞고", start: 50.46, end: 65.52))
    }

    @Test func wordsCutOffBeforeTheySettleStartShortlyBeforeTheyArrived() {
        let detector = Detector()
        #expect(detector.observe(text: "지금은", isFinal: false, start: 25.44, end: 51.4, heardAt: 51.5, at: 0))

        #expect(detector.finishNow() == .words(text: "지금은", start: 50, end: 51.4))
    }

    // MARK: Five quiet minutes (hands-free)

    @Test func fiveQuietMinutesFireOnceAndAgainOnlyAfterSomethingHappened() {
        let clock = Silence(now: 0)

        #expect(!clock.check(at: 299, quiet: true))
        #expect(clock.check(at: 300, quiet: true))
        #expect(!clock.check(at: 900, quiet: true))

        clock.activity(at: 1_000)
        #expect(!clock.check(at: 1_299, quiet: true))
        #expect(clock.check(at: 1_300, quiet: true))
    }

    @Test func timeTheFloorWasNotTheUsersDoesNotCountAsQuiet() {
        let clock = Silence(now: 0)

        // The persona thought and spoke for four minutes.
        #expect(!clock.check(at: 240, quiet: false))
        #expect(!clock.check(at: 500, quiet: true))
        #expect(clock.check(at: 540, quiet: true))
    }

    // MARK: Recording positions

    @Test func positionsLeaveOutPausedTimeAndStartAfterAContinuedMeetingsEarlierPart() {
        var clock = PickyConversationRecordingClock(origin: 1_000, offsetMs: 90_000)

        #expect(clock.milliseconds(at: 1_010) == 100_000)

        clock.pause(at: 1_020)
        #expect(clock.position(at: 1_030) == nil)
        clock.resume(at: 1_050)

        #expect(clock.position(at: 1_060) == 120.0)
        #expect(clock.milliseconds(at: 1_060) == 120_000)
    }

    @Test func nothingIsPlacedAfterTheEnd() {
        var clock = PickyConversationRecordingClock(origin: 0, offsetMs: 0)
        clock.end(at: 10)

        #expect(clock.position(at: 11) == nil)
        #expect(clock.milliseconds(at: 50) == 10_000)
    }
}
