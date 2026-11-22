//
//  PickyHUDDockMeetingViews.swift
//  Picky
//
//  The meeting row in the dock's fixed area. It is built the way the alarm and
//  the mailbox's arrival notice are: a row above the Pickles in a vertical
//  dock, a glyph cell before them in a horizontal one, and in the horizontal
//  dock the name row shows its title and buttons while the pointer is on the
//  cell. It sits under the mailbox notice when both show.
//
//  Like them it is chrome, not a list entry: it never scrolls, drags, or
//  groups, and `PickyHUDDockRailLayoutPolicy.fixedChromeLength` reserves its
//  length. These views only draw a presentation value and call its closures;
//  the presenter that sets `pickyDockMeeting` belongs to the app integration.
//
//  Only the rows that need an answer right now carry buttons (a meeting about to start, a detected call, the next meeting's time
//  during a recording); every other row only says where the meeting is, and a click opens what handles it. A virtual meeting's
//  conversation is the exception: its row has "대화 끝내기" and "잠시 멈추기" (or "이어서 대화"), because while the voice shortcut
//  goes to the conversation the user has to pause it here to talk to the main Picky, and an ended one can be continued. No row has a context
//  menu: every action is a button or lives on the screen the row opens, and VoiceOver gets them as actions.
//
//  Colors follow the phase: recording is red (the timer stays visible, and the
//  live words give up their start so the newest ones stay readable), warnings
//  use the caution and warning tokens, a finished summary is green, and a
//  paused recording is neutral.
//

import Combine
import SwiftUI

// MARK: - Presentation

/// Where the meeting is, as the dock tells it.
enum PickyHUDDockMeetingPhase: Equatable {
    /// Capturing. `lastWords` is the end of Apple's live transcript, nil before the first words.
    case recording(elapsed: TimeInterval, lastWords: String?)
    case paused(elapsed: TimeInterval)
    /// Sound arrives but Apple has written nothing for a while. Capture itself continues.
    case stalled(elapsed: TimeInterval)
    /// Neither track has sound. Capture continues.
    case silent(elapsed: TimeInterval)
    /// The next meeting's time came while this one records (`elapsed` is this recording's); the row asks whether to move over.
    case handover(elapsed: TimeInterval, nextTitle: String)
    case summarizing
    case waitingApp
    /// Groq's share for this hour (or day) is used up; transcription resumes at `resumeAt`.
    case groqWait(resumeAt: Date)
    case ready(actionCount: Int)
    /// The last step failed (writing the notes or transcribing). The row says so; the Hub's meeting page, which a click opens, says which
    /// step and offers the retry.
    case failed
    /// A virtual meeting that failed: the conversation could not be finished (its recording, or its notes). Opens the Hub's page like
    /// `.failed`.
    case conversationFailed
    /// A planned meeting is about to start (or just did). `minutes` is how many whole minutes remain, 0 once it is due or past;
    /// `briefing` says whether the row opens the briefing, offers to prepare it, or shows it being prepared. `canRecordNow` is the
    /// record window (`PickyMeetingRecordWindow`): before it the row cannot start the recording.
    case upcoming(minutes: Int, startsAt: Date, briefing: PickyMeetingBriefingStatus, canRecordNow: Bool)
    /// A call app started using the microphone while nothing records: asks whether to record it. `appName` is the app's name.
    case detectedCall(appName: String)
    /// A virtual meeting's conversation (recording or paused). `elapsed` is the conversation's clock without its pauses; `spokenWords`
    /// is the end of what the other side is saying, shown only while `floor` is `.speaking`. Summarizing and ready virtual meetings use
    /// `.summarizing` and `.ready` like any meeting.
    case conversation(elapsed: TimeInterval, mode: PickyVirtualMeetingMode, floor: PickyVirtualMeetingFloor, spokenWords: String?)
}

/// What the dock shows for the current meeting.
struct PickyHUDDockMeetingPresentation {
    let meetingID: String
    let title: String
    let phase: PickyHUDDockMeetingPhase
    let onOpen: () -> Void
    /// Ends the recording; on a virtual meeting's row, "대화 끝내기".
    let onStop: () -> Void
    /// Upcoming meeting and detected call: "기록 안 함".
    let onDecline: () -> Void
    /// Handover: keep recording the current meeting.
    let onContinue: () -> Void
    /// Handover: end this recording and record the next meeting.
    let onSwitch: () -> Void
    /// Upcoming and detected call: start recording this meeting or call.
    let onStart: () -> Void
    /// Upcoming: open the briefing post in the mailbox.
    let onBriefing: () -> Void
    /// Upcoming: "브리핑 준비" (or "다시 준비" after a failure) asks the Host to write the briefing now.
    let onPrepareBriefing: () -> Void
    /// Conversation: "잠시 멈추기" (the user's pause, `pauseMeetingRecording`).
    let onPause: () -> Void
    /// Conversation, paused: "이어서 대화" (`resumeMeetingRecording`).
    let onResume: () -> Void

