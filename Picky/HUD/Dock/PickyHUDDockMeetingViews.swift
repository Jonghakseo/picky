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
    /// The last step failed. `retry` is what the button does: write the notes again, or transcribe again.
    case failed(retry: PickyHUDDockMeetingRetry)
    /// A planned meeting is about to start (or just did). `minutes` is how many whole minutes remain, 0 once it is due or past;
    /// `hasBriefing` says its briefing post exists, so the row can open it.
    case upcoming(minutes: Int, startsAt: Date, hasBriefing: Bool)
    /// A call app started using the microphone while nothing records: asks whether to record it. `appName` is the app's name.
    case detectedCall(appName: String)
}

/// What the dock's retry button of a failed meeting does.
enum PickyHUDDockMeetingRetry: Equatable {
    /// The meeting has a transcript: summarize it again.
    case summarize
    /// It has none: transcribe the recording again.
    case transcribe
}

/// What the dock shows for the current meeting.
struct PickyHUDDockMeetingPresentation {
    let meetingID: String
    let title: String
    let phase: PickyHUDDockMeetingPhase
    let onOpen: () -> Void
    let onStop: () -> Void
    let onDismiss: () -> Void
    /// Handover: keep recording the current meeting.
    let onContinue: () -> Void
    /// Handover: end this recording and record the next meeting.
    let onSwitch: () -> Void
    /// Failed: try the failed step again.
    let onRetry: () -> Void
    /// Upcoming and detected call: start recording this meeting or call.
    let onStart: () -> Void
    /// Upcoming: open the briefing post in the mailbox.
    let onBriefing: () -> Void

    init(
        meetingID: String,
        title: String,
        phase: PickyHUDDockMeetingPhase,
        onOpen: @escaping () -> Void = {},
        onStop: @escaping () -> Void = {},
        onDismiss: @escaping () -> Void = {},
        onContinue: @escaping () -> Void = {},
        onSwitch: @escaping () -> Void = {},
        onRetry: @escaping () -> Void = {},
        onStart: @escaping () -> Void = {},
        onBriefing: @escaping () -> Void = {}
    ) {
        self.meetingID = meetingID
        self.title = title
        self.phase = phase
        self.onOpen = onOpen
        self.onStop = onStop
        self.onDismiss = onDismiss
        self.onContinue = onContinue
        self.onSwitch = onSwitch
        self.onRetry = onRetry
        self.onStart = onStart
        self.onBriefing = onBriefing
    }

