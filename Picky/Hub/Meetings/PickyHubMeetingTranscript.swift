//
//  PickyHubMeetingTranscript.swift
//  Picky
//
//  The 받아쓰기 tab: the meeting's transcript with time, speaker, and text, a find field that marks the words, a tag under a line
//  where an action was promised, and the picker for another transcript run (shown when there are two or more). Transcribing again
//  is in the detail's "…" menu. Layout and tokens follow the approved mockup (build/render-gallery/meeting-final-src/
//  MeetingFinalMockup.swift, scene 10). A player over the meeting's audio sits above the lines (play, a scrubber with a mark where
//  the find words are said), and a tap on a line's time plays from there. A meeting imported as text has no audio, so no player.
//  While a diarized voice has no name, a line above the lines says to click one; the label of such a voice carries a small chevron.
//  In the narrow pane each line puts its time and speaker above its words, so the words use the full width.
//

import Combine
import SwiftUI

/// Where a search result or a `picky://meeting/<id>?t=` link sends the transcript: which run (nil: the one shown), which line,
/// and the words to mark.
struct PickyHubMeetingTranscriptFocus: Equatable {
    let runID: String?
    let startMs: Int
    let query: String
}

struct PickyHubMeetingTranscriptView: View {
    let summary: PickyMeetingSummary
    let runs: [PickyMeetingTranscriptRun]
    let actions: [PickyMeetingAction]
    /// The meeting's audio files to play, by path. Empty when it has none (imported as text, or the audio was deleted).
    let audioPaths: [String]
    @Binding var focus: PickyHubMeetingTranscriptFocus?
    let isCompact: Bool
    let busy: Set<String>
    /// Whether the run's voices can be named here. A virtual meeting's two voices are named as they speak (the user and the persona).
    var namesVoices = true
    let load: (String?) async throws -> [PickyMeetingSegment]
    let onUseTranscript: (String) -> Void
    /// Copies the `picky://meeting/<id>?t=` link to the moment a line starts.
    var onCopyLink: (Int) -> Void = { _ in }
    /// Says who a voice of a run is: (run, voice, name, is the user). A name and false with an empty name forgets it.
    var onNameVoice: (String, Int, String?, Bool) -> Void = { _, _, _, _ in }
    /// The user leaves the transcript after naming a voice here: the Host writes the notes again with the names now.
    var onLeaveAfterNaming: () -> Void = {}
    /// A voice was named and the notes do not have the name yet: they wait for the user to leave the transcript (the meeting is
    /// `ready`) or are being written (`summarizing`). Said above the lines in place of the hint to name the voices.
    var isRewritingNotes = false
    /// 다시 정리 under the lines: writes the notes again now, from the transcript the meeting shows.
    var onSummarizeAgain: () -> Void = {}

    private enum LoadState: Equatable {
        case loading
        case loaded([PickyMeetingSegment])
        case failed
    }

    private struct LoadKey: Hashable {
        let runID: String?
        let updatedAt: Date
    }

    @State private var pickedRunID: String?
    @State private var loadState = LoadState.loading
    /// The run `loadState` holds the lines of; another run shows the spinner instead of the old lines.
    @State private var loadedRunID: String?
    /// The start of the line a search result pointed at, until the lines it points into are on screen.
    @State private var pendingFocusStart: Int?
    @State private var query = ""
    /// The line a search result pointed at, scrolled to once the transcript is on screen.
    @State private var scrollTarget: Int?
    /// Lines the Host marked as unclear stay out of the list until the switch on the find row shows them.
    @State private var showsUnclear = false
    /// The find row's width and the unclear-lines switch's, measured, to tell whether both fit on one line.
    @State private var findRowWidth: CGFloat = 0
    @State private var unclearSwitchWidth: CGFloat = 0
    /// Held, not observed: the player bar observes it, so the lines are not redrawn ten times a second while it plays.
    @State private var player = PickyMeetingPlayback()
    /// What the lines and the scrubber need of the player, lifted out of it so they change on load only, not on each tick.
    @State private var isPlayerReady = false
    @State private var playerDurationMs = 0
    @FocusState private var isFindFocused: Bool
    @State private var didNameVoice = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shownRun: PickyMeetingTranscriptRun? {
        PickyHubMeetingsPresentation.shownRun(in: runs, picked: pickedRunID, visibleRunID: summary.visibleRunId)
    }

