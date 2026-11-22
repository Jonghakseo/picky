//
//  PickyMeetingCardPresentation.swift
//  Picky
//
//  What the meeting card and the handoff sheet draw, and the pure policies that turn a
//  state into their copy, steps, chips, and button titles. The views in this folder only
//  render these values and call closures; the app integration builds them from the
//  meeting store and the capture and transcription engines.
//

import Foundation

// MARK: - Actions

/// Who does the action, as its row names it.
enum PickyMeetingActionRowOwner: Equatable {
    case me
    /// Someone else; nil when the notes do not know the name.
    case other(name: String?)
    case unknown
}

/// One action's state as its row shows it. The Host keeps `open` with a `reason` for a failed handoff and for a deleted
/// Pickle; the integration tells those two apart.
enum PickyMeetingActionState: Equatable {
    case open
    /// The Host claimed the action and is creating its Pickle.
    case handing
    case running(pickleTitle: String?)
    /// A Pickle finished it. The title is nil when the dock no longer knows that Pickle.
    case done(pickleTitle: String?)
    /// Checked off with no Pickle: the user marked it done, whoever it belonged to.
    case doneWithoutPickle
    /// Back to open because the Pickle could not be created.
    case failed(reason: String)
    /// Back to open because the Pickle that held it was deleted.
    case pickleDeleted
}

struct PickyMeetingActionRow: Identifiable, Equatable {
    let number: Int
    let title: String
    let owner: PickyMeetingActionRowOwner
    let state: PickyMeetingActionState
    /// Where in the recording the promise was made.
    let evidenceMs: Int?
    let quote: String?

    var id: Int { number }
}

/// What an action's row shows on the left: the circle that ends or reopens it, a ring while a Pickle works, or the caution mark of
/// a failed hand-off.
enum PickyMeetingActionLeading: Equatable {
    /// The done circle; pressing it sets the action done (`isDone` false) or open again (`isDone` true).
    case toggle(isDone: Bool)
    /// `isFaint` while the Host is still creating the Pickle.
    case progress(isFaint: Bool)
    case attention
}

/// What an action's row says on the right: only where the action stands.
enum PickyMeetingActionTrailing: Equatable {
    case none
    /// A quiet word (no background): who does it, a Pickle being created, done without a Pickle.
    case tag(title: PickyMeetingCopy, symbol: String?)
    /// "진행 중 ↗" and "끝남 ↗": goes to the Pickle. Its name, when known, is the help text.
    case pickleLink(title: PickyMeetingCopy, pickleTitle: String?, isFinished: Bool)
    /// "다시 맡기기" on a failed hand-off.
    case retry
}

/// The line under an action's quote that says why it went back to open.
struct PickyMeetingActionReasonLine: Equatable {
    enum Tone: Equatable {
        /// The hand-off failed: needs attention.
        case warning
        /// Nothing went wrong (the Pickle was deleted): a gray note.
        case note
    }

    let copy: PickyMeetingCopy
    let tone: Tone
    /// The Host's own sentence for a reason the app does not know, for the help text.
    let detail: String?
}

/// One action's row as the meeting card and the Hub both draw it (rule 0-7 of design/proposals/meeting-ux-2026-11.md): which
/// glyph leads, what stands on the right, and which line explains a return to open. Both surfaces ask this policy, so they cannot
/// drift apart.
enum PickyMeetingActionRowPolicy {
    /// "04:12" for an action with a place in the recording.
    static func timeLabel(_ row: PickyMeetingActionRow) -> String? {
        row.evidenceMs.map { PickyMeetingTimeFormat.elapsed(TimeInterval($0) / 1000) }
    }

    static func reason(_ row: PickyMeetingActionRow) -> PickyMeetingActionReasonLine? {
        switch row.state {
        case .failed(let reason):
            let known = PickyMeetingFailureCopy.actionReason(reason)
            return PickyMeetingActionReasonLine(copy: known.copy, tone: .warning, detail: known.detail)
        case .pickleDeleted:
            return PickyMeetingActionReasonLine(copy: PickyMeetingCopy("meeting.action.reason.pickleDeleted"), tone: .note, detail: nil)
        default:
            return nil
        }
    }

