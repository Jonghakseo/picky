//
//  PickyVoiceInteractionMachineTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyVoiceInteractionMachineTests {
    private let inputA = UUID(uuidString: "00000000-0000-0000-0000-00000000000A")!
    private let inputB = UUID(uuidString: "00000000-0000-0000-0000-00000000000B")!
    private let speechA = UUID(uuidString: "20000000-0000-0000-0000-00000000000A")!
    private let speechB = UUID(uuidString: "20000000-0000-0000-0000-00000000000B")!
    private let timerA = UUID(uuidString: "10000000-0000-0000-0000-00000000000A")!
    private let timerB = UUID(uuidString: "10000000-0000-0000-0000-00000000000B")!
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func abortFromStandardLoadingCancelsMainAndTargetPickleThenReturnsIdle() {
        var state = PickyVoiceInteractionState()
        state = reduce(state, .loadingStarted(inputID: inputB, transcript: "질문", targetSessionID: "pickle-1", now: now, promptBubbleVisibility: .visible))
        state = reduce(state, .abort)
        #expect(state.phase == .idle)
        #expect(state.effectsToRun.contains(.abortMainAgent))
        #expect(state.effectsToRun.contains(.abortPickle(sessionID: "pickle-1")))
    }

    @Test func loadingStartedCanKeepTranscriptWhileHidingPromptBubble() {
        let state = reduce(
            PickyVoiceInteractionState(),
            .loadingStarted(
                inputID: inputA,
                transcript: "  다시 보여주지 않을 STT  ",
                targetSessionID: nil,                now: now,
                promptBubbleVisibility: .hidden
            )
        )

        #expect(state.phase == .loading)
        #expect(state.context.transcript == "다시 보여주지 않을 STT")
        #expect(state.context.promptBubbleText == nil)
        #expect(state.context.promptBubbleVisibility == .hidden)
        #expect(state.projection.voiceState == .processing)
        #expect(state.projection.promptBubbleState == .hidden)
        #expect(!state.effectsToRun.contains(.schedulePromptBubbleAutoHide))
    }

    @Test func hiddenPromptPolicySurvivesLateFinalTranscriptForSameInput() {
        var state = reduce(
            PickyVoiceInteractionState(),
            .loadingStarted(
                inputID: inputA,
                transcript: "처음 보였던 STT",
                targetSessionID: nil,                now: now,
                promptBubbleVisibility: .hidden
            )
        )

        state = reduce(state, .sttFinal(inputID: inputA, text: "  늦게 도착한 STT  ", now: now.addingTimeInterval(0.1)))

        #expect(state.phase == .loading)
        #expect(state.context.transcript == "늦게 도착한 STT")
        #expect(state.context.promptBubbleText == nil)
        #expect(state.context.promptBubbleVisibility == .hidden)
        #expect(state.projection.promptBubbleState == .hidden)
        #expect(!state.effectsToRun.contains(.schedulePromptBubbleAutoHide))
        #expect(state.effectsToRun.contains(.captureContext(inputID: inputA, transcript: "늦게 도착한 STT", targetSessionID: nil)))
    }

    @Test func speechInterruptedStopsActiveSpeechAndClearsQueue() {
        var state = PickyVoiceInteractionState()
        state = reduce(state, .agentReply(text: "first", shouldSpeak: true, speechID: speechA, timerID: timerA, inputID: inputA, now: now))
        state = reduce(state, .agentReply(text: "second", shouldSpeak: true, speechID: speechB, timerID: timerB, inputID: inputB, now: now))

        state = reduce(state, .speechInterrupted(speechID: speechA))
        #expect(state.phase == .idle)
        #expect(state.context.activeSpeechID == nil)
        #expect(state.context.speechQueue.isEmpty)
    }

    @Test func speechInterruptedWithoutSpeechIDClearsWhateverIsSpeaking() {
        var state = PickyVoiceInteractionState()
        state = reduce(state, .agentReply(text: "first", shouldSpeak: true, speechID: speechA, timerID: timerA, inputID: inputA, now: now))

        state = reduce(state, .speechInterrupted(speechID: nil))
        #expect(state.phase == .idle)
    }

    @Test func speechInterruptedDuringLoadingIsIgnored() {
        var state = PickyVoiceInteractionState()
        state = reduce(state, .loadingStarted(inputID: inputA, transcript: "질문", targetSessionID: nil, now: now, promptBubbleVisibility: .visible))

        state = reduce(state, .speechInterrupted(speechID: nil))
        #expect(state.phase == .loading)
        #expect(state.projection.voiceState == .processing)
    }

    private func reduce(_ state: PickyVoiceInteractionState, _ event: PickyVoiceInteractionEvent) -> PickyVoiceInteractionState {
        PickyVoiceInteractionMachine.reduce(state: state, event: event).state
    }
}
