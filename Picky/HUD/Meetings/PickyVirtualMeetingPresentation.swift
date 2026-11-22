//
//  PickyVirtualMeetingPresentation.swift
//  Picky
//
//  What the dock row and the meeting card show for a virtual meeting (가상 회의: a spoken 1:1 conversation with Picky wearing a
//  persona, docs/virtual-meeting-plan.md), and the pure policies both read: whose turn it is, whether the microphone is open, and
//  the copy of the card's status line and banners. The integration (`PickyMeetingPresentationBuilder`) fills these from the meeting
//  summary and the conversation engine's live state; nothing here reads the store or the wire models.
//
//  Colors follow the microphone (design: .agents/skills/picky-swift-ui-mockup/references/virtual-meeting/README.md): red while it is
//  open (all along in hands-free, only while the key is held in push to talk), gray while it is closed, caution when the conversation
//  paused by itself.
//

import Foundation

/// How the user speaks in a virtual meeting.
enum PickyVirtualMeetingMode: Equatable {
    /// The voice shortcut opens the microphone while it is held.
    case pushToTalk
    /// The microphone stays open; the end of a sentence is found by silence.
    case handsFree
}

/// Where the conversation is: whose turn it is, or that it is paused.
enum PickyVirtualMeetingFloor: Equatable {
    /// The Host started the conversation and the engine is still getting ready (the first hands-free talk downloads the speech model
    /// first). The microphone is still closed.
    case preparing
    /// The microphone is open and the user may speak (hands-free between turns, or push to talk while the key is held).
    case listening
    /// The other side's voice is playing.
    case speaking
    /// The user finished a sentence and the other side's answer has not started playing yet.
    case thinking
    /// Push to talk between turns: the microphone is closed until the voice shortcut is held.
    case waitingForKey
    /// Paused: by the user, or by itself after five minutes in which nobody spoke (`bySilence`, hands-free only).
    case paused(bySilence: Bool)

    var isPaused: Bool {
        if case .paused = self { true } else { false }
    }
}

enum PickyVirtualMeetingPolicy {
    /// Whether the microphone is open: the row and the card are red exactly then. Listening always has it open and waiting for the key
    /// never does; while the other side thinks or speaks it stays open only in hands-free, where cutting in by voice stops the answer.
    static func isMicOpen(floor: PickyVirtualMeetingFloor, mode: PickyVirtualMeetingMode) -> Bool {
        switch floor {
        case .listening: true
        case .preparing, .waitingForKey, .paused: false
        case .speaking, .thinking: mode == .handsFree
        }
    }

    /// The glyph for the floor, shared by the dock row, the horizontal dock's cell, the card's header, and its status line.
    static func symbol(for floor: PickyVirtualMeetingFloor) -> String {
        switch floor {
        case .preparing: "clock"
        case .listening: "mic.fill"
        case .speaking: "waveform"
        case .thinking: "ellipsis"
        case .waitingForKey: "mic"
        case .paused: "pause.fill"
        }
    }

    /// "핸즈프리" or "눌러서 말하기", for the card's header.
    static func modeTitle(_ mode: PickyVirtualMeetingMode) -> PickyMeetingCopy {
        switch mode {
        case .pushToTalk: PickyMeetingCopy("meeting.virtual.mode.pushToTalk")
        case .handsFree: PickyMeetingCopy("meeting.virtual.mode.handsFree")
        }
    }
}

// MARK: - Card

/// The live card of a virtual meeting (the card's `.conversation` phase).
struct PickyMeetingCardConversation: Equatable {
    /// The other side's name: the persona's, or "Picky" when none was chosen. Labels its lines and leads the header's second line.
    var personaName: String
    var mode: PickyVirtualMeetingMode
    var floor: PickyVirtualMeetingFloor
    /// The conversation so far, oldest first; `.them` lines are the persona's. A line still being transcribed is not final. The card
    /// shows the newest few (`PickyMeetingCardPolicy.visibleLines`).
    var lines: [PickyMeetingCardLine]
    /// Materials (links) still being read when the conversation started: the card says how many until they are in.
    var materialsReading: Int = 0
    /// The user did not hear the last answer: it failed (the Host sent `error` for the turn), or it came and no voice could speak it.
    /// The status line says which and asks the user to say it again.
    var failure: PickyMeetingCardConversationFailure?
}

/// Why the user did not hear the last answer.
enum PickyMeetingCardConversationFailure: Equatable {
    /// No answer came back.
    case reply
    /// The answer came, and no voice could play it.
    case voice
}

/// What a finished virtual meeting adds to the done card.
struct PickyMeetingCardVirtualDone: Equatable {
    var personaName: String
    /// The conversation's length without its pauses, for the header ("악마의 대변인 · 18분").
    var minutes: Int
    /// The notes' feedback (markdown), shown between the summary and the actions. Nil or blank hides the section.
    var feedbackMarkdown: String?
    /// False when the conversation ended with nothing from the user, so no notes were written: the card says so instead.
    var hasNotes = true
    /// "이어서 대화" was pressed and the Host has not answered yet: the button waits and takes no second press.
    var isContinuing = false
}