    static func leading(_ row: PickyMeetingActionRow) -> PickyMeetingActionLeading {
        switch row.state {
        case .open, .pickleDeleted: .toggle(isDone: false)
        case .done, .doneWithoutPickle: .toggle(isDone: true)
        case .handing: .progress(isFaint: true)
        case .running: .progress(isFaint: false)
        case .failed: .attention
        }
    }

    /// Whether the row offers 할 일 삭제. One a Pickle has, or is about to get, stays in the list until that ends (the Host refuses it).
    static func canRemove(_ row: PickyMeetingActionRow) -> Bool {
        switch row.state {
        case .handing, .running: false
        case .open, .done, .doneWithoutPickle, .failed, .pickleDeleted: true
        }
    }

    static func isFinished(_ row: PickyMeetingActionRow) -> Bool {
        switch row.state {
        case .done, .doneWithoutPickle: true
        default: false
        }
    }

    static func trailing(_ row: PickyMeetingActionRow) -> PickyMeetingActionTrailing {
        switch row.state {
        case .open, .pickleDeleted:
            ownerTag(row.owner).map { .tag(title: $0, symbol: "person") } ?? .none
        case .handing:
            .tag(title: PickyMeetingCopy("meeting.action.chip.handing"), symbol: nil)
        case .running(let name):
            .pickleLink(title: PickyMeetingCopy("meeting.action.chip.running"), pickleTitle: name, isFinished: false)
        case .done(let name):
            .pickleLink(title: PickyMeetingCopy("meeting.action.chip.done"), pickleTitle: name, isFinished: true)
        case .doneWithoutPickle:
            .tag(title: PickyMeetingCopy("meeting.action.chip.doneMine"), symbol: nil)
        case .failed:
            .retry
        }
    }

    /// Who does the action, for the tag on an open row and in the hand-off confirmation: 나, the person's name, or 다른 사람. Nil when
    /// nobody is certain. A long name is cut so the tag never pushes the title aside.
    static func ownerTag(_ owner: PickyMeetingActionRowOwner) -> PickyMeetingCopy? {
        switch owner {
        case .me:
            return PickyMeetingCopy("meeting.action.owner.me")
        case .other(let name):
            guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return PickyMeetingCopy("meeting.action.owner.someone") }
            let shown = name.count > ownerNameLimit ? String(name.prefix(ownerNameLimit - 1)) + "…" : name
            return PickyMeetingCopy("meeting.action.owner.named", .string(shown))
        case .unknown:
            return nil
        }
    }

    static let ownerNameLimit = 20

    /// Whether the dock still knows the Pickle: a finished one that was deleted has nowhere to go. A running one always does.
    static func dockKnowsPickle(_ row: PickyMeetingActionRow) -> Bool {
        switch row.state {
        case .running: true
        case .done(let name): name != nil
        default: false
        }
    }
}

/// Which actions "피클에 맡기기…" can take. The Host keeps a failed hand-off and a deleted Pickle as `open`, so they can go again.
/// A Pickle that is working or finished already has its action. Someone else's action can go too (the Pickle helps follow it up),
/// but it does not start checked.
enum PickyMeetingHandoffSelectionPolicy {
    static func isHandable(_ row: PickyMeetingActionRow) -> Bool {
        switch row.state {
        case .open, .failed, .pickleDeleted: true
        case .handing, .running, .done, .doneWithoutPickle: false
        }
    }

    /// The header's button shows only when something can be handed off, and it counts nothing (no "0개 선택").
    static func offersHandoff(_ rows: [PickyMeetingActionRow]) -> Bool {
        rows.contains { isHandable($0) }
    }

