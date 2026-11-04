//
//  PickyHubMeetingTranscript.swift
//  Picky
//
//  The 전사 tab: the meeting's transcript with time, speaker, and text, a find field that marks the words, a tag under a line
//  where an action was promised, the picker for another transcript run, and the way to transcribe again with another
//  transcriber. Layout and tokens follow the approved mockup (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift,
//  scene 10); the audio player of the mockup is not part of this step.
//

import SwiftUI

/// Where a search result sends the transcript: which run, which line, and the words to mark.
struct PickyHubMeetingTranscriptFocus: Equatable {
    let runID: String
    let startMs: Int
    let query: String
}

struct PickyHubMeetingTranscriptView: View {
    let summary: PickyMeetingSummary
    let runs: [PickyMeetingTranscriptRun]
    let actions: [PickyMeetingAction]
    @Binding var focus: PickyHubMeetingTranscriptFocus?
    let isCompact: Bool
    let busy: Set<String>
    let load: (String?) async throws -> [PickyMeetingSegment]
    let onRetranscribe: (String) -> Void
    let onUseTranscript: (String) -> Void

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
    @State private var isRetranscribePresented = false
    @FocusState private var isFindFocused: Bool

    private var shownRun: PickyMeetingTranscriptRun? {
        PickyHubMeetingsPresentation.shownRun(in: runs, picked: pickedRunID, visibleRunID: summary.visibleRunId)
    }

    private var finishedRuns: [PickyMeetingTranscriptRun] { runs.filter { $0.state == .done } }

    private var isShowingVisibleRun: Bool {
        guard let shownRun else { return true }
        return shownRun.id == summary.visibleRunId
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            findRow.padding(.vertical, 10)
            runStatus
            transcript
            footer.padding(.top, 8)
        }
        .task(id: LoadKey(runID: shownRun?.id, updatedAt: summary.updatedAt)) { await reload() }
        .onChange(of: focus, initial: true) { _, newFocus in applyFocus(newFocus) }
    }

    // MARK: - Find

    private var findRow: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").pickyFont(size: 11).accessibilityHidden(true)
                TextField(L10n.t("hub.meetings.transcript.find"), text: $query)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isFindFocused)
                    .accessibilityLabel(Text(l10n: "hub.meetings.transcript.find"))
                if case .loaded(let segments) = loadState, !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(verbatim: L10n.t("hub.meetings.transcript.matches", PickyHubMeetingsPresentation.matchCount(segments, query: query)))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .monospacedDigit()
                }
            }
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .pickyHubInputChrome(isFocused: isFindFocused)
            .frame(maxWidth: 260)
            Spacer(minLength: 0)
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
            .padding(.bottom, 8)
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
            if segments.isEmpty {
                emptyText("hub.meetings.transcript.none")
            } else {
                lines(segments)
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
        return ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
                        PickyHubMeetingSegmentRow(
                            segment: segment,
                            query: query,
                            tags: tags[index] ?? [],
                            isEmphasized: scrollTarget == index,
                            isCompact: isCompact
                        )
                        .id(index)
                    }
                }
            }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(target, anchor: .center) }
            }
        }
    }

    // MARK: - Footer

    private var footer: some View {
        VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { shownLabel; runPicker; Spacer(minLength: 0) }
                VStack(alignment: .leading, spacing: 4) { shownLabel; runPicker }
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
                }
                retranscribeButton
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

    @ViewBuilder private var runPicker: some View {
        if finishedRuns.count > 1 {
            PickyHubMenuPicker(
                title: L10n.t("hub.meetings.transcript.shown"),
                selection: Binding(get: { shownRun?.id ?? "" }, set: { pickedRunID = $0 }),
                options: finishedRuns.sorted { $0.createdAt > $1.createdAt }.map { .init(value: $0.id, title: runTitle($0)) }
            )
            .pickyHubSettingsMenuWidth(isCompact ? 170 : PickyHubSettingsLayout.modelMenuWidth)
        } else if let run = shownRun ?? finishedRuns.first {
            Text(verbatim: PickyHubMeetingsPresentation.transcriberName(run.transcriber))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
        }
    }

    private func runTitle(_ run: PickyMeetingTranscriptRun) -> String {
        var title = "\(PickyHubMeetingsPresentation.transcriberName(run.transcriber)) · \(PickyHubMeetingsPresentation.timeOfDay(run.finishedAt ?? run.createdAt))"
        if run.id == summary.visibleRunId { title += " · \(L10n.t("hub.meetings.transcript.inUse"))" }
        return title
    }

    private var retranscribeButton: some View {
        PickyHubButton(
            title: "hub.meetings.transcript.again",
            role: .secondary,
            systemImage: "arrow.triangle.2.circlepath",
            isBusy: busy.contains(PickyHubMeetingsBusy.retranscribe),
            isEnabled: summary.status != .recording && summary.status != .paused && summary.status != .planned
        ) { isRetranscribePresented = true }
        .fixedSize()
        .pickyInstantPopover(isPresented: $isRetranscribePresented, arrowEdge: .top) {
            PickyHubMeetingTranscriberMenu(
                current: shownRun?.transcriber,
                onPick: { transcriber in
                    isRetranscribePresented = false
                    onRetranscribe(transcriber)
                }
            )
        }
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
        if runs.contains(where: { $0.id == newFocus.runID }) { pickedRunID = newFocus.runID }
        query = newFocus.query
        pendingFocusStart = newFocus.startMs
        if case .loaded(let segments) = loadState, loadedRunID == newFocus.runID { resolveScrollTarget(in: segments) }
        focus = nil
    }

    /// Scrolls to the line a search result pointed at, once the lines it points into are on screen.
    private func resolveScrollTarget(in segments: [PickyMeetingSegment]) {
        guard let start = pendingFocusStart else { return }
        pendingFocusStart = nil
        scrollTarget = segments.firstIndex { $0.startMs == start } ?? segments.lastIndex { $0.startMs <= start }
    }
}

