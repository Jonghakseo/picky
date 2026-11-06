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

enum PickyMeetingActionRowKind: Equatable {
    case draft
    case pickle
    case mine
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
    /// Checked off with no Pickle: the user marked it done, whatever its kind.
    case doneWithoutPickle
    /// Back to open because the Pickle could not be created.
    case failed(reason: String)
    /// Back to open because the Pickle that held it was deleted.
    case pickleDeleted
}

struct PickyMeetingActionRow: Identifiable, Equatable {
    let number: Int
    let title: String
    let kind: PickyMeetingActionRowKind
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
    /// A quiet word (no background): a draft, the user's own, a Pickle being created, done without a Pickle.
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

    static func isFinished(_ row: PickyMeetingActionRow) -> Bool {
        switch row.state {
        case .done, .doneWithoutPickle: true
        default: false
        }
    }

    static func trailing(_ row: PickyMeetingActionRow) -> PickyMeetingActionTrailing {
        switch row.state {
        case .open, .pickleDeleted:
            switch row.kind {
            case .draft: .tag(title: PickyMeetingCopy("meeting.action.chip.draft"), symbol: "envelope")
            case .mine: .tag(title: PickyMeetingCopy("meeting.action.chip.mine"), symbol: "person")
            case .pickle: .none
            }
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
/// The user's own actions are never handed off (the Host does not take them), and a Pickle that is working or finished already has
/// its action.
enum PickyMeetingHandoffSelectionPolicy {
    static func isHandable(_ row: PickyMeetingActionRow) -> Bool {
        switch row.state {
        case .open, .failed, .pickleDeleted: row.kind != .mine
        case .handing, .running, .done, .doneWithoutPickle: false
        }
    }

    /// The header's button shows only when something can be handed off, and it counts nothing (no "0개 선택").
    static func offersHandoff(_ rows: [PickyMeetingActionRow]) -> Bool {
        rows.contains { isHandable($0) }
    }

    /// Today's default: every action that can be handed off starts checked.
    static func defaultChecked(_ rows: [PickyMeetingActionRow]) -> Set<Int> {
        Set(rows.filter { isHandable($0) }.map(\.number))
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

    init(savedMinutes: Int, transcriber: PickyMeetingFinalTranscriber, stage: Stage, groqStartedAt: Date? = nil) {
        self.savedMinutes = savedMinutes
        self.transcriber = transcriber
        self.stage = stage
        self.groqStartedAt = groqStartedAt
    }
}

/// Groq's share ran out partway: the first part is done, the rest resumes at `resumeAt`.
struct PickyMeetingGroqWaitProgress: Equatable {
    var savedMinutes: Int
    var doneMinutes: Int
    var remainingMinutes: Int
    var resumeAt: Date
}

enum PickyMeetingCardPhase: Equatable {
    case live(PickyMeetingCardLive)
    /// Below macOS 26 there is no live transcript: the card shows the timer and the controls.
    case liveUnavailable(isPaused: Bool, health: PickyMeetingCardHealth)
    case summarizing(PickyMeetingSummarizingProgress)
    case groqBudgetWait(PickyMeetingGroqWaitProgress)
    case done(PickyMeetingCardDone)
}

struct PickyMeetingCardPresentation: Equatable {
    var meetingID: String
    var title: String
    var startedAt: Date?
    var endedAt: Date?
    var attendees: [String]
    /// The recording timer; live phases only.
    var elapsed: TimeInterval
    var phase: PickyMeetingCardPhase
}

/// The card's closures. Every one defaults to a no-op so a render fixture can leave them out.
struct PickyMeetingCardCallbacks {
    var onTogglePause: () -> Void = {}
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
    /// The done circle: sets the action done (true) or open again (false), whatever its kind.
    var onSetActionDone: (Int, Bool) -> Void = { _, _ in }
    var onOpenPickle: (Int) -> Void = { _ in }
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
        case .live, .liveUnavailable:
            if let start = presentation.startedAt {
                parts.append(.copy(PickyMeetingCopy("meeting.card.meta.started", .string(PickyMeetingTimeFormat.clock(start)))))
            }
            if !attendees.isEmpty { parts.append(.verbatim(attendees)) }
            parts.append(.copy(PickyMeetingCopy("meeting.card.meta.sources")))
        case .summarizing(let progress):
            parts.append(contentsOf: rangeParts(presentation))
            parts.append(.copy(PickyMeetingCopy("meeting.card.meta.recorded", .count(progress.savedMinutes))))
        case .groqBudgetWait(let progress):
            parts.append(contentsOf: rangeParts(presentation))
            parts.append(.copy(PickyMeetingCopy("meeting.card.meta.recorded", .count(progress.savedMinutes))))
        case .done(let done):
            parts.append(contentsOf: rangeParts(presentation))
            if !attendees.isEmpty { parts.append(.verbatim(attendees)) }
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

    /// Candidates across the whole transcript, not only the visible lines: the ones under a line and the ones listed apart.
    static func candidateCount(_ live: PickyMeetingCardLive) -> Int {
        live.lines.reduce(0) { $0 + $1.actionCandidates.count } + live.strayCandidates.count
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
    static func composerConfirmation(for phase: PickyMeetingCardPhase) -> PickyMeetingCopy? {
        switch phase {
        case .live, .liveUnavailable: PickyMeetingCopy("meeting.card.composer.memo.done")
        case .done: PickyMeetingCopy("meeting.card.composer.ask.done")
        case .summarizing, .groqBudgetWait: nil
        }
    }

    static func composerPlaceholder(for phase: PickyMeetingCardPhase) -> PickyMeetingCopy? {
        switch phase {
        case .live, .liveUnavailable: PickyMeetingCopy("meeting.card.composer.memo")
        case .done: PickyMeetingCopy("meeting.card.composer.ask")
        case .summarizing, .groqBudgetWait: nil
        }
    }
}