    init(
        meetingID: String,
        title: String,
        phase: PickyHUDDockMeetingPhase,
        onOpen: @escaping () -> Void = {},
        onStop: @escaping () -> Void = {},
        onDecline: @escaping () -> Void = {},
        onContinue: @escaping () -> Void = {},
        onSwitch: @escaping () -> Void = {},
        onStart: @escaping () -> Void = {},
        onBriefing: @escaping () -> Void = {},
        onPrepareBriefing: @escaping () -> Void = {},
        onPause: @escaping () -> Void = {},
        onResume: @escaping () -> Void = {}
    ) {
        self.meetingID = meetingID
        self.title = title
        self.phase = phase
        self.onOpen = onOpen
        self.onStop = onStop
        self.onDecline = onDecline
        self.onContinue = onContinue
        self.onSwitch = onSwitch
        self.onStart = onStart
        self.onBriefing = onBriefing
        self.onPrepareBriefing = onPrepareBriefing
        self.onPause = onPause
        self.onResume = onResume
    }

    /// The row asks for a decision, so its second line shows at every size and the row is taller at S and M.
    var needsDetailLine: Bool { PickyHUDDockMeetingPolicy.content(for: self).needsDetailLine }

    func perform(_ role: PickyHUDDockMeetingButtonRole) {
        switch role {
        case .open: onOpen()
        case .stop: onStop()
        case .decline: onDecline()
        case .continueRecording: onContinue()
        case .switchRecording: onSwitch()
        case .start: onStart()
        case .briefing: onBriefing()
        case .prepareBriefing: onPrepareBriefing()
        case .pause: onPause()
        case .resume: onResume()
        }
    }
}

// MARK: - Phase policy

enum PickyHUDDockMeetingTone: Equatable {
    case recording
    case neutral
    case caution
    case warning
    case accent
    case success
}

enum PickyHUDDockMeetingGlyphKind: Equatable {
    case recording
    case paused
    case attention
    case summarizing
    case waiting
    case ready
    case failed
    case upcoming
    case call
    /// Conversation: the microphone listens (mic with the live dot).
    case listening
    /// Conversation: the other side speaks (waveform).
    case speaking
    /// Conversation: the answer is being written (three dots).
    case thinking
    /// Conversation, push to talk: the microphone waits for the key (empty mic).
    case waitingForKey
}

enum PickyHUDDockMeetingButtonRole: Equatable {
    case open
    case stop
    case decline
    case continueRecording
    case switchRecording
    case start
    case briefing
    case prepareBriefing
    /// Conversation: pause it.
    case pause
    /// Conversation: go on after a pause.
    case resume
}

struct PickyHUDDockMeetingButton: Equatable {
    let role: PickyHUDDockMeetingButtonRole
    let title: PickyMeetingCopy
    /// What the button becomes where its label does not fit: its title is then the help text and the VoiceOver name.
    let symbol: String
    let isProminent: Bool
    /// Ends something (the recording): drawn red instead of Action Blue.
    let isDestructive: Bool
}

/// The row's second line.
enum PickyHUDDockMeetingDetail: Equatable {
    /// "23:41 · words": the timer keeps its width, the words truncate at the head.
    case live(timer: String, words: String?)
    /// "12:41 · …객은 어떻게 볼 건가요?": what the other side of a virtual meeting is saying. Like `.live`, but the timer keeps the
    /// row's detail color: the row is red for an open microphone, not for the words.
    case said(timer: String, words: String)
    case text(PickyMeetingCopy)
}

struct PickyHUDDockMeetingContent: Equatable {
    let tone: PickyHUDDockMeetingTone
    let glyph: PickyHUDDockMeetingGlyphKind
    let title: String
    let detail: PickyHUDDockMeetingDetail
    /// The recording timer, for rows too short to have a detail line (S and M).
    let compactTimer: String?
    /// A timer that stays on the title line at every size, where the detail line is taken by something else (the handover question).
    var alwaysTimer: String? = nil
    /// Only the rows that need an answer right now have buttons; the others are opened with a click.
    let buttons: [PickyHUDDockMeetingButton]
    /// A row that asks for a decision (or reports a failure) shows its second line at every size, so S and M rows grow to hold it.
    var needsDetailLine = false
    /// Actions that have no room on the row but are still there: VoiceOver lists them after the buttons.
    var extraActions: [PickyHUDDockMeetingButton] = []

    var allActions: [PickyHUDDockMeetingButton] { buttons + extraActions }
}