    /// The default: every action that can be handed off starts checked, except someone else's.
    static func defaultChecked(_ rows: [PickyMeetingActionRow]) -> Set<Int> {
        Set(rows.filter { isHandable($0) && !isSomeoneElses($0.owner) }.map(\.number))
    }

    private static func isSomeoneElses(_ owner: PickyMeetingActionRowOwner) -> Bool {
        if case .other = owner { return true }
        return false
    }

    /// "다시 맡기기": only that action starts checked. Anything that cannot be handed off is not checked.
    static func checked(only number: Int, in rows: [PickyMeetingActionRow]) -> Set<Int> {
        Set(rows.filter { $0.number == number && isHandable($0) }.map(\.number))
    }
}

// MARK: - Card

enum PickyMeetingCardSpeaker: Equatable {
    case me
    case them
}

struct PickyMeetingCardLine: Identifiable, Equatable {
    let id: String
    /// Nil when the transcript has no speaker (the second track is silent, or the source is one file).
    let speaker: PickyMeetingCardSpeaker?
    let text: String
    /// Apple still revises a line until it is final.
    let isFinal: Bool
    /// "마야 님에게 가격표 메일": the possible actions the Host found near this line, each shown as a chip under it.
    let actionCandidates: [String]

    init(id: String, speaker: PickyMeetingCardSpeaker?, text: String, isFinal: Bool, actionCandidates: [String] = []) {
        self.id = id
        self.speaker = speaker
        self.text = text
        self.isFinal = isFinal
        self.actionCandidates = actionCandidates
    }

    init(id: String, speaker: PickyMeetingCardSpeaker?, text: String, isFinal: Bool, actionCandidate: String?) {
        self.init(id: id, speaker: speaker, text: text, isFinal: isFinal, actionCandidates: actionCandidate.map { [$0] } ?? [])
    }
}

enum PickyMeetingCardHealth: Equatable {
    case listening
    /// Sound arrives but Apple wrote nothing for a while.
    case stalled
    /// Neither track has sound.
    case silent
}

struct PickyMeetingCardLive: Equatable {
    var lines: [PickyMeetingCardLine]
    var isPaused: Bool
    var health: PickyMeetingCardHealth
    /// Candidates whose line scrolled off the card: a short list under the lines.
    var strayCandidates: [String] = []
}

struct PickyMeetingCardDone: Equatable {
    var summaryMarkdown: String
    var actions: [PickyMeetingActionRow]
    /// Set for a virtual meeting: the header names the persona and the length, the feedback sits between the summary and the actions,
    /// and a row offers "이어서 대화".
    var virtual: PickyMeetingCardVirtualDone? = nil
}

enum PickyMeetingFinalTranscriber: Equatable {
    case apple
    case groq
}

/// The saved recording and where final transcription stands, for "정리하는 중".
struct PickyMeetingSummarizingProgress: Equatable {
    enum Stage: Equatable {
        case transcribing
        case summarizing
    }

    var savedMinutes: Int
    var transcriber: PickyMeetingFinalTranscriber
    var stage: Stage
    /// When the Groq transcription that is running was handed to the transcriber (the Host's run `createdAt`); nil while it is not
    /// known, and for Apple's. The card offers "기다리지 않고 바로 정리" only once this is 30 seconds old.
    var groqStartedAt: Date?
    /// A virtual meeting: its transcript was written while it talked, so there is no transcription step.
    var hasTranscriptAlready: Bool

    init(savedMinutes: Int, transcriber: PickyMeetingFinalTranscriber, stage: Stage, groqStartedAt: Date? = nil, hasTranscriptAlready: Bool = false) {
        self.savedMinutes = savedMinutes
        self.transcriber = transcriber
        self.stage = stage
        self.groqStartedAt = groqStartedAt
        self.hasTranscriptAlready = hasTranscriptAlready
    }
}

