//
//  PickyConversationTalkMachineTests.swift
//  PickyTests
//
//  The app's side of the virtual meeting's talk loop (tools/virtual-meeting/tla/VirtualTalk.tla, invariants in
//  docs/virtual-meeting-implementation.md 3): which reply sentences play, what is reported as heard, and the order the
//  messages leave in.
//

import Foundation
import Testing
@testable import Picky

/// The machine behind a reference, so a step and its check read as one line inside `#expect`.
@dynamicMemberLookup
private final class Talk {
    private var machine = PickyTalkMachine()

    func handle(_ event: PickyTalkMachine.Event, at now: Int) -> [PickyTalkMachine.Effect] {
        machine.handle(event, at: now)
    }

    subscript<T>(dynamicMember keyPath: KeyPath<PickyTalkMachine, T>) -> T {
        machine[keyPath: keyPath]
    }
}

struct PickyConversationTalkMachineTests {
    private typealias Machine = PickyTalkMachine

    private func text(_ turn: Int, _ index: Int, _ sentence: String, generation: Int = 1) -> Machine.Event {
        .reply(PickyConversationReplyChunk(generation: generation, turn: turn, index: index, kind: .text, text: sentence))
    }

    private func done(_ turn: Int, generation: Int = 1) -> Machine.Event {
        .reply(PickyConversationReplyChunk(generation: generation, turn: turn, index: 0, kind: .done, text: nil))
    }

    private func error(_ turn: Int, _ reason: String = "model failed") -> Machine.Event {
        .reply(PickyConversationReplyChunk(generation: 1, turn: turn, index: 0, kind: .error, text: reason))
    }

    private func say(_ words: String, from start: Int = 0, to end: Int = 0) -> Machine.Event {
        .userEnded(Machine.Heard(text: words, startMs: start, endMs: end))
    }

    private func listening(turn: Int = 0) -> Talk {
        let machine = Talk()
        _ = machine.handle(.start(generation: 1, turn: turn, replyPending: false), at: 0)
        return machine
    }

    private func spokenTexts(_ effects: [Machine.Effect]) -> [String] {
        effects.compactMap { if case .spoken(let spoken) = $0 { spoken.text } else { nil } }
    }

    /// The messages to the Host, in the order they leave.
    private func messages(_ effects: [Machine.Effect]) -> [String] {
        effects.compactMap {
            switch $0 {
            case .spoken(let spoken): "spoken \(spoken.turn)\(spoken.interrupted ? " cut" : "")"
            case .cancelReply(let cancel): "cancel \(cancel.turn)"
            case .utterance(let utterance): "utter \(utterance.turn)"
            default: nil
            }
        }
    }

    // MARK: Counterexamples of the first design

    // The four scenarios in which VirtualTalk.tla's "draft" mode broke an invariant, in the order of
    // docs/virtual-meeting-implementation.md 3. Each one runs here against the rules that fixed it.

    @Test func noStaleSpeech_speakingAgainBeforeTheReplyDropsTheFirstReply() {
        // Draft scenario 1 (NoStaleSpeech): the user speaks, then speaks again before the reply came.
        let machine = listening()
        _ = machine.handle(say("가격을 올려야 할까요?"), at: 1_000)
        let second = machine.handle(say("아니, 먼저 해지율부터요."), at: 3_000)

        #expect(messages(second) == ["cancel 1", "utter 2"])

        // The first utterance's reply arrives late: it is not played as the answer to the second.
        #expect(machine.handle(text(1, 0, "가격을 올리면 이탈이 늘 수 있어요."), at: 3_500).isEmpty)
        #expect(machine.phase == .thinking)

        let answer = machine.handle(text(2, 0, "해지율은 지난달 3%였어요."), at: 4_000)
        #expect(answer == [.speak(Machine.Sentence(turn: 2, index: 0, text: "해지율은 지난달 3%였어요."))])
    }