    /// The lines the list shows: the loaded ones, less the unclear ones while they are hidden.
    private var listedSegments: [PickyMeetingSegment] {
        guard case .loaded(let segments) = loadState else { return [] }
        return PickyHubMeetingsPresentation.listedSegments(segments, showsUnclear: showsUnclear)
    }

    private var unclearCount: Int {
        guard case .loaded(let segments) = loadState else { return 0 }
        return PickyHubMeetingsPresentation.unclearLineCount(segments)
    }

    private var finishedRuns: [PickyMeetingTranscriptRun] { runs.filter { $0.state == .done } }

    /// The run the lines belong to, once it is the loaded, finished one: only then can its voices be named.
    private var namingRun: PickyMeetingTranscriptRun? {
        guard namesVoices else { return nil }
        return shownRun.flatMap { run in run.state == .done && run.id == loadedRunID ? run : nil }
    }

    /// What the lines say about their speakers: the notes are being written again with the names, wait for the user to leave the
    /// transcript, or some voice has no name yet.
    @ViewBuilder private var speakerNotice: some View {
        if isRewritingNotes, summary.status == .summarizing {
            PickyHubMeetingRewritingLine().padding(.bottom, DS.Spacing.space2)
        } else if isRewritingNotes {
            speakerNoticeRow("hub.meetings.speaker.pending")
        } else if let namingRun, case .loaded(let segments) = loadState,
                  PickyHubMeetingsPresentation.hasUnnamedVoice(segments, names: { namingRun.voiceName($0) }) {
            speakerNoticeRow("hub.meetings.speaker.hint")
        }
    }