/// Groq's share ran out partway: the first part is done, the rest resumes at `resumeAt`.
struct PickyMeetingGroqWaitProgress: Equatable {
    var savedMinutes: Int
    var doneMinutes: Int
    var remainingMinutes: Int
    var resumeAt: Date
}

/// A planned meeting that has not started: what its card shows before the recording (B-U3).
struct PickyMeetingCardUpcoming: Equatable {
    var startsAt: Date
    /// Whole minutes until the start, rounded up; 0 once it is time.
    var minutes: Int
    /// Where the briefing stands: the card offers to prepare it, shows it being prepared or failed, or shows it.
    var briefing: PickyMeetingBriefingStatus
    /// The briefing's first lines, once the mailbox has loaded its body; nil until then (a ready briefing offers only "브리핑 열기").
    var briefingPreview: String? = nil
    /// Inside the record window (`PickyMeetingRecordWindow`): "기록 시작" shows. Outside it a switch shows instead.
    var canRecordNow: Bool
    var autoRecord: Bool
}

/// The Host offers to end this recording and record the next meeting, whose time came.
struct PickyMeetingCardHandover: Equatable {
    var nextMeetingID: String
    var nextTitle: String
}

enum PickyMeetingCardPhase: Equatable {
    case upcoming(PickyMeetingCardUpcoming)
    /// A call Picky noticed, before the user answers whether to record it. It has no meeting yet.
    case detectedCall
    case live(PickyMeetingCardLive)
    /// Below macOS 26 there is no live transcript: the card shows the timer and the controls.
    case liveUnavailable(isPaused: Bool, health: PickyMeetingCardHealth)
    case summarizing(PickyMeetingSummarizingProgress)
    case groqBudgetWait(PickyMeetingGroqWaitProgress)
    case done(PickyMeetingCardDone)
    /// A virtual meeting while it records or is paused: the conversation, whose turn it is, and the field to type a sentence.
    case conversation(PickyMeetingCardConversation)
}

struct PickyMeetingCardPresentation: Equatable {
    var meetingID: String
    var title: String
    var startedAt: Date?
    var endedAt: Date?
    var attendees: [String]
    /// The recording timer; live phases and the conversation only.
    var elapsed: TimeInterval
    var phase: PickyMeetingCardPhase
    /// Live phases only: the next meeting's time came, and the card asks whether to switch to it.
    var handover: PickyMeetingCardHandover?

    init(
        meetingID: String, title: String, startedAt: Date?, endedAt: Date?, attendees: [String], elapsed: TimeInterval,
        phase: PickyMeetingCardPhase, handover: PickyMeetingCardHandover? = nil
    ) {
        self.meetingID = meetingID
        self.title = title
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.attendees = attendees
        self.elapsed = elapsed
        self.phase = phase
        self.handover = handover
    }
}