    @Test func noUnanswered_aMeetingStartedWithAReplyPendingWaitsForThatReply() {
        // Draft scenario 2 (NoUnanswered): the user speaks, the app dies before the reply, the meeting is continued.
        // The persona opens (turn 0), or a continued meeting ends with the user's unanswered words (turn 3).
        for turn in [0, 3] {
            let machine = Talk()
            _ = machine.handle(.start(generation: 1, turn: turn, replyPending: true), at: 0)

            #expect(machine.phase == .thinking)
            #expect(machine.handle(text(turn, 0, "답입니다."), at: 10) == [.speak(Machine.Sentence(turn: turn, index: 0, text: "답입니다."))])
        }
    }

    @Test func noUnanswered_resumingWhileAReplyWasPendingWaitsForItAgain() {
        // Draft scenario 3 (NoUnanswered): the user speaks, then pauses while waiting for the reply.
        let machine = listening()
        _ = machine.handle(say("질문"), at: 1_000)
        _ = machine.handle(.pauseRequested, at: 1_200)
        #expect(machine.phase == .paused)
        // Nothing arrives while paused: the Host stopped writing the reply.
        #expect(machine.handle(text(1, 0, "늦은 문장."), at: 1_300).isEmpty)

        _ = machine.handle(.resumeRequested(turn: 1, replyPending: true), at: 1_400)

        #expect(machine.phase == .thinking)
        #expect(machine.handle(text(1, 0, "다시 쓴 답."), at: 1_500).count == 1)
    }

    @Test func noUnanswered_wordsFinishedWhileThePauseSettledAreAnsweredWhenTheResumeNamesAnEarlierTurn() {
        // The user is speaking at turn 3 when the pause comes; the words are finished and sent as turn 4 before the engine
        // pauses. The user resumes at once, so the Host built the resume before turn 4 reached it: `turn: 3`, nothing pending.
        let machine = listening(turn: 3)
        #expect(messages(machine.handle(say("마지막으로 하나만요", from: 1_000, to: 2_000), at: 2_000)) == ["utter 4"])
        _ = machine.handle(.pauseRequested, at: 2_100)

        _ = machine.handle(.resumeRequested(turn: 3, replyPending: false), at: 2_400)

        // The Host answers turn 4 once it arrives: the engine waits for that answer and plays it.
        #expect(machine.phase == .thinking)
        #expect(machine.handle(text(4, 0, "좋아요, 들어 볼게요."), at: 2_600) == [.speak(Machine.Sentence(turn: 4, index: 0, text: "좋아요, 들어 볼게요."))])
        _ = machine.handle(.sentenceStarted, at: 2_700)
        #expect(spokenTexts(machine.handle(.sentenceEnded(played: true), at: 3_500)) == ["좋아요, 들어 볼게요."])
        _ = machine.handle(done(4), at: 3_600)
        #expect(machine.phase == .listening)
        #expect(messages(machine.handle(say("그럼 다음 안건"), at: 4_000)) == ["utter 5"])
    }

    @Test func noUnanswered_pausingDuringTheOpeningAndResumingWithItPendingPlaysTheOpeningAgain() {
        let machine = Talk()
        _ = machine.handle(.start(generation: 1, turn: 0, replyPending: true), at: 0)
        _ = machine.handle(text(0, 0, "오늘 아젠다부터 볼까요?"), at: 100)
        _ = machine.handle(.sentenceStarted, at: 200)
        _ = machine.handle(.pauseRequested, at: 600)

        _ = machine.handle(.resumeRequested(turn: 0, replyPending: true), at: 700)

        #expect(machine.phase == .thinking)
        // The Host writes the opening again from its first sentence.
        #expect(machine.handle(text(0, 0, "오늘 아젠다부터 볼까요?"), at: 800) == [.speak(Machine.Sentence(turn: 0, index: 0, text: "오늘 아젠다부터 볼까요?"))])
        _ = machine.handle(.sentenceStarted, at: 900)
        _ = machine.handle(done(0), at: 950)
        #expect(spokenTexts(machine.handle(.sentenceEnded(played: true), at: 1_500)) == ["오늘 아젠다부터 볼까요?"])
        #expect(machine.phase == .listening)
        #expect(messages(machine.handle(say("네, 첫 번째는요"), at: 2_000)) == ["utter 1"])
    }

    @Test func heardIsWritten_endingWhileTheAnswerPlaysReportsTheCutSentence() {
        // Draft scenario 4 (HeardIsWritten): the meeting ends while a sentence of the reply plays.
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "첫 문장이에요."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 200)

