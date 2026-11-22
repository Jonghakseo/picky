//
//  PickyVoiceShortcutRoutePolicyTests.swift
//  PickyTests
//
//  Where the voice shortcut goes while a virtual meeting runs: a push-to-talk conversation takes the key and the main Picky's voice
//  input never sees it; a hands-free conversation leaves it to the main Picky and stops listening meanwhile; a release always follows
//  its press.
//

import Testing
@testable import Picky

struct PickyVoiceShortcutRoutePolicyTests {
    private typealias Policy = PickyVoiceShortcutRoutePolicy

    @Test func withoutAConversationTheKeyIsTheMainPickysAsBefore() {
        var state = Policy.State()
        #expect(Policy.press(&state, conversation: .none) == [.main])
        #expect(state.isHeld)
        #expect(Policy.release(&state) == [.main])
        #expect(!state.isHeld)
    }

    @Test func aPushToTalkConversationTakesTheKeyAndTheMainPickyHearsNothing() {
        var state = Policy.State()
        // The main Picky stops speaking before the meeting's microphone opens; its voice input is not touched.
        #expect(Policy.press(&state, conversation: .pushToTalk) == [.stopMainSpeech, .meetingKey(down: true)])
        #expect(Policy.release(&state) == [.meetingKey(down: false)])
    }

    @Test func aHandsFreeConversationStopsListeningWhileTheMainPickyHasTheKey() {
        var state = Policy.State()
        // The meeting stops listening before the main Picky's microphone opens, and listens again after it closed.
        #expect(Policy.press(&state, conversation: .handsFree) == [.holdMeetingListening(true), .main])
        #expect(Policy.release(&state) == [.main, .holdMeetingListening(false)])
    }

    @Test func theReleaseFollowsThePressWhenTheConversationChangedInBetween() {
        // Pressed into the meeting, then the meeting paused: the key still comes up in the meeting, not in the main dictation.
        var meeting = Policy.State()
        _ = Policy.press(&meeting, conversation: .pushToTalk)
        #expect(Policy.release(&meeting) == [.meetingKey(down: false)])

        // Pressed for the main Picky, then a conversation started: the release still ends the main Picky's input.
        var main = Policy.State()
        _ = Policy.press(&main, conversation: .none)
        #expect(Policy.release(&main) == [.main])
        #expect(Policy.press(&main, conversation: .pushToTalk) == [.stopMainSpeech, .meetingKey(down: true)])
    }

    @Test func aSecondPressWithoutAReleaseKeepsTheFirstRoute() {
        var state = Policy.State()
        _ = Policy.press(&state, conversation: .pushToTalk)
        #expect(Policy.press(&state, conversation: .none).isEmpty)
        #expect(Policy.release(&state) == [.meetingKey(down: false)])
    }

    @Test func aResetReleasesTheMeetingsSideAndTheNextPressIsRoutedAfresh() {
        // The shortcut changed (or its recording in Settings started) while the key was down in the meeting.
        var meeting = Policy.State()
        _ = Policy.press(&meeting, conversation: .pushToTalk)
        #expect(Policy.reset(&meeting) == [.meetingKey(down: false)])
        #expect(Policy.press(&meeting, conversation: .none) == [.main])

        var waiting = Policy.State()
        _ = Policy.press(&waiting, conversation: .handsFree)
        #expect(Policy.reset(&waiting) == [.holdMeetingListening(false)])
        #expect(!waiting.isHeld)
    }
}