    func perform(_ role: PickyHUDDockMeetingButtonRole) {
        switch role {
        case .open: onOpen()
        case .stop: onStop()
        case .dismiss: onDismiss()
        case .continueRecording: onContinue()
        case .switchRecording: onSwitch()
        case .retry: onRetry()
        case .start: onStart()
        case .briefing: onBriefing()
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
}

enum PickyHUDDockMeetingButtonRole: Equatable {
    case open
    case stop
    case dismiss
    case continueRecording
    case switchRecording
    case retry
    case start
    case briefing
}

struct PickyHUDDockMeetingButton: Equatable {
    let role: PickyHUDDockMeetingButtonRole
    let title: PickyMeetingCopy
    let isProminent: Bool
    /// Ends something (the recording): drawn red instead of Action Blue.
    let isDestructive: Bool
}

/// The row's second line.
enum PickyHUDDockMeetingDetail: Equatable {
    /// "23:41 · words": the timer keeps its width, the words truncate at the head.
    case live(timer: String, words: String?)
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
    let buttons: [PickyHUDDockMeetingButton]
    /// Actions that have no room on the row but are still there: the context menu and VoiceOver list them after the buttons.
    var extraActions: [PickyHUDDockMeetingButton] = []

    var allActions: [PickyHUDDockMeetingButton] { buttons + extraActions }
}

enum PickyHUDDockMeetingPolicy {
    static func content(for presentation: PickyHUDDockMeetingPresentation) -> PickyHUDDockMeetingContent {
        // A click on the row (or the rail's cell) opens the meeting, so "Open" is not a button. "End" is not one either: a stray click
        // there would end a meeting by mistake. The card the row opens ends it; the context menu and VoiceOver keep both.
        let open = button(.open, "meeting.dock.open", prominent: false)
        let stop = button(.stop, "meeting.dock.stop", prominent: true, destructive: true)
        let dismiss = button(.dismiss, "common.dismiss", prominent: false)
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
                    button(.continueRecording, "meeting.dock.continue", prominent: false),
                    button(.switchRecording, "meeting.dock.switch", prominent: true),
                ])
        case .summarizing:
            return PickyHUDDockMeetingContent(
                tone: .accent, glyph: .summarizing, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.summarizing")), compactTimer: nil, buttons: [dismiss], extraActions: [open])
        case .waitingApp:
            return PickyHUDDockMeetingContent(
                tone: .caution, glyph: .waiting, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.waitingApp")), compactTimer: nil, buttons: [dismiss], extraActions: [open])
        case .groqWait(let resumeAt):
            return PickyHUDDockMeetingContent(
                tone: .caution, glyph: .waiting, title: title,
                detail: .text(PickyMeetingCopy("meeting.dock.groqWait", .string(PickyMeetingTimeFormat.clock(resumeAt)))),
                compactTimer: nil, buttons: [dismiss], extraActions: [open])
        case .failed(let retry):
            let key = retry == .summarize ? "meeting.dock.failed.summarize" : "meeting.dock.failed.transcribe"
            let retryKey = retry == .summarize ? "meeting.dock.retry.summarize" : "meeting.dock.retry.transcribe"
            return PickyHUDDockMeetingContent(
                tone: .warning, glyph: .failed, title: title,
                detail: .text(PickyMeetingCopy(key)), compactTimer: nil,
                buttons: [dismiss, button(.retry, retryKey, prominent: true)])
        case .upcoming(let minutes, _, let hasBriefing):
            let detail = Self.upcomingDetail(minutes: minutes, hasBriefing: hasBriefing)
            let start = button(.start, "meeting.dock.startRecording", prominent: true)
            // With a briefing the row offers it (the other button is the one that matters); closing the row has no room then.
            return hasBriefing
                ? PickyHUDDockMeetingContent(
                    tone: .accent, glyph: .upcoming, title: title, detail: .text(detail), compactTimer: nil,
                    buttons: [button(.briefing, "meeting.dock.briefing", prominent: false), start], extraActions: [dismiss])
                : PickyHUDDockMeetingContent(
                    tone: .accent, glyph: .upcoming, title: title, detail: .text(detail), compactTimer: nil, buttons: [dismiss, start])
        case .detectedCall(let appName):
            return PickyHUDDockMeetingContent(
                tone: .accent, glyph: .call, title: PickyMeetingCopy("meeting.dock.detected.title", .string(appName)).text,
                detail: .text(PickyMeetingCopy("meeting.dock.detected")), compactTimer: nil,
                buttons: [button(.dismiss, "meeting.dock.detected.dismiss", prominent: false), button(.start, "meeting.dock.startRecording", prominent: true)])
        case .ready(let actionCount):
            let detail = actionCount > 0
                ? PickyMeetingCopy("meeting.dock.ready", .count(actionCount))
                : PickyMeetingCopy("meeting.dock.ready.none")
            return PickyHUDDockMeetingContent(
                tone: .success, glyph: .ready, title: title, detail: .text(detail), compactTimer: nil,
                buttons: [dismiss], extraActions: [open])
        }
    }

    /// "10분 뒤 시작 · 브리핑 있어요": how long until the meeting, and whether it has a briefing.
    static func upcomingDetail(minutes: Int, hasBriefing: Bool) -> PickyMeetingCopy {
        if minutes <= 0 { return PickyMeetingCopy(hasBriefing ? "meeting.dock.upcoming.now.briefing" : "meeting.dock.upcoming.now") }
        return PickyMeetingCopy(hasBriefing ? "meeting.dock.upcoming.briefing" : "meeting.dock.upcoming", .count(minutes))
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
        case .text(let copy): copy.text
        }
    }

