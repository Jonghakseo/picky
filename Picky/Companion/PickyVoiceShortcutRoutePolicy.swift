//
//  PickyVoiceShortcutRoutePolicy.swift
//  Picky
//
//  Where one press of the voice shortcut goes while a virtual meeting may be running (docs/virtual-meeting-implementation.md 6.6).
//  A push-to-talk conversation takes the key: the press opens the meeting's microphone and the main Picky's voice state is not
//  touched. A hands-free conversation leaves the key to the main Picky as usual, and stops listening while it is held so the words
//  for the main Picky do not become a turn of the meeting. Without a running conversation nothing changes.
//
//  The main Picky stops speaking when a conversation starts and when a press goes to a push-to-talk one, so its voice does not talk
//  over the persona or over the user. Only the sound stops: its turn, its voice input, and its other state stay as they were.
//
//  The press decides: its release goes the same way even if the meeting paused or ended in between, so a key that went down in the
//  meeting never comes up in the main Picky's dictation, or the other way round. `CompanionManager.handleShortcutTransition` is the one
//  place that asks; the main Picky's voice machine stays the only writer of its own state.
//

import Foundation

nonisolated enum PickyVoiceShortcutRoutePolicy {
    /// The running conversation, as far as the shortcut cares.
    enum Conversation: Equatable, Sendable {
        /// None runs on this Mac, or it is paused.
        case none
        case pushToTalk
        case handsFree
    }

    enum Effect: Equatable, Sendable {
        /// The main Picky's voice input handles the transition, as it does without a meeting.
        case main
        /// The main Picky stops speaking; nothing else of it changes. Unlike a press that talks over it
        /// (`CompanionManager.interruptSpokenResponseForVoiceInput`), its turn is not cancelled and its voice input is not touched.
        case stopMainSpeech
        /// The meeting's push to talk: the key went down or up.
        case meetingKey(down: Bool)
        /// The hands-free meeting stops listening (true) while the main Picky hears the user, or listens again (false).
        case holdMeetingListening(Bool)
    }

    /// Where the press that is still down went.
    struct State: Equatable, Sendable {
        enum Route: Equatable, Sendable {
            case main
            case meeting
            case mainWhileMeetingWaits
        }

        fileprivate(set) var pressRoute: Route?

        init() {}

        /// The key is down (by this policy's account).
        var isHeld: Bool { pressRoute != nil }
    }

    /// The effects of a press, in the order to carry them out.
    static func press(_ state: inout State, conversation: Conversation) -> [Effect] {
        // A second press without a release (a hardware button that bounced) keeps the route of the first.
        if let route = state.pressRoute {
            return route == .meeting ? [] : [.main]
        }
        switch conversation {
        case .none:
            state.pressRoute = .main
            return [.main]
        case .pushToTalk:
            state.pressRoute = .meeting
            // The user takes the floor in the meeting: the main Picky's reply is not spoken over them.
            return [.stopMainSpeech, .meetingKey(down: true)]
        case .handsFree:
            state.pressRoute = .mainWhileMeetingWaits
            // The meeting stops listening before the main Picky opens its microphone.
            return [.holdMeetingListening(true), .main]
        }
    }

    /// The effects of the release, in the order to carry them out: they follow the press.
    static func release(_ state: inout State) -> [Effect] {
        let route = state.pressRoute
        state.pressRoute = nil
        switch route {
        case .meeting: return [.meetingKey(down: false)]
        // The main Picky closes its microphone before the meeting listens again.
        case .mainWhileMeetingWaits: return [.main, .holdMeetingListening(false)]
        case .main, nil: return [.main]
        }
    }
}

extension PickyVoiceShortcutRoutePolicy {
    /// The shortcut monitor lost track of the key (the shortcut changed, its recording in Settings started, the event tap was
    /// re-enabled): the press still down counts as released. Only the meeting's side comes back; the main Picky's side is reset by
    /// the shortcut arbiter, as before meetings.
    static func reset(_ state: inout State) -> [Effect] {
        let route = state.pressRoute
        state.pressRoute = nil
        switch route {
        case .meeting: return [.meetingKey(down: false)]
        case .mainWhileMeetingWaits: return [.holdMeetingListening(false)]
        case .main, nil: return []
        }
    }

    /// Carries out `effects` in order: the meeting's on `meeting`, the main Picky's through `main` and `stopMainSpeech`.
    @MainActor
    static func perform(
        _ effects: [Effect], meeting: (any PickyVirtualMeetingShortcutTarget)?, stopMainSpeech: () -> Void, main: () -> Void
    ) {
        for effect in effects {
            switch effect {
            case .main: main()
            case .stopMainSpeech: stopMainSpeech()
            case .meetingKey(let down): meeting?.conversationPushToTalk(down)
            case .holdMeetingListening(let held): meeting?.conversationHoldListening(held)
            }
        }
    }
}

/// The meeting side of the voice shortcut: the coordinator of the virtual meeting's conversation.
@MainActor
protocol PickyVirtualMeetingShortcutTarget: AnyObject {
    var shortcutConversation: PickyVoiceShortcutRoutePolicy.Conversation { get }
    /// Called when a conversation is about to start on this Mac: the main Picky stops speaking, as for `Effect.stopMainSpeech`.
    var onConversationStarts: (() -> Void)? { get set }
    func conversationPushToTalk(_ isDown: Bool)
    func conversationHoldListening(_ held: Bool)
}

extension PickyMeetingCoordinator: PickyVirtualMeetingShortcutTarget {}