enum PickyHUDDockMeetingPolicy {
    static func content(for presentation: PickyHUDDockMeetingPresentation) -> PickyHUDDockMeetingContent {
        // A click on the row (or the rail's cell) opens the meeting, so "Open" is not a button. "End the recording" is not one either:
        // a stray click there would end a meeting by mistake. The card the row opens ends it; VoiceOver keeps both as actions.
        let open = button(.open, "meeting.dock.open", symbol: "arrow.up.forward.square", prominent: false)
        let stop = button(.stop, "meeting.dock.stop", symbol: "stop.fill", prominent: true, destructive: true)
        let decline = button(.decline, "meeting.dock.decline", symbol: "xmark", prominent: false)
        let start = button(.start, "meeting.dock.startRecording", symbol: "mic.fill", prominent: true)
        let title = presentation.title

        switch presentation.phase {
        case .recording(let elapsed, let lastWords):
            let timer = PickyMeetingTimeFormat.elapsed(elapsed)
            let words = normalizedWords(lastWords)
            return PickyHUDDockMeetingContent(
                tone: .recording, glyph: .recording, title: title,
                detail: words.map { .live(timer: timer, words: $0) } ?? .text(PickyMeetingCopy("meeting.dock.listening", .string(timer))),
                compactTimer: timer, buttons: [], extraActions: [open, stop])
        case .paused(let elapsed):
            let timer = PickyMeetingTimeFormat.elapsed(elapsed)
            return PickyHUDDockMeetingContent(
                tone: .neutral, glyph: .paused, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.paused", .string(timer))),
                compactTimer: timer, buttons: [], extraActions: [open, stop])
        case .stalled(let elapsed):
            let timer = PickyMeetingTimeFormat.elapsed(elapsed)
            return PickyHUDDockMeetingContent(
                tone: .caution, glyph: .attention, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.stalled", .string(timer))),
                compactTimer: timer, buttons: [], extraActions: [open, stop])
        case .silent(let elapsed):
            let timer = PickyMeetingTimeFormat.elapsed(elapsed)
            return PickyHUDDockMeetingContent(
                tone: .warning, glyph: .attention, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.silent", .string(timer))),
                compactTimer: timer, buttons: [], extraActions: [open, stop])
        case .handover(let elapsed, let nextTitle):
            // The recording is still the row's subject (its red mic, tone, and timer); the next meeting is only named on the second line.
            let detail = nextTitle.isEmpty
                ? PickyMeetingCopy("meeting.dock.handover.noTime") : PickyMeetingCopy("meeting.dock.handover", .string(nextTitle))
            return PickyHUDDockMeetingContent(
                tone: .recording, glyph: .recording, title: title, detail: .text(detail), compactTimer: nil,
                alwaysTimer: PickyMeetingTimeFormat.elapsed(elapsed),
                buttons: [
                    button(.continueRecording, "meeting.dock.continue", symbol: "xmark", prominent: false),
                    button(.switchRecording, "meeting.dock.switch", symbol: "mic.fill", prominent: true),
                ],
                needsDetailLine: true, extraActions: [open])
        case .summarizing:
            return PickyHUDDockMeetingContent(
                tone: .accent, glyph: .summarizing, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.summarizing")), compactTimer: nil, buttons: [], extraActions: [open])
        case .waitingApp:
            return PickyHUDDockMeetingContent(
                tone: .caution, glyph: .waiting, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.waitingApp")), compactTimer: nil, buttons: [], extraActions: [open])
        case .groqWait(let resumeAt):
            return PickyHUDDockMeetingContent(
                tone: .caution, glyph: .waiting, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.groqWait", .string(PickyMeetingTimeFormat.clock(resumeAt)))),
                compactTimer: nil, buttons: [], extraActions: [open])
        case .failed:
            return PickyHUDDockMeetingContent(
                tone: .warning, glyph: .failed, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.failed")), compactTimer: nil, buttons: [],
                needsDetailLine: true, extraActions: [open])
        case .conversationFailed:
            return PickyHUDDockMeetingContent(
                tone: .warning, glyph: .failed, title: title,
                detail: .text(PickyMeetingCopy("meeting.virtual.dock.failed")), compactTimer: nil, buttons: [],
                needsDetailLine: true, extraActions: [open])
        case .upcoming(let minutes, _, let briefing, let canRecordNow):
            let detail = Self.upcomingDetail(minutes: minutes, briefing: briefing)
            // "기록 시작" only inside the record window: earlier it would attach whatever is recorded now to a meeting that has not
            // begun. "기록 안 함" is always there, so the row can be closed from the dock whether or not a briefing came. The briefing's
            // button takes the first place, the one "브리핑" has once it is ready, so the row keeps its shape as the briefing moves on.
            // Before the record window, "브리핑 준비" is the row's real answer, so it is the prominent one and comes last.
            let prepare: PickyHUDDockMeetingButton? = briefing.canPrepare
                ? button(
                    .prepareBriefing, briefing == .failed ? "meeting.dock.briefing.retry" : "meeting.dock.briefing.prepare",
                    symbol: briefing == .failed ? "arrow.clockwise" : "sparkles", prominent: !canRecordNow)
                : nil
            var buttons: [PickyHUDDockMeetingButton] = []
            if briefing == .ready { buttons.append(button(.briefing, "meeting.dock.briefing", symbol: "doc.text", prominent: false)) }
            if canRecordNow, let prepare { buttons.append(prepare) }
            buttons.append(decline)
            if canRecordNow { buttons.append(start) } else if let prepare { buttons.append(prepare) }
            return PickyHUDDockMeetingContent(
                tone: briefing == .failed ? .caution : .accent, glyph: .upcoming, title: title, detail: .text(detail), compactTimer: nil,
                buttons: buttons, needsDetailLine: true, extraActions: [open])
        case .detectedCall(let appName):
            return PickyHUDDockMeetingContent(
                tone: .accent, glyph: .call, title: PickyMeetingCopy("meeting.dock.detected.title", .string(appName)).text,
                detail: .text(PickyMeetingCopy("meeting.dock.detected")), compactTimer: nil, buttons: [decline, start],
                needsDetailLine: true, extraActions: [open])
        case .ready(let actionCount):
            let detail = actionCount > 0
                ? PickyMeetingCopy("meeting.dock.ready", .count(actionCount))
                : PickyMeetingCopy("meeting.dock.ready.none")
            return PickyHUDDockMeetingContent(
                tone: .success, glyph: .ready, title: title, detail: .text(detail), compactTimer: nil, buttons: [], extraActions: [open])
        case .conversation(let elapsed, let mode, let floor, let spokenWords):
            return conversationContent(title: title, elapsed: elapsed, mode: mode, floor: floor, spokenWords: spokenWords, open: open)
        }
    }

    /// A virtual meeting's row. Its color follows the microphone: red while it is open, gray while it is closed, caution when the
    /// conversation paused by itself; the glyph says whose turn it is. Both buttons are neutral while it runs ("대화 끝내기" folds to an
    /// icon first in a narrow row, "잠시 멈추기" keeps its words); once paused, "이어서 대화" is the prominent one. The row that paused
    /// by itself leads its second line with "잠시 멈춤", so a cut S row still says it stopped, and shows that line at every size.
    private static func conversationContent(
        title: String, elapsed: TimeInterval, mode: PickyVirtualMeetingMode, floor: PickyVirtualMeetingFloor, spokenWords: String?,
        open: PickyHUDDockMeetingButton
    ) -> PickyHUDDockMeetingContent {
        let timer = PickyMeetingTimeFormat.elapsed(elapsed)
        let end = button(.stop, "meeting.virtual.end", symbol: "stop.fill", prominent: false)
        let tone: PickyHUDDockMeetingTone = PickyVirtualMeetingPolicy.isMicOpen(floor: floor, mode: mode) ? .recording : .neutral
        switch floor {
        case .paused(let bySilence):
            let resume = button(.resume, "meeting.virtual.resume", symbol: "play.fill", prominent: true)
            if bySilence {
                return PickyHUDDockMeetingContent(
                    tone: .caution, glyph: .paused, title: title, detail: .text(PickyMeetingCopy("meeting.virtual.dock.pausedBySilence")),
                    compactTimer: nil, buttons: [end, resume], needsDetailLine: true, extraActions: [open])
            }
            return PickyHUDDockMeetingContent(
                tone: .neutral, glyph: .paused, title: title, detail: .text(PickyMeetingCopy("meeting.dock.paused", .string(timer))),
                compactTimer: timer, buttons: [end, resume], extraActions: [open])
        case .preparing:
            // The microphone is still closed (gray, a clock); ending and pausing stay on the row, the Host takes them at once.
            let pause = button(.pause, "meeting.virtual.pause", symbol: "pause.fill", prominent: false)
            return PickyHUDDockMeetingContent(
                tone: .neutral, glyph: .waiting, title: title,
                detail: .text(PickyMeetingCopy("meeting.virtual.dock.preparing", .string(timer))),
                compactTimer: timer, buttons: [end, pause], extraActions: [open])
        case .listening, .speaking, .thinking, .waitingForKey:
            let pause = button(.pause, "meeting.virtual.pause", symbol: "pause.fill", prominent: false)
            let detail: PickyHUDDockMeetingDetail
            let glyph: PickyHUDDockMeetingGlyphKind
            switch floor {
            case .speaking:
                glyph = .speaking
                detail = normalizedWords(spokenWords).map { .said(timer: timer, words: $0) }
                    ?? .text(PickyMeetingCopy("meeting.virtual.dock.speaking", .string(timer)))
            case .thinking:
                glyph = .thinking
                detail = .text(PickyMeetingCopy("meeting.virtual.dock.thinking", .string(timer)))
            case .waitingForKey:
                glyph = .waitingForKey
                detail = .text(PickyMeetingCopy("meeting.virtual.dock.waitingForKey", .string(timer)))
            default:
                glyph = .listening
                detail = .text(PickyMeetingCopy("meeting.dock.listening", .string(timer)))
            }
            return PickyHUDDockMeetingContent(
                tone: tone, glyph: glyph, title: title, detail: detail, compactTimer: timer, buttons: [end, pause], extraActions: [open])
        }
    }

    /// "10분 뒤 시작 · 브리핑 있어요": how long until the meeting, and where its briefing stands. While the briefing asks for something
    /// (prepare it, it is being prepared, it failed) the briefing comes first ("브리핑 준비할까요? · 10분 뒤"), so a narrow row cuts the
    /// time and keeps the question.
    static func upcomingDetail(minutes: Int, briefing: PickyMeetingBriefingStatus) -> PickyMeetingCopy {
        let due = minutes <= 0
        switch briefing {
        case .off: return due ? PickyMeetingCopy("meeting.dock.upcoming.now") : PickyMeetingCopy("meeting.dock.upcoming", .count(minutes))
        case .ready: return due ? PickyMeetingCopy("meeting.dock.upcoming.now.briefing") : PickyMeetingCopy("meeting.dock.upcoming.briefing", .count(minutes))
        case .offered: return due ? PickyMeetingCopy("meeting.dock.upcoming.now.offer") : PickyMeetingCopy("meeting.dock.upcoming.offer", .count(minutes))
        case .preparing: return due ? PickyMeetingCopy("meeting.dock.upcoming.now.preparing") : PickyMeetingCopy("meeting.dock.upcoming.preparing", .count(minutes))
        case .failed: return due ? PickyMeetingCopy("meeting.dock.upcoming.now.failed") : PickyMeetingCopy("meeting.dock.upcoming.failed", .count(minutes))
        }
    }

    /// Live words as one line: runs of whitespace collapse, empty text is no text.
    static func normalizedWords(_ words: String?) -> String? {
        guard let words else { return nil }
        let collapsed = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return collapsed.isEmpty ? nil : collapsed
    }

    /// What a screen reader says for the row: "Meeting 11월 가격 정책 회의, 23:41 · 받아쓰기가 멈췄어요".
    static func accessibilityLabel(_ presentation: PickyHUDDockMeetingPresentation) -> String {
        let content = content(for: presentation)
        return L10n.t("meeting.dock.accessibility", content.title as NSString, detailText(content.detail) as NSString)
    }

    static func detailText(_ detail: PickyHUDDockMeetingDetail) -> String {
        switch detail {
        case .live(let timer, let words): "\(timer) · \(words ?? "")"
        case .said(let timer, let words): "\(timer) · \(words)"
        case .text(let copy): copy.text
        }
    }

    private static func button(
        _ role: PickyHUDDockMeetingButtonRole, _ key: String, symbol: String, prominent: Bool, destructive: Bool = false
    ) -> PickyHUDDockMeetingButton {
        PickyHUDDockMeetingButton(role: role, title: PickyMeetingCopy(key), symbol: symbol, isProminent: prominent, isDestructive: destructive)
    }
}

// MARK: - Environment

private struct PickyHUDDockMeetingKey: EnvironmentKey {
    static let defaultValue: PickyHUDDockMeetingPresentation? = nil
}

private struct PickyHUDDockMeetingRowRenderHoverKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The meeting the dock shows, or nil. Set by `PickyHUDDockMeetingEnvironment`.
    var pickyDockMeeting: PickyHUDDockMeetingPresentation? {
        get { self[PickyHUDDockMeetingKey.self] }
        set { self[PickyHUDDockMeetingKey.self] = newValue }
    }

    /// Static renders only: draws the vertical meeting row as if the pointer were over it.
    var pickyDockMeetingRowRenderHover: Bool {
        get { self[PickyHUDDockMeetingRowRenderHoverKey.self] }
        set { self[PickyHUDDockMeetingRowRenderHoverKey.self] = newValue }
    }

    /// True while the pointer is over the meeting card beside this display's dock. The dock treats the card as part
    /// of itself: an expanded dock stays expanded, so the card it anchors does not jump while the user reaches for it.
    var pickyDockMeetingCardHovered: Bool {
        get { self[PickyHUDDockMeetingCardHoveredKey.self] }
        set { self[PickyHUDDockMeetingCardHoveredKey.self] = newValue }
    }
}

private struct PickyHUDDockMeetingCardHoveredKey: EnvironmentKey {
    static let defaultValue = false
}

/// The meeting row every display's dock shows. Written by the meeting presenter, so only the views
/// that read `pickyDockMeeting` re-render when it changes or goes away.
@MainActor
final class PickyHUDDockMeetingState: ObservableObject {
    @Published var presentation: PickyHUDDockMeetingPresentation?
    /// The dock's New menu entry; set while meeting recording is wired up. Read by `PickyHUDDockMeetingEnvironment`.
    @Published var newMenuEntry: PickyNewMenuMeetingEntry?
    /// The display whose meeting card is under the pointer, or nil. Written by the card panel.
    @Published var cardHoverDisplayID: CGDirectDisplayID?

