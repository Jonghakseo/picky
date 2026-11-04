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
    case done(pickleTitle: String?)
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

enum PickyMeetingActionChipStyle: Equatable {
    case neutral
    case accent
    case success
    case quiet
}

struct PickyMeetingActionChip: Equatable {
    let title: PickyMeetingCopy
    let symbol: String?
    let style: PickyMeetingActionChipStyle
    /// A chip that does something: it opens the Pickle or hands the action off again.
    let command: PickyMeetingActionChipCommand?
}

enum PickyMeetingActionChipCommand: Equatable {
    case openPickle
    case retry
}

enum PickyMeetingActionLeading: Equatable {
    case checkbox
    case progress
    case done
    case attention
}

enum PickyMeetingActionRowPolicy {
    /// "04:12" for an action with a place in the recording.
    static func timeLabel(_ row: PickyMeetingActionRow) -> String? {
        row.evidenceMs.map { PickyMeetingTimeFormat.elapsed(TimeInterval($0) / 1000) }
    }

    /// The line under the quote that explains an action that went back to open.
    static func reason(_ row: PickyMeetingActionRow) -> PickyMeetingActionReason? {
        switch row.state {
        case .failed(let reason): .verbatim(reason)
        case .pickleDeleted: .copy(PickyMeetingCopy("meeting.action.reason.pickleDeleted"))
        default: nil
        }
    }

    static func leading(_ row: PickyMeetingActionRow) -> PickyMeetingActionLeading {
        switch row.state {
        case .open: .checkbox
        case .handing, .running: .progress
        case .done: .done
        case .failed, .pickleDeleted: .attention
        }
    }

    static func isFinished(_ row: PickyMeetingActionRow) -> Bool {
        if case .done = row.state { true } else { false }
    }

    static func chip(_ row: PickyMeetingActionRow, isSelected: Bool) -> PickyMeetingActionChip {
        switch row.state {
        case .open:
            switch row.kind {
            case .draft: PickyMeetingActionChip(title: PickyMeetingCopy("meeting.action.chip.draft"), symbol: "envelope", style: .neutral, command: nil)
            case .pickle: PickyMeetingActionChip(title: PickyMeetingCopy("meeting.action.chip.pickle"), symbol: "arrow.turn.up.right", style: isSelected ? .accent : .neutral, command: nil)
            case .mine: PickyMeetingActionChip(title: PickyMeetingCopy("meeting.action.chip.mine"), symbol: "person", style: .quiet, command: nil)
            }
        case .handing:
            PickyMeetingActionChip(title: PickyMeetingCopy("meeting.action.chip.handing"), symbol: nil, style: .quiet, command: nil)
        case .running(let name):
            PickyMeetingActionChip(title: pickleCopy("meeting.action.chip.running", name), symbol: "arrow.up.right", style: .accent, command: .openPickle)
        case .done(let name):
            if name == nil, row.kind == .mine {
                PickyMeetingActionChip(title: PickyMeetingCopy("meeting.action.chip.doneMine"), symbol: nil, style: .quiet, command: nil)
            } else {
                PickyMeetingActionChip(title: pickleCopy("meeting.action.chip.done", name), symbol: "arrow.up.right", style: .success, command: name == nil ? nil : .openPickle)
            }
        case .failed, .pickleDeleted:
            PickyMeetingActionChip(title: PickyMeetingCopy("meeting.action.chip.retry"), symbol: "arrow.clockwise", style: .accent, command: .retry)
        }
    }

    /// "피클 · 환불 건 추리기", or just "피클 진행 중" when the Pickle's title is not known.
    private static func pickleCopy(_ key: String, _ name: String?) -> PickyMeetingCopy {
        if let name, !name.isEmpty { PickyMeetingCopy(key, .string(name)) } else { PickyMeetingCopy(key + ".unnamed") }
    }
}

enum PickyMeetingActionReason: Equatable {
    case copy(PickyMeetingCopy)
    case verbatim(String)

    var text: String {
        switch self {
        case .copy(let copy): copy.text
        case .verbatim(let text): text
        }
    }
}

/// Which actions "선택한 N개 처리하기" covers. A user's toggles win over the default: open actions are selected unless the
/// action is the user's own.
enum PickyMeetingActionSelectionPolicy {
    static func isSelectable(_ row: PickyMeetingActionRow) -> Bool {
        row.state == .open
    }