    private func speakerNoticeRow(_ key: PickyL10nKey) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "info.circle")
                .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            Text(l10n: key)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.bottom, DS.Spacing.space2)
    }

    private var isShowingVisibleRun: Bool {
        guard let shownRun else { return true }
        return shownRun.id == summary.visibleRunId
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            findRow.padding(.vertical, DS.Spacing.space2)
            playerBar
            runStatus
            speakerNotice
            transcript
            footer.padding(.top, DS.Spacing.space2)
        }
        .task(id: LoadKey(runID: shownRun?.id, updatedAt: summary.updatedAt)) { await reload() }
        .onChange(of: audioPaths, initial: true) { _, paths in player.load(paths: paths) }
        .onReceive(player.$isReady.removeDuplicates()) { isPlayerReady = $0 }
        .onReceive(player.$durationMs.removeDuplicates()) { playerDurationMs = $0 }
        .onDisappear {
            player.stop()
            if didNameVoice { onLeaveAfterNaming() }
        }
        .onChange(of: focus, initial: true) { _, newFocus in applyFocus(newFocus) }
    }

    // MARK: - Find

    /// The find field, and at the row's end the switch that shows the unclear lines: it filters the list below, as the find does. A
    /// row too narrow for both puts the switch on a line of its own under the field. One layout switches between the two, so the
    /// field (and its focus) is the same view either way.
    @ViewBuilder private var findRow: some View {
        if unclearCount > 0 {
            let sideBySide = findRowWidth == 0 || findRowWidth >= Self.narrowestFindField + DS.Spacing.space3 + unclearSwitchWidth
            let layout = sideBySide
                ? AnyLayout(HStackLayout(spacing: DS.Spacing.space3))
                : AnyLayout(VStackLayout(alignment: .leading, spacing: DS.Spacing.space2))
            layout {
                findField
                unclearSwitch
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { unclearSwitchWidth = $0 }
                    .frame(maxWidth: .infinity, alignment: sideBySide ? .trailing : .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { findRowWidth = $0 }
        } else {
            HStack(spacing: DS.Spacing.space2) { findField; Spacer(minLength: 0) }
        }
    }

    /// The find field does not get narrower than this beside the switch; below it the switch moves under the field.
    private static let narrowestFindField: CGFloat = 200

    private var findField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").pickyFont(size: PickyHubTheme.Typography.glyph).accessibilityHidden(true)
            TextField(L10n.t("hub.meetings.transcript.find"), text: $query)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($isFindFocused)
                .accessibilityLabel(Text(l10n: "hub.meetings.transcript.find"))
            if case .loaded = loadState, !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(verbatim: L10n.t("hub.meetings.transcript.matches", PickyHubMeetingsPresentation.matchCount(listedSegments, query: query)))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
            }
        }
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
        .pickyHubInputChrome(isFocused: isFindFocused)
        .frame(maxWidth: 260)
    }

    /// "알아듣기 어려운 줄 표시 N개": the lines the Host left out of the notes and search are hidden until this is on, then shown dimmed.
    /// The label says what turning it on does and the count stays the same both ways; the switch shows which way it is.
    private var unclearSwitch: some View {
        HStack(spacing: DS.Spacing.space2) {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: "questionmark.circle")
                    .pickyFont(size: PickyHubTheme.Typography.glyph)
                    .accessibilityHidden(true)
                Text(l10n: "hub.meetings.transcript.unclear.toggle")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                Text(verbatim: L10n.t("hub.meetings.transcript.unclear.count", unclearCount))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
            }
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize()
            .accessibilityHidden(true)
            Toggle(L10n.t("hub.meetings.transcript.unclear.toggle"), isOn: $showsUnclear)
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
                .controlSize(.mini)
                .accessibilityValue(Text(verbatim: L10n.t("hub.meetings.transcript.unclear.count", unclearCount)))
        }
        .fixedSize()
        .help(L10n.t("hub.meetings.transcript.unclear.help"))
    }

    // MARK: - Player

    @ViewBuilder private var playerBar: some View {
        if !audioPaths.isEmpty {
            let segments = listedSegments
            // Computed here, where a tick of the player does not redraw: only new lines, find words, or length change the marks.
            let marks = PickyHubMeetingsPresentation.hitMarks(segments, query: query, durationMs: playerDurationMs)
            PickyHubMeetingPlayerBar(player: player, marks: marks)
                .padding(.bottom, DS.Spacing.space2)
        }
    }

    // MARK: - Runs that are not done

    /// A transcript that is being made again, or failed: said above the text, which stays the one the meeting shows.
    @ViewBuilder private var runStatus: some View {
        if let latest = runs.max(by: { $0.createdAt < $1.createdAt }), latest.state != .done {
            Group {
                switch latest.state {
                case .queued, .running:
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(verbatim: L10n.t("hub.meetings.transcript.running", PickyHubMeetingsPresentation.transcriberName(latest.transcriber)))
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    }
                case .failed:
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.meetings.transcript.failed", PickyHubMeetingsPresentation.transcriberName(latest.transcriber)))
                case .done:
                    EmptyView()
                }
            }
            .padding(.bottom, DS.Spacing.space2)
        }
    }

    // MARK: - Transcript

    @ViewBuilder private var transcript: some View {
        switch loadState {
        case .loading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(l10n: "hub.meetings.transcript.loading")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Spacer(minLength: 0)
        case .failed:
            PickyHubInlineStatus(tone: .error, message: L10n.t("hub.meetings.transcript.loadFailed"), actionTitle: "hub.meetings.transcript.retry") {
                Task { await reload() }
            }
            Spacer(minLength: 0)
        case .loaded(let segments):
            // A transcript that is only unclear lines is not an empty one: the switch on the find row still has them.
            if segments.isEmpty {
                emptyText("hub.meetings.transcript.none")
            } else {
                lines(listedSegments)
            }
        }
    }

    private func emptyText(_ key: PickyL10nKey) -> some View {
        VStack(alignment: .leading) {
            Text(l10n: key)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func lines(_ segments: [PickyMeetingSegment]) -> some View {
        let tags = PickyHubMeetingsPresentation.actionTags(segments: segments, actions: actions)
        let longest = PickyHubMeetingsPresentation.longestPosition(durationMs: summary.durationMs, segments: segments)
        let clockSample = PickyHubMeetingsPresentation.clockWidthSample(inMeetingOf: longest)
        // A time seeks only once the audio has opened; until then (or when it cannot open) it is only a label.
        let canSeek = isPlayerReady
        let namingRun = namingRun
        let nameChoices = PickyHubMeetingsPresentation.voiceNameChoices(summary.people)
        let rewritesNotes = namingRun.map { PickyHubMeetingsPresentation.namingRewritesNotes(summary, runID: $0.id) } ?? false
        return ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
                        PickyHubMeetingSegmentRow(
                            segment: segment,
                            query: query,
                            tags: tags[index] ?? [],
                            isEmphasized: scrollTarget == index,
                            isCompact: isCompact,
                            clock: PickyHubMeetingsPresentation.clock(milliseconds: segment.startMs, inMeetingOf: longest),
                            clockSample: clockSample,
                            onSeek: canSeek ? { player.seek(toMs: segment.startMs); player.play() } : nil,
                            onCopyLink: { onCopyLink(segment.startMs) },
                            voiceName: segment.voice.flatMap { namingRun?.voiceName($0) ?? shownRun?.voiceName($0) },
                            nameChoices: nameChoices,
                            rewritesNotes: rewritesNotes,
                            onNameVoice: namingRun.flatMap { run in
                                segment.voice.map { voice in { name, isMe in
                                    didNameVoice = true
                                    onNameVoice(run.id, voice, name, isMe)
                                } }
                            }
                        )
                        .id(index)
                    }
                }
            }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { proxy.scrollTo(target, anchor: .center) }
            }
        }
    }

    // MARK: - Footer

    private var footer: some View {
        VStack(alignment: .leading, spacing: 6) {
            if PickyHubMeetingsPresentation.showsRunChoice(runs) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { shownLabel; runPicker; Spacer(minLength: 0) }
                    VStack(alignment: .leading, spacing: 4) { shownLabel; runPicker }
                }
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if !isShowingVisibleRun, let shownRun {
                    PickyHubButton(
                        title: "hub.meetings.transcript.use",
                        role: .secondary,
                        systemImage: "checkmark",
                        isBusy: busy.contains(PickyHubMeetingsBusy.useTranscript)
                    ) { onUseTranscript(shownRun.id) }
                    .fixedSize()
                } else if PickyHubMeetingsPresentation.canSummarizeAgain(summary) || summary.status == .summarizing {
                    // The notes are written from the transcript the meeting shows, so the button is offered only on that one.
                    PickyHubButton(
                        title: "hub.meetings.context.resummarize",
                        role: .secondary,
                        systemImage: "text.badge.checkmark",
                        isBusy: busy.contains(PickyHubMeetingsBusy.retry) || summary.status == .summarizing,
                        action: onSummarizeAgain
                    )
                    .fixedSize()
                }
                Spacer(minLength: 0)
            }
        }
    }

    private var shownLabel: some View {
        Text(l10n: "hub.meetings.transcript.shown")
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .lineLimit(1)
            .fixedSize()
    }

    private var runPicker: some View {
        PickyHubMenuPicker(
            title: L10n.t("hub.meetings.transcript.shown"),
            selection: Binding(get: { shownRun?.id ?? "" }, set: { pickedRunID = $0 }),
            options: finishedRuns.sorted { $0.createdAt > $1.createdAt }.map { .init(value: $0.id, title: runTitle($0)) }
        )
        .pickyHubSettingsMenuWidth(isCompact ? 170 : PickyHubSettingsLayout.modelMenuWidth)
    }

    private func runTitle(_ run: PickyMeetingTranscriptRun) -> String {
        var title = "\(PickyHubMeetingsPresentation.transcriberName(run.transcriber)) · \(PickyHubMeetingsPresentation.timeOfDay(run.finishedAt ?? run.createdAt))"
        if run.id == summary.visibleRunId { title += " · \(L10n.t("hub.meetings.transcript.inUse"))" }
        return title
    }

    // MARK: - Loading

    private func reload() async {
        let runID = shownRun?.id
        // A meeting that has not been recorded yet has no transcript to ask for.
        if summary.status == .planned || summary.status == .recording || summary.status == .paused {
            loadState = .loaded([])
            return
        }
        if runID != loadedRunID { loadState = .loading }
        do {
            let segments = try await load(runID)
            guard !Task.isCancelled else { return }
            loadedRunID = runID
            loadState = .loaded(segments)
            resolveScrollTarget(in: segments)
        } catch {
            guard !Task.isCancelled else { return }
            loadState = .failed
        }
    }

    private func applyFocus(_ newFocus: PickyHubMeetingTranscriptFocus?) {
        guard let newFocus else { return }
        if let runID = newFocus.runID, runs.contains(where: { $0.id == runID }) { pickedRunID = runID }
        query = newFocus.query
        pendingFocusStart = newFocus.startMs
        if case .loaded(let segments) = loadState, loadedRunID == (newFocus.runID ?? shownRun?.id) { resolveScrollTarget(in: segments) }
        focus = nil
    }

    /// Scrolls to the line a search result pointed at, once the lines it points into are on screen.
    private func resolveScrollTarget(in segments: [PickyMeetingSegment]) {
        guard let start = pendingFocusStart else { return }
        pendingFocusStart = nil
        let listed = PickyHubMeetingsPresentation.listedSegments(segments, showsUnclear: showsUnclear)
        scrollTarget = listed.firstIndex { $0.startMs == start } ?? listed.lastIndex { $0.startMs <= start }
    }
}