    var isActive: Bool { presentation != nil }

    /// The row asks for a decision, so its second line shows at every size and it is taller than a Pickle's row (S and M).
    var needsDetailLine: Bool { presentation?.needsDetailLine ?? false }
}

/// Puts the current meeting row into the HUD's environment.
struct PickyHUDDockMeetingEnvironment<Content: View>: View {
    @ObservedObject var state: PickyHUDDockMeetingState
    var displayID: CGDirectDisplayID? = nil
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .environment(\.pickyDockMeeting, state.presentation)
            .environment(\.pickyNewMenuMeetingEntry, state.newMenuEntry)
            .environment(\.pickyDockMeetingCardHovered, displayID != nil && state.cardHoverDisplayID == displayID)
    }
}

/// The alarm's, the mailbox's, and the meeting's rows for every display's dock, in one wrapper.
struct PickyHUDDockNoticeEnvironment<Content: View>: View {
    let alarm: PickyHUDDockAlarmState
    let mail: PickyHUDDockMailState
    let meeting: PickyHUDDockMeetingState
    var displayID: CGDirectDisplayID? = nil
    @ViewBuilder let content: () -> Content

    var body: some View {
        PickyHUDDockAlarmEnvironment(state: alarm) {
            PickyHUDDockMailEnvironment(state: mail) {
                PickyHUDDockMeetingEnvironment(state: meeting, displayID: displayID, content: content)
            }
        }
    }
}