        let effects = machine.handle(.stopRequested, at: 900)

        #expect(effects.first == .stopSpeaking)
        #expect(effects.contains(.spoken(PickyConversationSpoken(generation: 1, turn: 1, text: "첫 문장이에요.", startMs: 200, endMs: 900, interrupted: true))))
        #expect(machine.phase == .off)
    }

    // MARK: NoStaleSpeech

    @Test func noStaleSpeech_aReplyOfAnEarlierGenerationIsDropped() {
        let machine = Talk()
        _ = machine.handle(.start(generation: 2, turn: 4, replyPending: true), at: 0)

        #expect(machine.handle(text(4, 0, "지난번 대화의 답", generation: 1), at: 10).isEmpty)
        #expect(machine.handle(text(4, 0, "이어서 대화의 답", generation: 2), at: 20).count == 1)
    }

    @Test func noStaleSpeech_aSentenceSentTwiceIsPlayedOnce() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "첫 문장."), at: 10)

        #expect(machine.handle(text(1, 0, "첫 문장."), at: 20).isEmpty)
        #expect(machine.queue.count == 1)
    }

    // MARK: NoUnanswered

    @Test func noUnanswered_aFailedReplyGivesTheFloorBackAndSaysSo() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)

        let effects = machine.handle(error(1, "timeout"), at: 10)

        #expect(effects == [.failed(.replyFailed(reason: "timeout"))])
        #expect(machine.phase == .listening)
        #expect(machine.failedTurn == 1)

        // The next words clear the failure.
        #expect(machine.handle(say("다시 물어볼게요"), at: 20).contains(.clearFailure))
    }

    // MARK: HeardIsWritten

    @Test func heardIsWritten_pausingWhileTheAnswerPlaysReportsTheCutSentence() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "첫 문장."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 200)

        #expect(messages(machine.handle(.pauseRequested, at: 500)) == ["spoken 1 cut"])
    }

    @Test func heardIsWritten_eachSentenceIsReportedWhenItEnds() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "하나."), at: 100)
        #expect(machine.handle(text(1, 1, "둘."), at: 150) == [.prefetch("둘.")])
        _ = machine.handle(.sentenceStarted, at: 200)

        let first = machine.handle(.sentenceEnded(played: true), at: 1_200)

        #expect(first == [
            .spoken(PickyConversationSpoken(generation: 1, turn: 1, text: "하나.", startMs: 200, endMs: 1_200, interrupted: false)),
            .speak(Machine.Sentence(turn: 1, index: 1, text: "둘.")),
        ])
        _ = machine.handle(.sentenceStarted, at: 1_300)
        #expect(spokenTexts(machine.handle(.sentenceEnded(played: true), at: 2_000)) == ["둘."])
    }

    @Test func heardIsWritten_aSentenceCutBeforeAnyOfItPlayedIsNotReported() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "아직 합성 중인 문장."), at: 100)

        let effects = machine.handle(say("잠깐만요"), at: 300)

        #expect(messages(effects) == ["cancel 1", "utter 2"])
    }

    // MARK: TranscriptInOrder

    @Test func transcriptInOrder_talkingOverTheAnswerSendsTheCutSentenceThenTheCancelThenTheWords() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "길게 설명하자면요."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 200)

        let effects = machine.handle(.userEnded(Machine.Heard(text: "요점만요", startMs: 600, endMs: 900, typed: true)), at: 900)

        #expect(messages(effects) == ["spoken 1 cut", "cancel 1", "utter 2"])
        #expect(effects.first == .stopSpeaking)
        #expect(effects.contains(.utterance(PickyConversationUtterance(generation: 1, turn: 2, text: "요점만요", startMs: 600, endMs: 900, typed: true))))
    }

    @Test func transcriptInOrder_turnsCountOnFromWhereTheMeetingWas() {
        let machine = listening(turn: 7)

        let effects = machine.handle(say("이어서 말할게요"), at: 0)

        #expect(messages(effects) == ["utter 8"])
    }

    @Test func transcriptInOrder_startingToSpeakOverASoundingSentenceCutsItAndCancelsTheReply() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "첫 문장."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 200)

        let cut = machine.handle(.userBegan, at: 700)

        #expect(messages(cut) == ["spoken 1 cut", "cancel 1"])
        #expect(machine.phase == .listening)
        // A cough: nothing to say, nothing else is sent.
        #expect(machine.handle(.userEnded(nil), at: 1_000).isEmpty)
        // Words: no second cancel.
        _ = machine.handle(.userBegan, at: 1_100)
        #expect(messages(machine.handle(say("반대합니다"), at: 1_500)) == ["utter 2"])
    }

    // MARK: NoStuckWaiting

    @Test func noStuckWaiting_theReplysEndGivesTheFloorBackOnceTheLastSentencePlayed() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "답."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 150)
        _ = machine.handle(done(1), at: 200)
        #expect(machine.phase == .speaking)

        _ = machine.handle(.sentenceEnded(played: true), at: 900)

        #expect(machine.phase == .listening)
    }

    @Test func noStuckWaiting_anErrorAfterSomeSentencesStillLetsThemPlayThenGivesTheFloorBack() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "앞부분."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 150)
        _ = machine.handle(error(1), at: 200)
        #expect(machine.phase == .speaking)

        _ = machine.handle(.sentenceEnded(played: true), at: 800)

        #expect(machine.phase == .listening)
        #expect(machine.failedTurn == 1)
    }

    @Test func noStuckWaiting_aSentenceNoVoiceCouldPlayIsSkippedAndSaysSo() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "하나."), at: 100)
        _ = machine.handle(text(1, 1, "둘."), at: 110)

        let effects = machine.handle(.sentenceEnded(played: false), at: 300)

        #expect(effects == [.failed(.voiceFailed), .speak(Machine.Sentence(turn: 1, index: 1, text: "둘."))])
        #expect(spokenTexts(effects).isEmpty)
    }

    @Test func noStuckWaiting_aSentenceWhoseSoundWasDroppedEndsCutAndTheReplyGoesOn() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "하나."), at: 100)
        _ = machine.handle(.sentenceStarted, at: 200)
        _ = machine.handle(done(1), at: 250)

        let effects = machine.handle(.sentenceCut, at: 700)

        #expect(effects == [.spoken(PickyConversationSpoken(generation: 1, turn: 1, text: "하나.", startMs: 200, endMs: 700, interrupted: true))])
        #expect(machine.phase == .listening)
    }

    // MARK: AgreeAtRest

    @Test func agreeAtRest_theAppOnlyPausesAndResumesWhenTheHostSaysSo() {
        let machine = listening()

        _ = machine.handle(.pauseRequested, at: 0)
        #expect(machine.phase == .paused)
        // Words while paused (a typed line that raced the pause) are not sent.
        #expect(machine.handle(say("멈춘 동안"), at: 10).isEmpty)
        // A resume for a meeting that is not paused changes nothing.
        let running = listening()
        _ = running.handle(.resumeRequested(turn: 5, replyPending: true), at: 0)
        #expect(running.phase == .listening)
        #expect(running.turn == 0)

        _ = machine.handle(.stopRequested, at: 20)
        #expect(machine.phase == .off)
    }

    // MARK: Waiting while the user speaks

    @Test func aReplyThatArrivesWhileTheUserSpeaksWaitsAndPlaysIfNothingWasSaid() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(.userBegan, at: 100)

        #expect(machine.handle(text(1, 0, "답."), at: 200) == [.prefetch("답.")])

        #expect(machine.handle(.userEnded(nil), at: 500) == [.speak(Machine.Sentence(turn: 1, index: 0, text: "답."))])
    }

    @Test func aSentenceStillBeingSynthesizedWhenTheUserStartsWaitsWithTheRest() {
        let machine = listening()
        _ = machine.handle(say("질문"), at: 0)
        _ = machine.handle(text(1, 0, "답."), at: 100)

        #expect(machine.handle(.userBegan, at: 150) == [.stopSpeaking])
        // Its late start is ignored; it plays again once the user is done.
        #expect(machine.handle(.sentenceStarted, at: 160).isEmpty)
        #expect(machine.handle(.userEnded(nil), at: 400) == [.speak(Machine.Sentence(turn: 1, index: 0, text: "답."))])
    }
}