/// One line of the transcript.
private struct PickyHubMeetingSegmentRow: View {
    let segment: PickyMeetingSegment
    let query: String
    let tags: [PickyMeetingAction]
    let isEmphasized: Bool
    let isCompact: Bool
    /// The line's time, written the way every time of this meeting is, and the same time with zeros: the column is as wide as it.
    let clock: String
    let clockSample: String
    /// Plays from this line. Nil when there is no audio to play, so the time is only a label.
    let onSeek: (() -> Void)?
    let onCopyLink: () -> Void
    /// Who the line's voice is, as the user named it.
    var voiceName: PickyMeetingVoiceName? = nil
    /// The attendee names the speaker menu offers.
    var nameChoices: [String] = []
    /// Naming the voice writes the notes again.
    var rewritesNotes = false
    /// Names the line's voice (name, is the user). Nil when the line has no voice or its run cannot be named.
    var onNameVoice: ((String?, Bool) -> Void)? = nil
    @State private var isHovering = false
    @State private var didCopyLink = false
    @State private var isNaming = false
    @State private var isHoveringSpeaker = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if isCompact {
                // The narrow pane gives the words the whole width: time and speaker sit on a line of their own above them.
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        timeLabel
                        if let speaker { speakerLabel(speaker) }
                        Spacer(minLength: 0)
                        copyLinkButton
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        lineText
                        suspectMark
                        Spacer(minLength: 0)
                    }
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    timeLabel
                    if let speaker { speakerLabel(speaker) }
                    lineText
                    suspectMark
                    Spacer(minLength: 0)
                    copyLinkButton
                }
            }
            ForEach(tags) { action in
                HStack(spacing: 4) {
                    Image(systemName: "checklist").pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold).accessibilityHidden(true)
                    Text(verbatim: L10n.t("hub.meetings.transcript.actionTag", action.title)).lineLimit(1).truncationMode(.tail)
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .padding(.leading, tagIndent)
            }
        }
        .padding(.vertical, DS.Spacing.space2)
        .padding(.horizontal, DS.Spacing.space2)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous).fill(isEmphasized || !tags.isEmpty ? PickyHubTheme.Colors.actionTint : Color.clear))
        .onHover { isHovering = $0 }
    }

    private var speaker: String? {
        PickyHubMeetingsPresentation.speakerLabel(segment.speaker, voice: segment.voice, voiceName: voiceName)
    }

    private var lineText: some View {
        Text(PickyHubMeetingHighlight.attributed(segment.text, query: query))
            .pickyFont(size: PickyHubTheme.Typography.body)
            .foregroundColor(segment.suspect == true ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .layoutPriority(1)
            .pickyHubSelectableText()
    }

    @ViewBuilder private var suspectMark: some View {
        if segment.suspect == true {
            Image(systemName: "questionmark.circle")
                .pickyFont(size: PickyHubTheme.Typography.glyph)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .help(L10n.t("hub.meetings.transcript.suspect"))
                .accessibilityLabel(Text(l10n: "hub.meetings.transcript.suspect"))
        }
    }

    /// The speaker column. A diarized voice is a button that opens the menu to say who it is; the name shows in its place. A voice
    /// nobody named yet carries a small chevron, so it reads as a menu; a named one is plain text and still opens the menu.
    @ViewBuilder private func speakerLabel(_ speaker: String) -> some View {
        let isUser = segment.voice == nil ? segment.speaker == .me : voiceName?.isMe == true
        let isUnnamed = segment.voice != nil && !PickyHubMeetingsPresentation.isVoiceNamed(voiceName)
        let text = Text(verbatim: speaker)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
            .foregroundColor(isUser ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
            .lineLimit(1)
            .truncationMode(.tail)
        // The narrow pane has the speaker on its own line, so it takes the room it needs; the wide one keeps a column.
        let width: CGFloat? = isCompact ? nil : (segment.voice == nil ? 36 : 64)
        if let onNameVoice, let voice = segment.voice {
            Button { isNaming = true } label: {
                HStack(spacing: 3) {
                    text.underline(isHoveringSpeaker, color: PickyHubTheme.Colors.textTertiary)
                    if isUnnamed {
                        Image(systemName: "chevron.down")
                            .pickyFont(size: PickyHubTheme.Typography.glyphMark, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .accessibilityHidden(true)
                    }
                }
                .frame(width: width, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { isHoveringSpeaker = $0 }
            .help(L10n.t("hub.meetings.speaker.name.help", speaker as NSString))
            .accessibilityLabel(Text(verbatim: L10n.t("hub.meetings.speaker.name.help", speaker as NSString)))
            .pickyInstantPopover(isPresented: $isNaming, arrowEdge: .bottom) {
                PickyHubMeetingVoiceNameMenu(
                    voice: voice,
                    current: voiceName,
                    choices: nameChoices,
                    rewritesNotes: rewritesNotes,
                    onPick: { name, isMe in
                        isNaming = false
                        onNameVoice(name, isMe)
                    }
                )
            }
        } else {
            text.frame(width: width, alignment: .leading).help(speaker)
        }
    }

    /// Shown while the pointer is on the line (and briefly after a copy). It keeps its room when hidden, so lines do not rewrap on hover.
    private var copyLinkButton: some View {
        Button {
            onCopyLink()
            didCopyLink = true
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.5))
                didCopyLink = false
            }
        } label: {
            Image(systemName: didCopyLink ? "checkmark" : "link")
                .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 18, height: 18)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(isHovering || didCopyLink ? 1 : 0)
        .help(L10n.t("hub.meetings.transcript.copyLink"))
        .accessibilityLabel(Text(l10n: "hub.meetings.transcript.copyLink"))
    }

    /// The time never wraps: a hidden copy of the widest time sets the column, so "1:03:58" has the room "03:58" had.
    private var timeLabel: some View {
        let label = ZStack(alignment: .leading) {
            Text(verbatim: clockSample).hidden()
            Text(verbatim: clock).foregroundColor(PickyHubTheme.Colors.action)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .monospacedDigit()
        .lineLimit(1)
        .fixedSize()
        return Group {
            if let onSeek {
                Button(action: onSeek) { label.contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .help(L10n.t("hub.meetings.transcript.playFrom"))
                    .accessibilityLabel(Text(verbatim: L10n.t("hub.meetings.transcript.playFromTime", clock as NSString)))
            } else {
                label
            }
        }
    }

    /// Under the speaker column: past the time, the speaker, and their gaps (approximate widths; the tag is a hint, not a column). In the
    /// narrow pane the words start at the left edge, and so does the tag.
    private var tagIndent: CGFloat { isCompact ? 0 : 100 }
}

/// "이름을 반영해 정리를 다시 쓰는 중이에요": the notes are being written again because a speaker was named. It shows above the
/// transcript and above the notes, until the new notes arrive.
struct PickyHubMeetingRewritingLine: View {
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(l10n: "hub.meetings.speaker.rewriting")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The player above the lines: play or pause, a scrubber that marks where the find words are said, and the position.
private struct PickyHubMeetingPlayerBar: View {
    @ObservedObject var player: PickyMeetingPlayback
    /// Where the find words are said, as fractions of the recording.
    let marks: [Double]

    var body: some View {
        if player.isReady {
            HStack(spacing: 10) {
                Button { player.togglePlay() } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                        .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textOnAction)
                        .frame(width: 26, height: 26)
                        .background(Circle().fill(PickyHubTheme.Colors.action))
                        .contentShape(Circle())
                }
                .buttonStyle(PickyHubPressStyle())
                .accessibilityLabel(Text(l10n: player.isPlaying ? "hub.meetings.player.pause" : "hub.meetings.player.play"))
                scrubber
                Text(verbatim: PickyHubMeetingsPresentation.playerLabel(positionMs: player.positionMs, durationMs: player.durationMs))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .lineLimit(1)
                    .fixedSize()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
    }

    private var scrubber: some View {
        let fraction = player.durationMs > 0 ? Double(player.positionMs) / Double(player.durationMs) : 0
        return GeometryReader { geometry in
            let width = geometry.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(PickyHubTheme.Colors.barTrack).frame(height: 4)
                Capsule().fill(PickyHubTheme.Colors.action).frame(width: max(0, width * fraction), height: 4)
                ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in
                    Rectangle().fill(PickyHubTheme.Colors.warning).frame(width: 2, height: 10).offset(x: max(0, width * mark - 1))
                }
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { value in
                guard width > 0 else { return }
                player.seek(toFraction: value.location.x / width)
            })
        }
        .frame(height: 26)
        .accessibilityElement()
        .accessibilityLabel(Text(l10n: "hub.meetings.player.position"))
        .accessibilityValue(Text(verbatim: PickyHubMeetingsPresentation.playerLabel(positionMs: player.positionMs, durationMs: player.durationMs)))
        .accessibilityAdjustableAction { direction in
            let step = 10_000
            switch direction {
            case .increment: player.seek(toMs: player.positionMs + step)
            case .decrement: player.seek(toMs: player.positionMs - step)
            @unknown default: break
            }
        }
    }
}

/// Who a voice is, in a popover under its label: 나, an attendee, or a name typed in, and the way back to 화자 N. Picking one writes the
/// notes again with it (the Host does that).
struct PickyHubMeetingVoiceNameMenu: View {
    let voice: Int
    let current: PickyMeetingVoiceName?
    let choices: [String]
    /// Picking one writes the notes again (the run is the one the notes come from), so the menu says so.
    let rewritesNotes: Bool
    /// (name, is the user); a nil name that is not the user forgets who the voice is.
    let onPick: (String?, Bool) -> Void
    @State private var typed = ""
    @FocusState private var isFieldFocused: Bool

    private var trimmed: String { typed.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(l10n: "hub.meetings.speaker.name.title")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .padding(.horizontal, DS.Spacing.space2)
                .padding(.vertical, DS.Spacing.space1)
            row(L10n.t("hub.meetings.speaker.me"), isCurrent: current?.isMe == true) { onPick(nil, true) }
            ForEach(choices, id: \.self) { name in
                row(name, isCurrent: current?.isMe != true && current?.name == name) { onPick(name, false) }
            }
            TextField(L10n.t("hub.meetings.speaker.name.other"), text: $typed)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($isFieldFocused)
                .onSubmit { if !trimmed.isEmpty { onPick(trimmed, false) } }
                .pickyHubInputChrome(isFocused: isFieldFocused)
                .padding(.horizontal, DS.Spacing.space1)
                .padding(.vertical, DS.Spacing.space1)
                .accessibilityLabel(Text(l10n: "hub.meetings.speaker.name.other"))
            if current != nil {
                Divider().padding(.vertical, DS.Spacing.space1)
                row(L10n.t("hub.meetings.speaker.name.clear"), isCurrent: false, isQuiet: true) { onPick(nil, false) }
            }
            if rewritesNotes {
                Text(l10n: "hub.meetings.speaker.name.note")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.top, DS.Spacing.space1)
                    .padding(.bottom, DS.Spacing.space1)
            }
        }
        .padding(DS.Spacing.space1)
        .frame(width: 240)
        .onAppear { if current?.isMe != true, let name = current?.name, !choices.contains(name) { typed = name } }
    }

    private func row(_ title: String, isCurrent: Bool, isQuiet: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(isQuiet ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 12)
                if isCurrent {
                    Image(systemName: "checkmark")
                        .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .accessibilityLabel(Text(l10n: "hub.meetings.speaker.name.current"))
                }
            }
            .padding(.horizontal, DS.Spacing.space2)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
    }
}