enum PickyHUDDockMeetingLayout {
    /// The row's height. A row that shows its second line at every size (`needsDetailLine`) takes the height of two lines at S and M,
    /// where a Pickle's row has one; L's row already has both lines.
    static func rowHeight(metrics: PickyHUDDockMetrics, fontScale: CGFloat, needsDetailLine: Bool) -> CGFloat {
        let oneLine = metrics.rowHeight(fontScale: fontScale)
        guard needsDetailLine, !metrics.showsRowDetailLine else { return oneLine }
        return max(oneLine, (metrics.twoLineRowHeightBase * max(1, fontScale)).rounded(.up))
    }

    /// Length the row adds to the rail's primary axis: the row (or cell) and the separator that sets it apart, like the alarm's.
    static func length(dockSide: PickyHUDDockSide, metrics: PickyHUDDockMetrics, fontScale: CGFloat, needsDetailLine: Bool = false) -> CGFloat {
        if dockSide.orientation == .horizontal {
            return PickyHUDDockAlarmLayout.length(dockSide: dockSide, metrics: metrics, fontScale: fontScale)
        }
        return rowHeight(metrics: metrics, fontScale: fontScale, needsDetailLine: needsDetailLine)
            + metrics.chromeSpacing * 2 + metrics.chromeSeparatorThickness
    }
}