/// One line of the conversation card that sits under the lines: what the card says about the floor.
struct PickyVirtualMeetingStatus: Equatable {
    let symbol: String
    let copy: PickyMeetingCopy
    /// A failed answer: drawn in the caution color.
    let isWarning: Bool
}

/// A notice at the top of the conversation card.
struct PickyVirtualMeetingBanner: Equatable {
    enum Tone: Equatable {
        /// Information: materials are being read.
        case accent
        /// The conversation stopped by itself.
        case caution
    }

    let symbol: String
    let copy: PickyMeetingCopy
    let tone: Tone
}

extension PickyVirtualMeetingPolicy {
    /// The status line under the conversation. An answer the user did not hear takes the line until the user speaks again (the
    /// integration clears `failure` with the next turn); a pause says how to go on.
    static func status(_ conversation: PickyMeetingCardConversation) -> PickyVirtualMeetingStatus {
        let floor = conversation.floor
        if let failure = conversation.failure, !floor.isPaused {
            let key = switch failure {
            case .reply: "meeting.virtual.failure.reply"
            case .voice: "meeting.virtual.failure.voice"
            }
            return PickyVirtualMeetingStatus(symbol: "exclamationmark.triangle.fill", copy: PickyMeetingCopy(key), isWarning: true)
        }
        let key: String = switch floor {
        case .preparing: "meeting.virtual.status.preparing"
        case .listening: "meeting.virtual.status.listening"
        case .speaking: conversation.mode == .handsFree ? "meeting.virtual.status.speaking.handsFree" : "meeting.virtual.status.speaking.pushToTalk"
        case .thinking: "meeting.virtual.status.thinking"
        case .waitingForKey: "meeting.virtual.status.waitingForKey"
        case .paused: "meeting.virtual.status.paused"
        }
        return PickyVirtualMeetingStatus(symbol: symbol(for: floor), copy: PickyMeetingCopy(key), isWarning: false)
    }

    /// The notices above the conversation, in order: materials still being read, then a pause the conversation made by itself.
    static func banners(_ conversation: PickyMeetingCardConversation) -> [PickyVirtualMeetingBanner] {
        var banners: [PickyVirtualMeetingBanner] = []
        if conversation.materialsReading > 0 {
            banners.append(PickyVirtualMeetingBanner(
                symbol: "doc.text.magnifyingglass",
                copy: PickyMeetingCopy("meeting.virtual.banner.materials", .count(conversation.materialsReading)), tone: .accent))
        }
        if conversation.floor == .paused(bySilence: true) {
            banners.append(PickyVirtualMeetingBanner(
                symbol: "pause.circle.fill", copy: PickyMeetingCopy("meeting.virtual.banner.silence"), tone: .caution))
        }
        return banners
    }

    /// The line beside the done card's "이어서 대화": going on writes the notes again, or writes them at all when there were none.
    static func continueNote(_ virtual: PickyMeetingCardVirtualDone) -> PickyMeetingCopy {
        PickyMeetingCopy(virtual.hasNotes ? "meeting.virtual.card.continue.note" : "meeting.virtual.card.continue.note.first")
    }

    /// The feedback section shows only when the notes have some.
    static func feedback(_ virtual: PickyMeetingCardVirtualDone?) -> String? {
        guard let text = virtual?.feedbackMarkdown?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }
}

/// One of the conversation card's buttons.
struct PickyVirtualMeetingCardControl: Equatable {
    enum Action: Equatable {
        /// `PickyMeetingCardCallbacks.onTogglePause`: pause a running conversation, or go on with a paused one.
        case togglePause
        /// `PickyMeetingCardCallbacks.onStop`: end the conversation.
        case stop
    }

    let action: Action
    let title: PickyMeetingCopy
    let symbol: String
    let role: PickyMeetingCardButton.Role
}

extension PickyVirtualMeetingPolicy {
    /// The card's buttons, left to right. While it runs: "잠시 멈추기" and the red "대화 끝내기", as a recording's card has them. Once
    /// paused, going on is the answer the card waits for, so "이어서 대화" is the primary one and ending turns neutral.
    static func controls(floor: PickyVirtualMeetingFloor) -> [PickyVirtualMeetingCardControl] {
        if floor.isPaused {
            return [
                PickyVirtualMeetingCardControl(action: .stop, title: PickyMeetingCopy("meeting.virtual.end"), symbol: "stop.fill", role: .secondary),
                PickyVirtualMeetingCardControl(action: .togglePause, title: PickyMeetingCopy("meeting.virtual.resume"), symbol: "play.fill", role: .primary),
            ]
        }
        return [
            PickyVirtualMeetingCardControl(action: .togglePause, title: PickyMeetingCopy("meeting.virtual.pause"), symbol: "pause.fill", role: .secondary),
            PickyVirtualMeetingCardControl(action: .stop, title: PickyMeetingCopy("meeting.virtual.end"), symbol: "stop.fill", role: .destructive),
        ]
    }
}