/// One line of the transcript.
private struct PickyHubMeetingSegmentRow: View {
    let segment: PickyMeetingSegment
    let query: String
    let tags: [PickyMeetingAction]
    let isEmphasized: Bool
    let isCompact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: PickyHubMeetingsPresentation.clock(milliseconds: segment.startMs))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .frame(width: 44, alignment: .leading)
                if let speaker = PickyHubMeetingsPresentation.speakerLabel(segment.speaker) {
                    Text(verbatim: speaker)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(segment.speaker == .me ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
                        .frame(width: isCompact ? 30 : 36, alignment: .leading)
                }
                Text(PickyHubMeetingHighlight.attributed(segment.text, query: query))
                    .pickyFont(size: PickyHubTheme.Typography.body)
                    .foregroundColor(segment.suspect == true ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                if segment.suspect == true {
                    Image(systemName: "questionmark.circle")
                        .pickyFont(size: 11)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .help(L10n.t("hub.meetings.transcript.suspect"))
                        .accessibilityLabel(Text(l10n: "hub.meetings.transcript.suspect"))
                }
                Spacer(minLength: 0)
            }
            ForEach(tags) { action in
                HStack(spacing: 4) {
                    Image(systemName: "checklist").font(.system(size: 9.5, weight: .semibold)).accessibilityHidden(true)
                    Text(verbatim: L10n.t("hub.meetings.transcript.actionTag", action.number, action.title)).lineLimit(1).truncationMode(.tail)
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .padding(.leading, isCompact ? 84 : 100)
            }
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 6)
        .background(RoundedRectangle(cornerRadius: 6).fill(isEmphasized || !tags.isEmpty ? PickyHubTheme.Colors.actionTint : Color.clear))
    }
}

/// The transcribers to transcribe again with, in a popover under the button.
struct PickyHubMeetingTranscriberMenu: View {
    let current: String?
    let onPick: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(l10n: "hub.meetings.transcript.again.title")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
            ForEach(PickyHubMeetingsPresentation.transcriberChoices, id: \.self) { transcriber in
                Button { onPick(transcriber) } label: {
                    HStack(spacing: 8) {
                        Text(verbatim: PickyHubMeetingsPresentation.transcriberName(transcriber))
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        Spacer(minLength: 12)
                        if transcriber == current {
                            Text(l10n: "hub.meetings.transcript.inUse")
                                .pickyFont(size: PickyHubTheme.Typography.caption)
                                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        }
                    }
                    .padding(.horizontal, 10)
                    .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PickyHubPressStyle())
            }
        }
        .padding(6)
        .frame(width: 260)
    }
}