// MARK: - Colors

extension PickyHUDDockMeetingTone {
    /// Fill and glyph color.
    var tint: Color {
        switch self {
        case .recording: DS.Colors.destructive
        case .neutral: DS.Colors.textSecondary
        case .caution: DS.Colors.caution
        case .warning: DS.Colors.warning
        case .accent: DS.Colors.accent
        case .success: DS.Colors.success
        }
    }

    /// Text color for the detail line. The recording's own timer is red; the rest of the line stays secondary.
    var detailColor: Color {
        switch self {
        case .recording, .neutral, .accent: DS.Colors.textSecondary
        case .caution: DS.Colors.cautionText
        case .warning: DS.Colors.warningText
        case .success: DS.Colors.successText
        }
    }

    var glyphColor: Color {
        switch self {
        case .recording: DS.Colors.destructive
        case .neutral: DS.Colors.textSecondary
        case .caution: DS.Colors.cautionText
        case .warning: DS.Colors.warning
        case .accent: DS.Colors.accent
        case .success: DS.Colors.successText
        }
    }
}

// MARK: - Shared pieces

/// Phase glyph without a backdrop, sized to the status-glyph slot like the alarm and mail glyphs.
struct PickyHUDDockMeetingGlyph: View {
    let content: PickyHUDDockMeetingContent
    let side: CGFloat

    private var symbol: String {
        switch content.glyph {
        case .recording, .attention, .listening: "mic.fill"
        case .paused: "pause.fill"
        case .speaking: "waveform"
        case .thinking: "ellipsis"
        case .waitingForKey: "mic"
        case .summarizing: "sparkles"
        case .waiting: "clock"
        case .ready: "checklist"
        case .failed: "exclamationmark.triangle.fill"
        case .upcoming: "calendar"
        case .call: "phone.fill"
        }
    }

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: (side * 0.5).rounded(), weight: .semibold)) // design-token-exception: glyph sized to the status-glyph slot, like the alarm and mail glyphs, not the app font scale.
            .foregroundStyle(content.tone.glyphColor)
            .overlay(alignment: .topTrailing) {
                switch content.glyph {
                case .recording, .listening:
                    // A fading dot says "live"; it rests at full opacity under Reduce Motion.
                    Circle().fill(DS.Colors.destructive).frame(width: 6, height: 6)
                        .pickyRepeatingPulse(dimmedOpacity: 0.35, halfPeriod: 0.8)
                        .offset(x: 3, y: -1)
                case .attention:
                    Image(systemName: "exclamationmark")
                        .font(.system(size: 7, weight: .black)) // design-token-exception: marker on the glyph's corner, smaller than any text role.
                        .foregroundStyle(content.tone == .warning ? DS.Colors.warningText : DS.Colors.cautionText)
                        .offset(x: 4, y: -2)
                default:
                    EmptyView()
                }
            }
            .frame(height: side)
            .accessibilityHidden(true)
    }
}

/// The buttons of a row that needs an answer, in steps like the alarm's: every button as text; then the secondary ones as icons
/// (they keep their own width and the primary one takes the rest); then every button as an icon; then icons with tighter padding, so
/// the three of a meeting about to start with a briefing still fit S's lane. No step drops a button, since the row
/// has no other place for the answer, and no step changes the text size. An icon carries the button's full name as its help text and
/// its VoiceOver name.
struct PickyHUDDockMeetingButtons: View {
    let presentation: PickyHUDDockMeetingPresentation
    let content: PickyHUDDockMeetingContent
    let height: CGFloat
    /// Fill the label lane instead of sizing to the content.
    var fills = false