/// The card's closures. Every one defaults to a no-op so a render fixture can leave them out.
struct PickyMeetingCardCallbacks {
    /// Pause or resume the recording; on a virtual meeting, "잠시 멈추기" and "이어서 대화".
    var onTogglePause: () -> Void = {}
    /// End the recording; on a virtual meeting, "대화 끝내기".
    var onStop: () -> Void = {}
    /// A note typed while recording. Nil hides the field.
    var onSubmitMemo: ((String) -> Void)?
    /// A question about the finished meeting. Nil hides the field.
    var onAsk: ((String) -> Void)?
    var onOpenMeetingPage: () -> Void = {}
    /// Skip the Groq transcription that is running and transcribe the whole recording with Apple.
    var onFinishWithApple: () -> Void = {}
    /// Groq's share ran out partway: keep what it did and transcribe only the rest with Apple.
    var onFinishRestWithApple: () -> Void = {}
    /// "피클에 맡기기…": opens the confirmation, where the user picks what goes.
    var onHandOff: () -> Void = {}
    /// "다시 맡기기" on a failed action: the same confirmation with only that action checked.
    var onRetryAction: (Int) -> Void = { _ in }
    /// The done circle: sets the action done (true) or open again (false), whoever it belongs to.
    var onSetActionDone: (Int, Bool) -> Void = { _, _ in }
    /// The row's delete button: the action leaves the list for good.
    var onRemoveAction: (Int) -> Void = { _ in }
    var onOpenPickle: (Int) -> Void = { _ in }
    /// "기록 시작" on a planned meeting's card or a detected call's: the card becomes the live card.
    var onStartRecording: () -> Void = {}
    /// "기록 안 함": the dock row and the card go away, and a planned meeting's auto-record is turned off.
    var onDeclineRecording: () -> Void = {}
    /// The planned meeting's "시작하면 바로 기록" switch.
    var onSetAutoRecord: (Bool) -> Void = { _ in }
    var onOpenBriefing: () -> Void = {}
    /// "브리핑 준비" and "다시 준비": the Host writes the briefing now.
    var onPrepareBriefing: () -> Void = {}
    /// "계속 기록" and "다음 회의 기록" on the next-meeting banner, with that meeting's id.
    var onKeepRecording: (String) -> Void = { _ in }
    var onSwitchRecording: (String) -> Void = { _ in }
    /// A sentence typed into a virtual meeting's conversation: it counts as the user's turn, and the other side answers aloud. Nil hides
    /// the field.
    var onSubmitTyped: ((String) -> Void)?
    /// "이어서 대화" on a finished virtual meeting's card (`continueVirtualMeeting`).
    var onContinueConversation: () -> Void = {}
}

/// "기다리지 않고 바로 정리": the button that stops waiting for Groq and has this Mac transcribe, and the line beside it that says
/// what it will do. `appearsAt` is nil when it shows at once.
struct PickyMeetingShortcut: Equatable {
    let title: PickyMeetingCopy
    let detail: PickyMeetingCopy
    let appearsAt: Date?

    func isVisible(at now: Date) -> Bool { appearsAt.map { now >= $0 } ?? true }
}

struct PickyMeetingStep: Equatable {
    enum State: Equatable {
        case done
        case running
        case paused
        case waiting
    }

    let state: State
    let title: PickyMeetingCopy
    let detail: PickyMeetingCopy?
}

enum PickyMeetingCardPolicy {
    // MARK: Header

    enum MetaPart: Equatable {
        case verbatim(String)
        case copy(PickyMeetingCopy)

        var text: String {
            switch self {
            case .verbatim(let text): text
            case .copy(let copy): copy.text
            }
        }
    }

    /// The header's second line, as parts joined with " · ".
    static func metaParts(_ presentation: PickyMeetingCardPresentation) -> [MetaPart] {
        var parts: [MetaPart] = []
        let attendees = presentation.attendees.joined(separator: ", ")
        switch presentation.phase {
        case .upcoming(let upcoming):
            let clock = PickyMeetingTimeFormat.clock(upcoming.startsAt)
            // Once it is time there is no countdown to show: "오후 1:00 시작".
            parts.append(.copy(upcoming.minutes > 0
                ? PickyMeetingCopy("meeting.card.upcoming.meta", .string(clock), .count(upcoming.minutes))
                : PickyMeetingCopy("meeting.card.meta.started", .string(clock))))
            if !attendees.isEmpty { parts.append(.verbatim(attendees)) }
        case .detectedCall:
            parts.append(.copy(PickyMeetingCopy("meeting.card.call.meta")))
        case .live, .liveUnavailable:
            if let start = presentation.startedAt {
                parts.append(.copy(PickyMeetingCopy("meeting.card.meta.started", .string(PickyMeetingTimeFormat.clock(start)))))
            }
            if !attendees.isEmpty { parts.append(.verbatim(attendees)) }
        case .summarizing(let progress):
            parts.append(contentsOf: rangeParts(presentation))
            parts.append(.copy(PickyMeetingCopy("meeting.card.meta.recorded", .count(progress.savedMinutes))))
        case .groqBudgetWait(let progress):
            parts.append(contentsOf: rangeParts(presentation))
            parts.append(.copy(PickyMeetingCopy("meeting.card.meta.recorded", .count(progress.savedMinutes))))
        case .done(let done):
            if let virtual = done.virtual {
                // A conversation has no attendees and its clock range would count the pauses: who it was with, and how long it ran.
                parts.append(.verbatim(virtual.personaName))
                parts.append(.copy(PickyMeetingCopy("meeting.virtual.card.minutes", .count(virtual.minutes))))
            } else {
                parts.append(contentsOf: rangeParts(presentation))
                if !attendees.isEmpty { parts.append(.verbatim(attendees)) }
            }
        case .conversation(let conversation):
            parts.append(.verbatim(conversation.personaName))
            parts.append(.copy(PickyVirtualMeetingPolicy.modeTitle(conversation.mode)))
        }
        return parts
    }