    static func defaultSelected(_ row: PickyMeetingActionRow) -> Bool {
        isSelectable(row) && row.kind != .mine
    }

    static func isSelected(_ row: PickyMeetingActionRow, overrides: [Int: Bool]) -> Bool {
        guard isSelectable(row) else { return false }
        return overrides[row.number] ?? defaultSelected(row)
    }

    static func selectedNumbers(_ rows: [PickyMeetingActionRow], overrides: [Int: Bool]) -> [Int] {
        rows.filter { isSelected($0, overrides: overrides) }.map(\.number).sorted()
    }

    /// Open actions of any kind, for "3개 선택" next to the list title.
    static func openCount(_ rows: [PickyMeetingActionRow]) -> Int {
        rows.filter(isSelectable).count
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
    /// The one-time reminder to tell attendees about the recording.
    var showsConsentNotice: Bool
    /// Candidates whose line scrolled off the card: a short list under the lines.
    var strayCandidates: [String] = []
}

struct PickyMeetingCardDone: Equatable {
    var summaryMarkdown: String
    var actions: [PickyMeetingActionRow]
    /// The summary post is in the mailbox too.
    var postedToInbox: Bool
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
    var savedBytes: Int64
    var transcriber: PickyMeetingFinalTranscriber
    var stage: Stage
}

/// Groq's share ran out partway: the first part is done, the rest resumes at `resumeAt`.
struct PickyMeetingGroqWaitProgress: Equatable {
    var savedMinutes: Int
    var savedBytes: Int64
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
    var onCopyConsentNotice: () -> Void = {}
    var onDismissConsentNotice: () -> Void = {}
    /// A note typed while recording. Nil hides the field.
    var onSubmitMemo: ((String) -> Void)?
    /// A question about the finished meeting. Nil hides the field.
    var onAsk: ((String) -> Void)?
    var onOpenMeetingPage: () -> Void = {}
    /// Skip the Groq transcription that is running and transcribe the whole recording with Apple.
    var onFinishWithApple: () -> Void = {}
    /// Groq's share ran out partway: keep what it did and transcribe only the rest with Apple.
    var onFinishRestWithApple: () -> Void = {}
    /// "선택한 N개 처리하기" with the selected action numbers.
    var onProcessSelected: ([Int]) -> Void = { _ in }
    var onOpenPickle: (Int) -> Void = { _ in }
    var onRetryAction: (Int) -> Void = { _ in }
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
            if done.postedToInbox { parts.append(.copy(PickyMeetingCopy("meeting.card.meta.inbox"))) }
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
            savedStep(minutes: progress.savedMinutes, bytes: progress.savedBytes),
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
            savedStep(minutes: progress.savedMinutes, bytes: progress.savedBytes),
            PickyMeetingStep(state: .done, title: PickyMeetingCopy("meeting.card.step.groq.partial", .count(progress.doneMinutes)), detail: nil),
            PickyMeetingStep(
                state: .paused,
                title: PickyMeetingCopy("meeting.card.step.groq.waiting", .count(progress.remainingMinutes), .string(PickyMeetingTimeFormat.clock(progress.resumeAt))),
                detail: PickyMeetingCopy("meeting.card.step.groq.waiting.detail")),
            PickyMeetingStep(state: .waiting, title: PickyMeetingCopy("meeting.card.step.summarize"), detail: nil),
        ]
    }

    /// Only a Groq transcription can be cut short for Apple's.
    static func offersAppleShortcut(_ progress: PickyMeetingSummarizingProgress) -> Bool {
        progress.transcriber == .groq && progress.stage == .transcribing
    }

    private static func savedStep(minutes: Int, bytes: Int64) -> PickyMeetingStep {
        PickyMeetingStep(
            state: .done,
            title: PickyMeetingCopy("meeting.card.step.saved"),
            detail: PickyMeetingCopy("meeting.card.step.saved.detail", .count(minutes), .string(byteString(bytes))))
    }

    static func byteString(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    // MARK: Done

    static func processButtonTitle(selectedCount: Int) -> PickyMeetingCopy {
        PickyMeetingCopy("meeting.card.process", .count(selectedCount))
    }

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