    private enum Step { case text, secondaryAsIcon, icons, tightIcons }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(.text)
            row(.secondaryAsIcon)
            row(.icons)
            row(.tightIcons)
        }
    }

    private func row(_ step: Step) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            ForEach(Array(content.buttons.enumerated()), id: \.element.role) { index, spec in
                let isPrimary = index == content.buttons.count - 1
                if step == .icons || step == .tightIcons || (step == .secondaryAsIcon && !isPrimary) {
                    iconButton(spec, tight: step == .tightIcons).fixedSize(horizontal: step == .secondaryAsIcon, vertical: false)
                } else {
                    textButton(spec)
                }
            }
        }
    }

    private func shape() -> RoundedRectangle { RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous) }

    private func fill(_ spec: PickyHUDDockMeetingButton) -> Color {
        spec.isProminent ? (spec.isDestructive ? DS.Colors.destructive : DS.Colors.accent) : DS.Colors.surface3
    }

    private func foreground(_ spec: PickyHUDDockMeetingButton) -> Color {
        spec.isProminent ? DS.Colors.textOnAccent : DS.Colors.textPrimary
    }

    private func textButton(_ spec: PickyHUDDockMeetingButton) -> some View {
        let title = spec.title.text
        return Button { presentation.perform(spec.role) } label: {
            Text(verbatim: title)
                .lineLimit(1)
                .fixedSize()
                .pickyFont(size: 11, weight: .semibold, design: .rounded)
                .foregroundStyle(foreground(spec))
                .padding(.horizontal, DS.Spacing.space2)
                .frame(minHeight: height, maxHeight: height)
                .frame(maxWidth: fills ? .infinity : nil)
                .background(shape().fill(fill(spec)))
                .contentShape(shape())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .accessibilityLabel(title)
    }

    private func iconButton(_ spec: PickyHUDDockMeetingButton, tight: Bool = false) -> some View {
        let title = spec.title.text
        return Button { presentation.perform(spec.role) } label: {
            Image(systemName: spec.symbol)
                .pickyFont(size: 11, weight: .semibold, design: .rounded)
                .foregroundStyle(foreground(spec))
                .padding(.horizontal, tight ? DS.Spacing.space1 : DS.Spacing.space2)
                .frame(minHeight: height, maxHeight: height)
                .frame(maxWidth: fills ? .infinity : nil)
                .background(shape().fill(fill(spec)))
                .contentShape(shape())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .help(title)
        .accessibilityLabel(title)
    }
}

/// The detail line: red timer that keeps its width, then the words with their start cut off when they do not fit.
struct PickyHUDDockMeetingDetailLine: View {
    let content: PickyHUDDockMeetingContent
    /// Caps how wide the live words grow, where a title shares the line (the horizontal name row).
    var maxWordsWidth: CGFloat?

    var body: some View {
        switch content.detail {
        case .live(let timer, let words):
            HStack(spacing: 3) {
                Text(verbatim: "\(timer) ·").foregroundStyle(DS.Colors.destructiveText).fixedSize()
                if let words {
                    Text(verbatim: words).lineLimit(1).truncationMode(.head).frame(maxWidth: maxWordsWidth, alignment: .leading)
                }
            }
            .font(PickyHUDTypography.meta)
            .monospacedDigit()
            .foregroundStyle(DS.Colors.textSecondary)
        case .said(let timer, let words):
            HStack(spacing: 3) {
                Text(verbatim: "\(timer) ·").fixedSize()
                Text(verbatim: words).lineLimit(1).truncationMode(.head).frame(maxWidth: maxWordsWidth, alignment: .leading)
            }
            .font(PickyHUDTypography.meta)
            .monospacedDigit()
            .foregroundStyle(content.tone.detailColor)
        case .text(let copy):
            Text(verbatim: copy.text)
                .font(PickyHUDTypography.meta)
                .monospacedDigit()
                .foregroundStyle(content.tone.detailColor)
                .lineLimit(1)
        }
    }
}

// MARK: - Vertical dock

/// One dock row. The label lane shows the title and the detail line (a row that needs an answer shows the line at every size).
/// Pointing at a row only darkens its tint. On a row that has buttons they take the label lane while the pointer is over it, the way
/// the ringing alarm's do; a click on the glyph side, or anywhere on a row without buttons, opens what handles the meeting.
struct PickyHUDDockMeetingRow: View {
    let presentation: PickyHUDDockMeetingPresentation
    let metrics: PickyHUDDockMetrics
    @Environment(\.pickyDockCompactLayout) private var compactLayout
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockMeetingRowRenderHover) private var renderHover
    @State private var isHovered = false

    private var layout: PickyHUDDockCompactLayout {
        compactLayout ?? PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
    }

    var body: some View {
        let content = PickyHUDDockMeetingPolicy.content(for: presentation)
        let showsButtons = (isHovered || renderHover) && layout.showsLabels && !content.buttons.isEmpty
        PickyHUDDockCompactLanes(layout: layout) {
            PickyHUDDockMeetingGlyph(content: content, side: metrics.rowGlyphSide + 7)
        } label: {
            ZStack(alignment: .leading) {
                // The words never take the click: it goes to the row, which opens the meeting.
                labelLines(content)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .opacity(showsButtons ? 0 : 1)
                    .allowsHitTesting(false)
                if showsButtons {
                    PickyHUDDockMeetingButtons(presentation: presentation, content: content, height: metrics.rowActionSide + 4, fills: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
            .opacity(layout.showsLabels ? 1 : 0)
            .allowsHitTesting(layout.showsLabels && showsButtons)
        }
        .frame(height: PickyHUDDockMeetingLayout.rowHeight(metrics: metrics, fontScale: fontScale, needsDetailLine: content.needsDetailLine))
        // The tint is drawn above `openBody`; a filled shape takes clicks, so it must let them through to the row's button.
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(content.tone.tint.opacity(layout.showsLabels ? (isHovered || renderHover ? Self.hoverTint : Self.restingTint) : 0))
                .allowsHitTesting(false)
        )
        .background(openBody)
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .help(PickyHUDDockMeetingPolicy.accessibilityLabel(presentation))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(PickyHUDDockMeetingPolicy.accessibilityLabel(presentation))
        .modifier(PickyHUDDockMeetingAccessibilityActions(presentation: presentation, content: content))
    }

    /// The row's tint at rest and under the pointer: the only feedback of a row without buttons.
    private static let restingTint = 0.10
    private static let hoverTint = 0.20

    /// S and M rows have one line unless the row needs an answer, so the recording's timer shares the title line there; the second
    /// line is shown on L and on every size for a row that asks something.
    @ViewBuilder private func labelLines(_ content: PickyHUDDockMeetingContent) -> some View {
        let showsDetail = metrics.showsRowDetailLine || content.needsDetailLine
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: DS.Spacing.space1) {
                Text(verbatim: content.title)
                    .pickyFont(size: metrics.pickleTitleFontSize, weight: .medium)
                    .foregroundStyle(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if let timer = content.alwaysTimer ?? (showsDetail ? nil : content.compactTimer) {
                    Spacer(minLength: 0)
                    Text(verbatim: timer)
                        .font(PickyHUDTypography.meta)
                        .monospacedDigit()
                        .foregroundStyle(content.tone == .recording ? DS.Colors.destructiveText : DS.Colors.textSecondary)
                        .fixedSize()
                }
            }
            if showsDetail {
                PickyHUDDockMeetingDetailLine(content: content)
            }
        }
    }

    /// The row body: a click anywhere the buttons are not opens what handles the meeting.
    private var openBody: some View {
        Button(action: presentation.onOpen) { Rectangle().fill(Color.clear).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityHidden(true)
    }
}

/// VoiceOver gets the row's buttons and "Open" as named actions, since the visible buttons only exist while hovering.
private struct PickyHUDDockMeetingAccessibilityActions: ViewModifier {
    let presentation: PickyHUDDockMeetingPresentation
    let content: PickyHUDDockMeetingContent

    func body(content view: Content) -> some View {
        content.allActions.reduce(AnyView(view)) { partial, spec in
            AnyView(partial.accessibilityAction(named: Text(verbatim: spec.title.text)) { presentation.perform(spec.role) })
        }
    }
}

// MARK: - Horizontal dock

/// The glyph cell at the start of the horizontal rail. A click opens the meeting card.
struct PickyHUDDockMeetingCell: View {
    let presentation: PickyHUDDockMeetingPresentation
    let side: CGFloat

    var body: some View {
        let content = PickyHUDDockMeetingPolicy.content(for: presentation)
        Button(action: presentation.onOpen) {
            PickyHUDDockMeetingGlyph(content: content, side: (side * 0.6).rounded())
                .frame(width: side, height: side)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(PickyHUDDockMeetingPolicy.accessibilityLabel(presentation))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(PickyHUDDockMeetingPolicy.accessibilityLabel(presentation))
        .modifier(PickyHUDDockMeetingAccessibilityActions(presentation: presentation, content: content))
    }
}

/// Name row content while the meeting is the preview target: title and phase line (a click opens the meeting), then the buttons of a row
/// that needs an answer. Empty once the row is gone.
struct PickyHUDDockMeetingNameRow: View {
    let presentation: PickyHUDDockMeetingPresentation?
    let metrics: PickyHUDDockMetrics

    var body: some View {
        if let presentation { rowContent(presentation) } else { Spacer(minLength: 0) }
    }

    private func rowContent(_ presentation: PickyHUDDockMeetingPresentation) -> some View {
        let content = PickyHUDDockMeetingPolicy.content(for: presentation)
        return HStack(spacing: DS.Spacing.space2) {
            // The title and the phase line open the meeting, like the cell and the vertical row.
            Button(action: presentation.onOpen) {
                HStack(spacing: DS.Spacing.space2) {
                    Text(verbatim: content.title)
                        .pickyFont(size: metrics.pickleTitleFontSize, weight: .semibold)
                        .foregroundStyle(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .layoutPriority(1)
                    if let timer = content.alwaysTimer {
                        Text(verbatim: timer).font(PickyHUDTypography.meta).monospacedDigit().foregroundStyle(DS.Colors.destructiveText).fixedSize()
                    }
                    // design-token-exception: leaves the title room on a name row that is only as wide as the rail.
                    // The line keeps its words before the buttons take more than their icons (no step drops a button).
                    PickyHUDDockMeetingDetailLine(content: content, maxWordsWidth: 160)
                        .layoutPriority(1)
                    Spacer(minLength: DS.Spacing.space1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(content.title)
            if !content.buttons.isEmpty {
                PickyHUDDockMeetingButtons(presentation: presentation, content: content, height: metrics.rowActionSide + 4)
            }
        }
    }
}