    static func metaLine(_ presentation: PickyMeetingCardPresentation) -> String {
        metaParts(presentation).map(\.text).joined(separator: " · ")
    }

    private static func rangeParts(_ presentation: PickyMeetingCardPresentation) -> [MetaPart] {
        guard let start = presentation.startedAt else { return [] }
        return [.verbatim(PickyMeetingTimeFormat.range(from: start, to: presentation.endedAt))]
    }

    // MARK: Live

    static let visibleLiveLineLimit = 5

    /// The newest lines: the card shows the tail of the transcript, not a scrolling log.
    static func visibleLines(_ lines: [PickyMeetingCardLine]) -> [PickyMeetingCardLine] {
        Array(lines.suffix(visibleLiveLineLimit))
    }

    static func healthNotice(_ health: PickyMeetingCardHealth) -> PickyMeetingCopy? {
        switch health {
        case .listening: nil
        case .stalled: PickyMeetingCopy("meeting.card.health.stalled")
        case .silent: PickyMeetingCopy("meeting.card.health.silent")
        }
    }

    static func pauseButtonTitle(isPaused: Bool) -> PickyMeetingCopy {
        PickyMeetingCopy(isPaused ? "meeting.card.resume" : "meeting.card.pause")
    }

    // MARK: Steps

    static func steps(for progress: PickyMeetingSummarizingProgress) -> [PickyMeetingStep] {
        if progress.hasTranscriptAlready {
            return [savedStep, PickyMeetingStep(state: .running, title: PickyMeetingCopy("meeting.card.step.summarize.running"), detail: nil)]
        }
        let transcribing = progress.stage == .transcribing
        let refineKey = progress.transcriber == .groq ? "meeting.card.step.groq" : "meeting.card.step.apple"
        return [
            savedStep,
            PickyMeetingStep(
                state: transcribing ? .running : .done,
                title: PickyMeetingCopy(refineKey + (transcribing ? ".running" : ".done")),
                detail: nil),
            PickyMeetingStep(
                state: transcribing ? .waiting : .running,
                title: PickyMeetingCopy(transcribing ? "meeting.card.step.summarize" : "meeting.card.step.summarize.running"),
                detail: nil),
        ]
    }

    /// Groq's share only lasts for part of a long recording; the rest waits for the next share.
    static func steps(for progress: PickyMeetingGroqWaitProgress) -> [PickyMeetingStep] {
        [
            savedStep,
            PickyMeetingStep(state: .done, title: PickyMeetingCopy("meeting.card.step.groq.partial", .count(progress.doneMinutes)), detail: nil),
            PickyMeetingStep(
                state: .paused,
                title: PickyMeetingCopy("meeting.card.step.groq.waiting", .count(progress.remainingMinutes), .string(PickyMeetingTimeFormat.clock(progress.resumeAt))),
                detail: PickyMeetingCopy("meeting.card.step.groq.waiting.detail")),
            PickyMeetingStep(state: .waiting, title: PickyMeetingCopy("meeting.card.step.summarize"), detail: nil),
        ]
    }