    private static func button(
        _ role: PickyHUDDockMeetingButtonRole, _ key: String, prominent: Bool, destructive: Bool = false
    ) -> PickyHUDDockMeetingButton {
        PickyHUDDockMeetingButton(role: role, title: PickyMeetingCopy(key), isProminent: prominent, isDestructive: destructive)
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
    /// Length the row adds to the rail's primary axis. The same row (or cell) and separator as the alarm's.
    static func length(dockSide: PickyHUDDockSide, metrics: PickyHUDDockMetrics, fontScale: CGFloat) -> CGFloat {
        PickyHUDDockAlarmLayout.length(dockSide: dockSide, metrics: metrics, fontScale: fontScale)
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
        case .recording, .attention: "mic.fill"
        case .paused: "pause.fill"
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
                case .recording:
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

/// The buttons of the current phase, like the mail row's. In a lane too narrow
/// for the full labels (the S dock) they shrink their padding and text instead of spilling out of the row.
struct PickyHUDDockMeetingButtons: View {
    let presentation: PickyHUDDockMeetingPresentation
    let content: PickyHUDDockMeetingContent
    let height: CGFloat
    var fills = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            buttons(isCompact: false)
            buttons(isCompact: true)
        }
    }

    private func buttons(isCompact: Bool) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            ForEach(content.buttons, id: \.role) { spec in
                button(spec, isCompact: isCompact)
            }
        }
    }

    private func button(_ spec: PickyHUDDockMeetingButton, isCompact: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        let title = spec.title.text
        let fill: Color = spec.isProminent ? (spec.isDestructive ? DS.Colors.destructive : DS.Colors.accent) : DS.Colors.surface3
        return Button { presentation.perform(spec.role) } label: {
            Text(verbatim: title)
                .lineLimit(1)
                .minimumScaleFactor(isCompact ? 0.7 : 1)
                .fixedSize(horizontal: !isCompact, vertical: false)
                .pickyFont(size: isCompact ? 10 : 11, weight: .semibold, design: .rounded)
                .foregroundStyle(spec.isProminent ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
                .padding(.horizontal, isCompact ? DS.Spacing.space1 : DS.Spacing.space2)
                .frame(minHeight: height, maxHeight: height)
                .frame(maxWidth: fills || isCompact ? .infinity : nil)
                .background(shape.fill(fill))
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .hoverAffordance()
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

/// One dock row. The label lane shows the title (and on L the detail line); while the pointer is over the row the phase's
/// buttons join it at the trailing end. A click anywhere else on the row opens the meeting card.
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
        PickyHUDDockCompactLanes(layout: layout) {
            PickyHUDDockMeetingGlyph(content: content, side: metrics.rowGlyphSide + 7)
        } label: {
            HStack(spacing: DS.Spacing.space1) {
                // The words never take the click: it goes to the row, which opens the meeting.
                // On S and M the timer shares the title line; while the buttons show it steps aside so they keep their full labels.
                labelLines(content, showsCompactTimer: !showsButtons)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .allowsHitTesting(false)
                if showsButtons {
                    PickyHUDDockMeetingButtons(presentation: presentation, content: content, height: metrics.rowActionSide + 4)
                        .fixedSize()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
            .opacity(layout.showsLabels ? 1 : 0)
            .allowsHitTesting(layout.showsLabels && showsButtons)
        }
        .frame(height: metrics.rowHeight(fontScale: fontScale))
        // The tint is drawn above `openBody`; a filled shape takes clicks, so it must let them through to the row's button.
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(content.tone.tint.opacity(layout.showsLabels ? 0.10 : 0))
                .allowsHitTesting(false)
        )
        .background(openBody)
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .help(PickyHUDDockMeetingPolicy.accessibilityLabel(presentation))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(PickyHUDDockMeetingPolicy.accessibilityLabel(presentation))
        .modifier(PickyHUDDockMeetingAccessibilityActions(presentation: presentation, content: content))
        .contextMenu {
            ForEach(content.extraActions, id: \.role) { spec in
                Button(spec.title.text) { presentation.perform(spec.role) }
            }
        }
    }

    /// S and M rows have one line, so the timer shares the title line there; L adds the detail line.
    @ViewBuilder private func labelLines(_ content: PickyHUDDockMeetingContent, showsCompactTimer: Bool) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: DS.Spacing.space1) {
                Text(verbatim: content.title)
                    .pickyFont(size: metrics.pickleTitleFontSize, weight: .medium)
                    .foregroundStyle(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if showsCompactTimer, let timer = content.alwaysTimer ?? (metrics.showsRowDetailLine ? nil : content.compactTimer) {
                    Spacer(minLength: 0)
                    Text(verbatim: timer)
                        .font(PickyHUDTypography.meta)
                        .monospacedDigit()
                        .foregroundStyle(content.tone == .recording ? DS.Colors.destructiveText : DS.Colors.textSecondary)
                        .fixedSize()
                }
            }
            if metrics.showsRowDetailLine {
                PickyHUDDockMeetingDetailLine(content: content)
            }
        }
    }

    private var showsButtons: Bool {
        (isHovered || renderHover) && layout.showsLabels && !PickyHUDDockMeetingPolicy.content(for: presentation).buttons.isEmpty
    }

    /// The row body: a click anywhere the buttons are not opens the meeting card.
    private var openBody: some View {
        Button(action: presentation.onOpen) { Rectangle().fill(Color.clear).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityHidden(true)
    }
}

/// VoiceOver gets the phase's buttons as named actions, since the visible ones only exist while hovering.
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
        .contextMenu {
            ForEach(content.extraActions, id: \.role) { spec in
                Button(spec.title.text) { presentation.perform(spec.role) }
            }
        }
    }
}

/// Name row content while the meeting is the preview target: title and phase line (a click opens the meeting), then the buttons.
/// Empty once the row is gone.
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
                    PickyHUDDockMeetingDetailLine(content: content, maxWordsWidth: 160) // design-token-exception: leaves the title room on a name row that is only as wide as the rail.
                    Spacer(minLength: DS.Spacing.space1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(content.title)
            PickyHUDDockMeetingButtons(presentation: presentation, content: content, height: metrics.rowActionSide + 4)
        }
    }
}