    /// How long a Groq transcription runs before the card offers to stop waiting for it.
    static let groqShortcutDelay: TimeInterval = 30

    /// Only a Groq transcription can be cut short for this Mac's, and only once it has run for `groqShortcutDelay`: most take
    /// seconds, and a button that appears at once would invite cutting short a transcription that is nearly done. Nil while the
    /// Host's start time for the run is not known.
    static func shortcut(for progress: PickyMeetingSummarizingProgress) -> PickyMeetingShortcut? {
        guard progress.transcriber == .groq, progress.stage == .transcribing, let started = progress.groqStartedAt else { return nil }
        return PickyMeetingShortcut(
            title: PickyMeetingCopy("meeting.card.shortcut.all"),
            detail: PickyMeetingCopy("meeting.card.shortcut.all.detail"),
            appearsAt: started.addingTimeInterval(groqShortcutDelay))
    }

    /// Groq's share is out: nothing is running, so the way around the wait shows at once.
    static func shortcut(for progress: PickyMeetingGroqWaitProgress) -> PickyMeetingShortcut {
        PickyMeetingShortcut(
            title: PickyMeetingCopy("meeting.card.shortcut.rest"),
            detail: PickyMeetingCopy("meeting.card.shortcut.rest.detail", .count(progress.remainingMinutes)),
            appearsAt: nil)
    }

    private static let savedStep = PickyMeetingStep(state: .done, title: PickyMeetingCopy("meeting.card.step.saved"), detail: nil)

    // MARK: Done

    static let handoffButtonTitle = PickyMeetingCopy("meeting.card.process")

    /// What the field says for a moment after a send: the memo is kept, or the question went to Picky.
    /// A typed sentence in a conversation needs no confirmation: it shows up as the user's line at once.
    static func composerConfirmation(for phase: PickyMeetingCardPhase) -> PickyMeetingCopy? {
        switch phase {
        case .live, .liveUnavailable: PickyMeetingCopy("meeting.card.composer.memo.done")
        case .done: PickyMeetingCopy("meeting.card.composer.ask.done")
        case .summarizing, .groqBudgetWait, .upcoming, .detectedCall, .conversation: nil
        }
    }

    /// A paused conversation hides its field: a typed sentence would start a turn nobody answers until it goes on. So does one still
    /// getting ready, whose engine takes no sentence yet.
    static func composerPlaceholder(for phase: PickyMeetingCardPhase) -> PickyMeetingCopy? {
        switch phase {
        case .live, .liveUnavailable: PickyMeetingCopy("meeting.card.composer.memo")
        case .done: PickyMeetingCopy("meeting.card.composer.ask")
        case .conversation(let conversation):
            conversation.floor.isPaused || conversation.floor == .preparing ? nil : PickyMeetingCopy("meeting.virtual.composer")
        case .summarizing, .groqBudgetWait, .upcoming, .detectedCall: nil
        }
    }

    // MARK: Before the recording

    /// What a planned meeting's card offers for recording: the start button inside the record window, the switch that records it by
    /// itself before it. Never both (the Hub's panel and the calendar follow the same rule).
    enum UpcomingRecordControl: Equatable {
        case start
        case autoRecordSwitch
    }

    static func recordControl(_ upcoming: PickyMeetingCardUpcoming) -> UpcomingRecordControl {
        upcoming.canRecordNow ? .start : .autoRecordSwitch
    }

    static let briefingPreviewLineLimit = 4

    /// The briefing's first four lines (blank ones do not count), or nil when there is nothing to show.
    static func briefingPreview(of body: String) -> String? {
        let lines = body.split(whereSeparator: \.isNewline).filter { !$0.allSatisfy(\.isWhitespace) }
        guard !lines.isEmpty else { return nil }
        return lines.prefix(briefingPreviewLineLimit).joined(separator: "\n")
    }
}
