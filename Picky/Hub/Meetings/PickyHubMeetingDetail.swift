//
//  PickyHubMeetingDetail.swift
//  Picky
//
//  The right side of the meetings page: the selected meeting's title and facts, and three tabs. 정리 holds the notes and the
//  action list, 받아쓰기 the transcript (`PickyHubMeetingTranscript.swift`), 정보 the facts and the deletions. A "…" menu on the tab
//  row writes the notes again or transcribes again. What the buttons do
//  is the page's business; this view only draws and reports. Layout and tokens follow the approved mockup
//  (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift, scenes 09 to 12).
//

import SwiftUI

enum PickyHubMeetingDetailTab: Equatable, CaseIterable {
    case notes, transcript, info

    var titleKey: PickyL10nKey {
        switch self {
        case .notes: "hub.meetings.tab.notes"
        case .transcript: "hub.meetings.tab.transcript"
        case .info: "hub.meetings.tab.info"
        }
    }
}

struct PickyHubMeetingDetailView: View {
    struct Actions {
        var retry: (PickyHubMeetingsPresentation.Retry) -> Void
        var setActionDone: (Int, Bool) -> Void
        /// Hands actions to Pickles in the chosen folder; nil is the Host's default folder.
        var handOff: ([Int], String?) -> Void
        var openPickle: (String) -> Void
        var canOpenPickle: (String) -> Bool
        /// The transcript of a run, or of the one the meeting shows when nil.
        var loadTranscript: (String?) async throws -> [PickyMeetingSegment]
        var retranscribe: (String) -> Void
        var useTranscript: (String) -> Void
        var deleteMeeting: () -> Void
        var deleteAudio: () -> Void
        /// Sends a question about this meeting to the main agent. Answers whether it went, so the field can keep the words when not.
        var ask: (String) async -> Bool
        /// Opens the picker of Google calendar events, to link one or change the linked one.
        var linkEvent: () -> Void
        var unlinkEvent: () -> Void
        /// Opens the time editor; a date fills its start (the linked event's, from "일정 시각으로 맞추기").
        var editTime: (Date?) -> Void = { _ in }
        var editAttendees: () -> Void = {}
        /// Opens Hub > Integrations, where Google is connected.
        var connectGoogle: () -> Void = {}
        /// A planned meeting: start recording it now.
        var startRecording: () -> Void = {}
        /// A planned meeting: open its briefing post in the mailbox.
        var openBriefing: () -> Void = {}
        /// A meeting being recorded: open its card in the dock. Nil where the app cannot (renders, tests): the button is left out.
        var openMeetingCard: (() -> Void)? = nil
        /// A planned meeting: record it by itself when it starts.
        var setAutoRecord: (Bool) -> Void = { _ in }
        /// Saves what the user tells about the meeting (empty clears it). It applies to the next summary or transcription.
        /// Answers whether the Host took it, so the editor stays open when not.
        var saveContext: (String) async -> Bool = { _ in false }
        /// Saves the memo; the second value is the memo the editor started from, so lines the card added since are kept.
        var saveMemo: (String, String?) async -> Bool = { _, _ in false }
        /// Writes the notes again from the transcript the meeting shows, with the context and the memo as they are now.
        var summarizeAgain: () -> Void = {}
        /// Copies `picky://meeting/<id>`, with `?t=mm:ss` when a transcript line asked for its own moment.
        var copyLink: (Int?) -> Void = { _ in }
        /// Says who a voice of a transcript run is: (run, voice, name, is the user); the Host writes the notes again with it a minute later.
        var nameVoice: (String, Int, String?, Bool) -> Void = { _, _, _, _ in }
        /// The user left the transcript after naming a voice: the notes the namings scheduled are written now.
        var summarizeScheduled: () -> Void = {}
        /// Gives the meeting a new title. Answers whether the Host took it, so the header can go back to the old one when not.
        var rename: (String) async -> Bool = { _ in false }
    }

    let summary: PickyMeetingSummary
    /// The meeting in full, once the Host answered; the title and the facts above it do not wait for it.
    let detail: PickyMeetingDetail?
    @Binding var tab: PickyHubMeetingDetailTab
    @Binding var transcriptFocus: PickyHubMeetingTranscriptFocus?
    /// At the narrowest window the facts stack and the action chips go under their titles.
    let isCompact: Bool
    /// What is being done for this meeting right now, so its button can show that it is busy.
    let busy: Set<String>
    /// A planned meeting's briefing: written and waiting, in the mailbox, or not written.
    var briefing: PickyHubMeetingsPresentation.BriefingState = .none
    /// The title is being edited in place. The page sets it too, from the list's "이름 바꾸기".
    var isRenaming: Binding<Bool> = .constant(false)
    /// Whether a Google calendar is connected; nil until the page knows. Linking an event needs one.
    var isCalendarConnected: Bool? = nil
    /// The time the page judges by (render galleries and tests); the clock when nil.
    var now: Date? = nil
    /// Whether the 맥락 · 메모 row is open, when the user chose; nil follows the default for the meeting's status.
    var documentsOpen: Binding<Bool?> = .constant(nil)
    /// The document the user just saved, while the offer to write the notes again stands.
    var documentOffer: PickyHubMeetingDocumentKind? = nil
    /// The Host is writing the notes again because the user named a speaker: said above the transcript and above the notes.
    var isRewritingNotes = false
    let actions: Actions
    @State private var didCopyLink = false
    /// What is typed while the title is edited; nil until the first key, so the field opens with the title already in it.
    @State private var titleDraft: String?
    /// The title just saved, shown until the Host's answer brings it back as the meeting's.
    @State private var savedTitle: String?
    @State private var isHoveringTitle = false
    @FocusState private var isTitleFieldFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(.bottom, PickyHubTheme.Spacing.field)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    // MARK: - Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            title
            meta
            HStack(spacing: 4) {
                ForEach(PickyHubMeetingDetailTab.allCases, id: \.self) { candidate in
                    PickyHubMeetingTabButton(titleKey: candidate.titleKey, isSelected: tab == candidate) { tab = candidate }
                }
                Spacer(minLength: 0)
                PickyHubInboxQuietIconButton(title: L10n.t("hub.meetings.copyLink"), systemImage: didCopyLink ? "checkmark" : "link") {
                    actions.copyLink(nil)
                    didCopyLink = true
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.5))
                        didCopyLink = false
                    }
                }
                moreMenu
            }
        }
    }

    /// 다시 정리 and 다시 받아쓰기, which used to sit as buttons under the notes and the transcript. Left out when neither applies.
    @ViewBuilder private var moreMenu: some View {
        let canSummarize = PickyHubMeetingsPresentation.canSummarizeAgain(summary)
        let canTranscribe = PickyHubMeetingsPresentation.canTranscribeAgain(summary, detail: detail)
        if canSummarize || canTranscribe {
            PickyHubMeetingMoreMenu(
                canSummarizeAgain: canSummarize,
                canTranscribeAgain: canTranscribe,
                isBusy: busy.contains(PickyHubMeetingsBusy.retry) || busy.contains(PickyHubMeetingsBusy.retranscribe),
                onSummarizeAgain: actions.summarizeAgain,
                onTranscribeAgain: actions.retranscribe
            )
        }
    }

    private var shownTitle: String { savedTitle ?? summary.title }

    /// The title, which is also where it is renamed: a hover shows a pencil, a click turns it into a field in the same place and font.
    /// Return or leaving the field saves, Esc cancels, and an empty title goes back to the old one.
    @ViewBuilder private var title: some View {
        let shape = RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control - 2, style: .continuous)
        Group {
            if isRenaming.wrappedValue {
                TextField(
                    L10n.t("hub.meetings.event.editor.title.placeholder"),
                    text: Binding(get: { titleDraft ?? shownTitle }, set: { titleDraft = $0 }),
                    axis: .vertical
                )
                    .textFieldStyle(.plain)
                    .lineLimit(1...5)
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // The tabs below take the free height; without this the field is squeezed to one line.
                    .fixedSize(horizontal: false, vertical: true)
                    .focused($isTitleFieldFocused)
                    .onSubmit(commitTitle)
                    .onExitCommand {
                        titleDraft = nil
                        isRenaming.wrappedValue = false
                    }
                    .onChange(of: isTitleFieldFocused) { _, focused in
                        if !focused, isRenaming.wrappedValue { commitTitle() }
                    }
                    .onAppear { isTitleFieldFocused = true }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(shape.fill(PickyHubTheme.Colors.canvas))
                    .overlay(shape.stroke(PickyHubTheme.Colors.border, lineWidth: 1))
                    .pickyHubFocusRing(isFocused: isTitleFieldFocused, cornerRadius: PickyHubTheme.Radius.control - 2)
            } else {
                Button { isRenaming.wrappedValue = true } label: {
                    // The pencil rides on the last line, so a wrapped title keeps it next to its end. It is left out at rest: a hidden
                    // one could still wrap onto a line of its own.
                    (isHoveringTitle
                        ? Text(verbatim: shownTitle + "  ") + Text(Image(systemName: "pencil")).foregroundColor(PickyHubTheme.Colors.textTertiary)
                        : Text(verbatim: shownTitle))
                        .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(shape.fill(isHoveringTitle ? PickyHubTheme.Colors.navHighlight : .clear))
                        .contentShape(shape)
                }
                .buttonStyle(.plain)
                .onHover { isHoveringTitle = $0 }
                .accessibilityLabel(Text(verbatim: shownTitle))
                .accessibilityHint(L10n.t("hub.meetings.rename"))
                .accessibilityAddTraits(.isHeader)
            }
        }
        // The text stays where a plain title would sit; the hover fill and the field's border reach past it.
        .padding(.horizontal, -6)
        .padding(.vertical, -2)
        .onChange(of: summary.title) { _, _ in savedTitle = nil }
    }

    private func commitTitle() {
        guard isRenaming.wrappedValue else { return }
        isRenaming.wrappedValue = false
        defer { titleDraft = nil }
        guard let typed = titleDraft else { return }
        let next = typed.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !next.isEmpty, next != shownTitle else { return }
        savedTitle = next
        Task { @MainActor in
            if await !actions.rename(next) { savedTitle = nil }
        }
    }

    /// When the meeting was and who was there, on one line that wraps at the narrowest window.
    private var meta: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "calendar")
                .pickyFont(size: 11, weight: .medium)
                .accessibilityHidden(true)
            Text(verbatim: PickyHubMeetingsPresentation.headerMeta(summary))
                .fixedSize(horizontal: false, vertical: true)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
    }

    // MARK: - Tabs

    @ViewBuilder private var content: some View {
        switch tab {
        case .notes: notesTab
        case .transcript:
            PickyHubMeetingTranscriptView(
                summary: summary,
                runs: detail?.runs ?? [],
                actions: detail?.actions ?? [],
                audioPaths: PickyHubMeetingsPresentation.hasAudio(summary, detail: detail) ? (detail?.audio.map(\.path) ?? []) : [],
                focus: $transcriptFocus,
                isCompact: isCompact,
                busy: busy,
                load: actions.loadTranscript,
                onUseTranscript: actions.useTranscript,
                onCopyLink: { actions.copyLink($0) },
                onNameVoice: actions.nameVoice,
                onLeaveAfterNaming: actions.summarizeScheduled,
                isRewritingNotes: isRewritingNotes
            )
        case .info: infoTab
        }
    }

    // MARK: - 정리

    private var notesTab: some View {
        VStack(alignment: .leading, spacing: 0) {
            notesScroll
            if summary.status == .ready {
                PickyHubMeetingAskField(ask: actions.ask)
                    .padding(.top, PickyHubTheme.Spacing.related)
            }
        }
    }

    /// What the meeting is doing or why it stopped. A recording one counts its time up, so the banner reads the clock each second.
    @ViewBuilder private var banner: some View {
        if summary.status == .recording {
            TimelineView(.periodic(from: .now, by: 1)) { timeline in
                meetingBanner(PickyHubMeetingsPresentation.banner(summary, now: now ?? timeline.date))
            }
        } else {
            meetingBanner(PickyHubMeetingsPresentation.banner(summary))
        }
    }

    @ViewBuilder private func meetingBanner(_ message: String?) -> some View {
        if let message {
            PickyHubMeetingBanner(
                message: message,
                isWorking: PickyHubMeetingsPresentation.isWorking(summary),
                isFailure: summary.status == .failed,
                retry: PickyHubMeetingsPresentation.retry(for: summary),
                isRetrying: busy.contains(PickyHubMeetingsBusy.retry),
                onRetry: actions.retry,
                onOpenMeetingCard: PickyHubMeetingsPresentation.canOpenMeetingCard(summary) ? actions.openMeetingCard : nil
            )
        }
    }

    private var notesScroll: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                if isRewritingNotes { PickyHubMeetingRewritingLine() }
                // The rewrite line says it already; a second "writing the notes" banner beside it would say it twice.
                if !(isRewritingNotes && summary.status == .summarizing) { banner }
                if summary.interrupted {
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.meetings.interrupted"))
                }
                if summary.status == .planned {
                    // The record window opens ten minutes before the start, so the panel looks at the clock as the page stays open.
                    TimelineView(.periodic(from: .now, by: 20)) { timeline in
                        PickyHubMeetingPlannedPanel(
                            briefing: briefing,
                            control: PickyHubMeetingsPresentation.plannedRecordControl(summary, now: now ?? timeline.date),
                            autoRecord: summary.recordsAutomatically,
                            isStarting: busy.contains(PickyHubMeetingsBusy.start),
                            onOpenBriefing: actions.openBriefing,
                            onSetAutoRecord: actions.setAutoRecord,
                            onStart: actions.startRecording
                        )
                    }
                }
                if let notes = detail?.notes {
                    PickyMainAgentMarkdownText(markdown: notes.summary, density: .reading)
                    if !notes.decisions.isEmpty { decisions(notes.decisions) }
                } else if summary.status == .ready {
                    emptyNote("hub.meetings.notes.empty")
                } else if summary.status == .planned {
                    emptyNote("hub.meetings.notes.planned")
                }
                if let detail, !detail.actions.isEmpty { actionList(detail.actions) }
                if let detail { documents(detail) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, PickyHubTheme.Spacing.field)
            .pickyHubFocusRingClearance()
        }
        .pickyHubFocusRingClearanceOutset()
    }

    /// 맥락 and 메모, on every meeting (a planned one too, to prepare). A meeting with notes folds them into one row under the results;
    /// one without notes yet keeps them open. Saving one on a meeting with notes offers to write the notes again.
    @ViewBuilder
    private func documents(_ detail: PickyMeetingDetail) -> some View {
        let isExpanded = documentsOpen.wrappedValue ?? PickyHubMeetingsPresentation.documentsStartExpanded(summary)
        PickyHubMeetingDocumentsToggleRow(
            isExpanded: isExpanded,
            preview: PickyHubMeetingsPresentation.documentsPreview(context: detail.context, memo: detail.memo),
            onToggle: { documentsOpen.wrappedValue = !isExpanded }
        )
        if isExpanded {
            PickyHubMeetingDocumentSection(
                kind: .context, text: detail.context, isSaving: busy.contains(PickyHubMeetingsBusy.context),
                onSave: { text, _ in await actions.saveContext(text) }
            )
            PickyHubMeetingDocumentSection(
                kind: .memo, text: detail.memo, isSaving: busy.contains(PickyHubMeetingsBusy.memo),
                currentTime: isCapturing ? { [summary] in PickyHubMeetingsPresentation.memoTimeNow(summary, now: Date()) } : nil,
                onSave: actions.saveMemo
            )
        }
        if let documentOffer {
            PickyHubMeetingDocumentOffer(kind: documentOffer, isBusy: busy.contains(PickyHubMeetingsBusy.retry), onSummarizeAgain: actions.summarizeAgain)
        }
    }

    private func emptyNote(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func decisions(_ decisions: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionLabel(L10n.t("hub.meetings.decisions"))
            ForEach(Array(decisions.enumerated()), id: \.offset) { _, decision in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: "•").foregroundColor(PickyHubTheme.Colors.textTertiary)
                    Text(verbatim: decision)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
                .pickyFont(size: PickyHubTheme.Typography.body)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            }
        }
    }

    private func actionList(_ list: [PickyMeetingAction]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionLabel(L10n.t("hub.meetings.actions.title", list.count))
            PickyHubMeetingActionList(
                actions: list,
                isCompact: isCompact,
                canOpenPickle: actions.canOpenPickle,
                onToggleDone: actions.setActionDone,
                onHandOff: { actions.handOff([$0], $1) },
                onOpenPickle: actions.openPickle
            )
        }
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .accessibilityAddTraits(.isHeader)
    }

    // MARK: - 정보

    private var isCapturing: Bool { summary.status == .recording || summary.status == .paused }

    private var infoTab: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                VStack(spacing: 0) {
                    infoRow(
                        "hub.meetings.info.time", value: timeValue,
                        edit: PickyHubMeetingsPresentation.canEditTime(summary) ? .init(title: "hub.meetings.info.time.edit", action: { actions.editTime(nil) }) : nil
                    ) { timeHint }
                    infoRow(
                        "hub.meetings.info.attendees",
                        value: PickyHubMeetingsPresentation.attendeeNames(summary) ?? L10n.t("hub.meetings.info.attendees.none"),
                        isPlaceholder: summary.people.isEmpty,
                        edit: .init(title: summary.people.isEmpty ? "hub.meetings.info.attendees.add" : "hub.meetings.info.attendees.edit", action: actions.editAttendees)
                    )
                    if let transcriber = summary.transcriber {
                        infoRow(
                            "hub.meetings.info.transcriber", value: PickyHubMeetingsPresentation.transcriberName(transcriber),
                            help: PickyHubMeetingsPresentation.transcriberModelID(transcriber)
                        )
                    }
                    infoRow("hub.meetings.info.size", value: sizeValue, showsDivider: false)
                }
                .padding(.horizontal, 12)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
                eventSection
                deleteButtons
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, PickyHubTheme.Spacing.field)
            .pickyHubFocusRingClearance()
        }
        .pickyHubFocusRingClearanceOutset()
    }

    // MARK: Event

    /// The Google calendar event the meeting belongs to: its title and time, and the way to link one, change it, or let it go. Without
    /// a calendar connection there is nothing to link, so the section says where to connect one.
    private var eventSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionLabel(L10n.t("hub.meetings.event.title"))
            VStack(alignment: .leading, spacing: 8) {
                if let event = summary.event {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: event.title)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                        Text(verbatim: [PickyHubMeetingsPresentation.eventWhenText(event), PickyHubMeetingsPresentation.eventOriginLabel(event.origin)]
                            .compactMap { $0 }.joined(separator: " · "))
                            .pickyFont(size: PickyHubTheme.Typography.caption)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    }
                } else {
                    Text(l10n: isCalendarConnected == false ? "hub.meetings.event.notConnected" : "hub.meetings.event.none")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if PickyHubMeetingsPresentation.canEditEvent(summary) { eventButtons }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
        }
    }

    @ViewBuilder private var eventButtons: some View {
        let isBusy = busy.contains(PickyHubMeetingsBusy.event)
        if summary.event == nil, isCalendarConnected == false {
            PickyHubButton(title: "hub.meetings.event.connect", role: .secondary, systemImage: "arrow.up.forward.app", action: actions.connectGoogle)
                .fixedSize()
        } else {
            PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(
                    title: summary.event == nil ? "hub.meetings.event.link" : "hub.meetings.event.change",
                    role: .secondary,
                    systemImage: summary.event == nil ? "link" : "arrow.left.arrow.right",
                    isBusy: isBusy,
                    action: actions.linkEvent
                )
                .fixedSize()
                if summary.event != nil {
                    PickyHubButton(title: "hub.meetings.event.unlink", role: .secondary, systemImage: "minus.circle", isBusy: isBusy, action: actions.unlinkEvent)
                        .fixedSize()
                }
            }
        }
    }

    private var timeValue: String {
        var text = PickyHubMeetingsPresentation.whenText(summary)
        if let duration = summary.durationMs { text += " · \(PickyHubMeetingsPresentation.durationText(milliseconds: duration))" }
        return text
    }

    private var sizeValue: String {
        guard summary.bytes > 0 else { return L10n.t("hub.meetings.info.size.none") }
        return PickyHubMeetingsPresentation.sizeText(summary.bytes)
    }

    /// The quiet button at the end of an info row.
    private struct InfoEdit {
        let title: PickyL10nKey
        let action: () -> Void
    }

    private func infoRow(
        _ key: PickyL10nKey, value: String, isPlaceholder: Bool = false, edit: InfoEdit? = nil, showsDivider: Bool = true, help: String? = nil
    ) -> some View {
        infoRow(key, value: value, isPlaceholder: isPlaceholder, edit: edit, showsDivider: showsDivider, help: help) { EmptyView() }
    }

    private func infoRow<Hint: View>(
        _ key: PickyL10nKey, value: String, isPlaceholder: Bool = false, edit: InfoEdit? = nil, showsDivider: Bool = true, help: String? = nil,
        @ViewBuilder hint: () -> Hint
    ) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.field) {
                Text(l10n: key)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: 72, alignment: .leading)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: value)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(isPlaceholder ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                        .help(help ?? "")
                    hint()
                }
                Spacer(minLength: 8)
                if let edit { infoEditButton(edit) }
            }
            .padding(.vertical, 9)
            if showsDivider { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
        }
    }

    /// A pencil and its word; at the narrowest window only the pencil, with the word kept for VoiceOver.
    private func infoEditButton(_ edit: InfoEdit) -> some View {
        Button(action: edit.action) {
            HStack(spacing: 4) {
                Image(systemName: "pencil")
                    .pickyFont(size: 10, weight: .medium)
                    .accessibilityHidden(true)
                if !isCompact {
                    Text(l10n: edit.title)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                }
            }
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, 6)
            .frame(minHeight: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .help(edit.title.resolved)
        .accessibilityLabel(edit.title.resolved)
    }

    /// When the linked event started at another time than the recording: one tap opens the time editor at the event's start.
    @ViewBuilder private var timeHint: some View {
        if let eventStart = PickyHubMeetingsPresentation.eventStartToOffer(summary) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: L10n.t("hub.meetings.info.time.eventStarts", PickyHubMeetingsPresentation.TimeText.timeText(eventStart)))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                Button { actions.editTime(eventStart) } label: {
                    Text(l10n: "hub.meetings.info.time.useEvent")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var deleteButtons: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(
                    title: "hub.meetings.deleteAudio",
                    role: .secondary,
                    systemImage: "waveform.slash",
                    isBusy: busy.contains(PickyHubMeetingsBusy.deleteAudio),
                    isEnabled: !isCapturing && !(detail?.audio.isEmpty ?? true),
                    action: actions.deleteAudio
                )
                .fixedSize()
                PickyHubButton(
                    title: "hub.meetings.delete",
                    role: .danger,
                    systemImage: "trash",
                    isBusy: busy.contains(PickyHubMeetingsBusy.delete),
                    isEnabled: !isCapturing,
                    action: actions.deleteMeeting
                )
                .fixedSize()
            }
            if isCapturing {
                Text(l10n: "hub.meetings.delete.recordingNote")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The keys the page uses to say which command of a meeting is in flight.
enum PickyHubMeetingsBusy {
    static let retry = "retry"
    static let delete = "delete"
    static let deleteAudio = "deleteAudio"
    static let retranscribe = "retranscribe"
    static let useTranscript = "useTranscript"
    static let event = "event"
    static let time = "time"
    static let attendees = "attendees"
    static let start = "start"
    static let context = "context"
    static let memo = "memo"
    static let rename = "rename"
    static let voiceName = "voiceName"
}

// MARK: - Pieces

/// The "…" at the end of the tab row: write the notes again, or transcribe again with a transcriber of the user's pick. A native
/// menu, so the keyboard and VoiceOver reach it; the transcribers are a submenu.
private struct PickyHubMeetingMoreMenu: View {
    let canSummarizeAgain: Bool
    let canTranscribeAgain: Bool
    let isBusy: Bool
    let onSummarizeAgain: () -> Void
    let onTranscribeAgain: (String) -> Void
    @State private var isHovering = false

    var body: some View {
        Menu {
            if canSummarizeAgain {
                Button(L10n.t("hub.meetings.context.resummarize"), systemImage: "text.badge.checkmark", action: onSummarizeAgain)
            }
            if canTranscribeAgain {
                Menu(L10n.t("hub.meetings.context.retranscribe"), systemImage: "waveform") {
                    ForEach(PickyHubMeetingsPresentation.transcriberChoices, id: \.self) { transcriber in
                        Button(PickyHubMeetingsPresentation.transcriberName(transcriber)) { onTranscribeAgain(transcriber) }
                    }
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(isHovering ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textTertiary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .disabled(isBusy)
        .onHover { isHovering = $0 }
        .help(L10n.t("hub.meetings.moreActions"))
        .accessibilityLabel(Text(l10n: "hub.meetings.moreActions"))
    }
}

private struct PickyHubMeetingTabButton: View {
    let titleKey: PickyL10nKey
    let isSelected: Bool
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Text(l10n: titleKey)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isSelected ? .semibold : .regular)
                .foregroundColor(isSelected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                .padding(.horizontal, 12)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

/// "이 회의에 물어보기": a question about the meeting that goes to the main agent. It keeps the words when the send fails.
private struct PickyHubMeetingAskField: View {
    let ask: (String) async -> Bool
    @State private var draft = ""
    @State private var isSending = false
    @State private var failed = false
    @FocusState private var isFocused: Bool

    private var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isSending }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                TextField(L10n.t("hub.meetings.ask.placeholder"), text: $draft)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isFocused)
                    .onSubmit(send)
                    .accessibilityLabel(Text(l10n: "hub.meetings.ask.placeholder"))
                Button(action: send) {
                    Image(systemName: "arrow.up")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(canSend ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textTertiary)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(canSend ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.navHighlight))
                }
                .buttonStyle(PickyHubPressStyle())
                .disabled(!canSend)
                .accessibilityLabel(Text(l10n: "hub.meetings.ask.send"))
            }
            .pickyHubInputChrome(isFocused: isFocused)
            if failed {
                PickyHubInlineStatus(tone: .error, message: L10n.t("hub.meetings.ask.failed"))
            }
        }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSend else { return }
        isSending = true
        failed = false
        Task { @MainActor in
            let sent = await ask(text)
            isSending = false
            if sent { draft = "" } else { failed = true }
        }
    }
}

/// What the meeting is doing or why it stopped, with the retry when it failed.
private struct PickyHubMeetingBanner: View {
    let message: String
    let isWorking: Bool
    let isFailure: Bool
    let retry: PickyHubMeetingsPresentation.Retry?
    let isRetrying: Bool
    let onRetry: (PickyHubMeetingsPresentation.Retry) -> Void
    /// A meeting being recorded: opens its card in the dock. Nil leaves the button out.
    var onOpenMeetingCard: (() -> Void)? = nil

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            if isWorking {
                ProgressView().controlSize(.small)
            } else {
                Image(systemName: isFailure ? "exclamationmark.circle" : "info.circle")
                    .pickyFont(size: 12, weight: .semibold)
                    .accessibilityHidden(true)
            }
            Text(verbatim: message)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let retry {
                PickyHubButton(
                    title: retry == .summarize ? "hub.meetings.retry.summarize" : "hub.meetings.retry.transcribe",
                    role: .secondary,
                    systemImage: "arrow.clockwise",
                    isBusy: isRetrying
                ) { onRetry(retry) }
                .fixedSize()
            }
            if let onOpenMeetingCard {
                PickyHubButton(title: "hub.meetings.openCard", role: .secondary, systemImage: "arrow.up.right.square", action: onOpenMeetingCard)
                    .fixedSize()
            }
        }
        .foregroundColor(isFailure ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.action)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(isFailure ? PickyHubTheme.Colors.surface : PickyHubTheme.Colors.actionTint))
        .accessibilityElement(children: .contain)
    }
}

/// What a planned meeting offers before it starts: its briefing (a link to the post) and one way to record it. Inside the record
/// window that is the button to start now; before it, the switch that records the meeting by itself when it starts.
struct PickyHubMeetingPlannedPanel: View {
    let briefing: PickyHubMeetingsPresentation.BriefingState
    let control: PickyHubMeetingsPresentation.PlannedRecordControl
    let autoRecord: Bool
    let isStarting: Bool
    let onOpenBriefing: () -> Void
    let onSetAutoRecord: (Bool) -> Void
    let onStart: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let key = briefing.labelKey {
                HStack(spacing: 8) {
                    Image(systemName: "doc.text").pickyFont(size: 11, weight: .medium).accessibilityHidden(true)
                    Text(l10n: key)
                    Spacer(minLength: 0)
                    PickyHubTextLink(title: "hub.meetings.briefing.open", action: onOpenBriefing)
                }
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .padding(.vertical, 10)
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            }
            switch control {
            case .startNow:
                HStack {
                    PickyHubButton(title: "hub.meetings.startRecording", role: .primary, systemImage: "record.circle", isBusy: isStarting, action: onStart)
                        .fixedSize()
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 10)
            case .autoRecordSwitch:
                HStack(spacing: 8) {
                    Image(systemName: "mic").pickyFont(size: 11, weight: .medium).accessibilityHidden(true)
                    Text(l10n: "hub.meetings.autoRecord")
                    Spacer(minLength: 0)
                    Toggle(L10n.t("hub.meetings.autoRecord"), isOn: Binding(get: { autoRecord }, set: onSetAutoRecord))
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.small)
                        .tint(PickyHubTheme.Colors.action)
                }
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .padding(.vertical, 8)
            }
        }
        .padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
    }
}

/// A meeting's actions as one list of rows, the same on the meetings page and in the mailbox post of that meeting.
struct PickyHubMeetingActionList: View {
    let actions: [PickyMeetingAction]
    /// Narrow panes put each row's chip under its title.
    let isCompact: Bool
    let canOpenPickle: (String) -> Bool
    let onToggleDone: (Int, Bool) -> Void
    /// The action's number and the folder its Pickle starts in (nil: the Host's default).
    let onHandOff: (Int, String?) -> Void
    let onOpenPickle: (String) -> Void

    var body: some View {
        VStack(spacing: 0) {
            ForEach(actions) { action in
                PickyHubMeetingActionRow(
                    action: action,
                    isStacked: isCompact,
                    canOpenPickle: action.pickleSessionId.map(canOpenPickle) ?? false,
                    onToggleDone: { onToggleDone(action.number, $0) },
                    onHandOff: { onHandOff(action.number, $0) },
                    onOpenPickle: { if let id = action.pickleSessionId { onOpenPickle(id) } }
                )
                if action.id != actions.last?.id {
                    Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
                }
            }
        }
        .padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
    }
}

struct PickyHubMeetingActionRow: View {
    let action: PickyMeetingAction
    /// Narrow panes put the chip under the quote instead of beside the title.
    let isStacked: Bool
    let canOpenPickle: Bool
    let onToggleDone: (Bool) -> Void
    let onHandOff: (String?) -> Void
    let onOpenPickle: () -> Void

    @Environment(\.pickyHubMeetingHandOffFolders) private var folders
    @State private var isFolderPickerPresented = false
    /// The macOS folder panel this row opened, so it closes when the row goes away.
    @State private var isFolderPanelOpen = false

    private var chip: PickyHubMeetingsPresentation.ActionChip { PickyHubMeetingsPresentation.chip(for: action) }
    private var isFinished: Bool { action.status == .done }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            leading.padding(.top, 1)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: "\(action.number). \(action.title)")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                    .foregroundColor(isFinished ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
                    .strikethrough(isFinished, color: PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                if action.evidenceMs != nil || action.quote != nil { evidence }
                if let reason = action.reason, action.status == .open {
                    Text(verbatim: PickyMeetingFailureCopy.actionReason(reason).text)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.warning)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if isStacked { trailing.padding(.top, 3) }
            }
            Spacer(minLength: 6)
            if !isStacked { trailing }
        }
        .padding(.vertical, 9)
    }

    private var evidence: some View {
        HStack(spacing: 4) {
            if let evidenceMs = action.evidenceMs {
                Text(verbatim: PickyHubMeetingsPresentation.clock(milliseconds: evidenceMs))
                    .monospacedDigit()
                    .lineLimit(1)
                    .fixedSize()
                    .foregroundColor(PickyHubTheme.Colors.action)
            }
            if let quote = action.quote {
                Text(verbatim: "“\(quote)”").lineLimit(1).truncationMode(.tail)
            }
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
    }

    @ViewBuilder private var leading: some View {
        switch action.status {
        case .open:
            if action.reason != nil {
                Image(systemName: "exclamationmark.circle")
                    .font(.system(size: 15))
                    .foregroundColor(PickyHubTheme.Colors.warning)
                    .accessibilityHidden(true)
            } else {
                doneToggle(isDone: false)
            }
        case .done: doneToggle(isDone: true)
        case .running: PickyHubMeetingProgressRing()
        case .handing: PickyHubMeetingProgressRing().opacity(0.6)
        }
    }

    private func doneToggle(isDone: Bool) -> some View {
        Button { onToggleDone(!isDone) } label: {
            Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 15, weight: .medium))
                .foregroundColor(isDone ? PickyHubTheme.Colors.success : PickyHubTheme.Colors.textTertiary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(l10n: isDone ? "hub.meetings.action.markOpen" : "hub.meetings.action.markDone"))
    }

    @ViewBuilder private var trailing: some View {
        switch chip {
        case .handOff(let again):
            Group {
                if again {
                    chipButton("hub.meetings.action.handOffAgain", symbol: "arrow.clockwise", tone: .accent, isEnabled: true, action: beginHandOff)
                } else if action.kind == .draft {
                    chipButton("hub.meetings.action.handOffDraft", symbol: "envelope", tone: .neutral, isEnabled: true, action: beginHandOff)
                } else {
                    chipButton("hub.meetings.action.handOff", symbol: "arrow.turn.up.right", tone: .accent, isEnabled: true, action: beginHandOff)
                }
            }
            .modifier(HandOffFolderPicker(
                folders: folders, isPresented: $isFolderPickerPresented, isFolderPanelOpen: $isFolderPanelOpen, onChoose: onHandOff))
        case .mine: chipLabel("hub.meetings.action.mine", symbol: nil, tone: .quiet)
        case .handing: chipLabel("hub.meetings.action.handing", symbol: nil, tone: .quiet)
        case .running:
            chipButton("hub.meetings.action.running", symbol: "arrow.up.right", tone: .accent, isEnabled: canOpenPickle, action: onOpenPickle)
        case .done(let sessionID):
            if sessionID != nil {
                chipButton("hub.meetings.action.donePickle", symbol: "arrow.up.right", tone: .success, isEnabled: canOpenPickle, action: onOpenPickle)
            } else {
                chipLabel("hub.meetings.action.done", symbol: nil, tone: .success)
            }
        }
    }

    /// The chip asks for the folder the way the dock's New menu does: pinned, frequent, and recent folders in a popover.
    private func beginHandOff() {
        guard folders != nil else { return onHandOff(nil) }
        isFolderPickerPresented = true
    }

    private enum ChipTone { case neutral, accent, success, quiet }

    private func chipButton(_ key: PickyL10nKey, symbol: String?, tone: ChipTone, isEnabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) { chipLabel(key, symbol: symbol, tone: tone) }
            .buttonStyle(PickyHubPressStyle())
            .disabled(!isEnabled)
    }

    private func chipLabel(_ key: PickyL10nKey, symbol: String?, tone: ChipTone) -> some View {
        let color: Color = switch tone {
        case .neutral: PickyHubTheme.Colors.textSecondary
        case .accent: PickyHubTheme.Colors.action
        case .success: PickyHubTheme.Colors.success
        case .quiet: PickyHubTheme.Colors.textTertiary
        }
        let background: Color = switch tone {
        case .neutral: PickyHubTheme.Colors.navHighlight
        case .accent: PickyHubTheme.Colors.action.opacity(0.12)
        case .success: PickyHubTheme.Colors.success.opacity(0.12)
        case .quiet: .clear
        }
        return HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).font(.system(size: 10, weight: .semibold)).accessibilityHidden(true) }
            Text(l10n: key).lineLimit(1)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
        .foregroundColor(color)
        .padding(.horizontal, 8)
        .frame(height: 26)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(background))
        .fixedSize()
        .contentShape(Rectangle())
    }
}

private struct PickyHubMeetingProgressRing: View {
    var body: some View {
        ZStack {
            Circle().stroke(PickyHubTheme.Colors.action.opacity(0.25), lineWidth: 2)
            Circle().trim(from: 0, to: 0.62)
                .stroke(PickyHubTheme.Colors.action, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 14, height: 14)
        .padding(1)
        .accessibilityHidden(true)
    }
}

/// The dock's folder popover on a hand-off chip. Choosing a folder, in the list or in the macOS panel, hands the action off there.
private struct HandOffFolderPicker: ViewModifier {
    let folders: PickyHubMeetingHandOffFolders?
    @Binding var isPresented: Bool
    @Binding var isFolderPanelOpen: Bool
    let onChoose: (String?) -> Void

    func body(content: Content) -> some View {
        if let folders {
            content
                .recentPickleFolderPicker(
                    isPresented: $isPresented,
                    arrowEdge: .bottom,
                    // Read and checked on disk only while the popover is open.
                    pinnedPickleCwds: isPresented
                        ? PickyRecentPickleFolderPolicy.visiblePinnedCwds(folders.pinned(), exists: Self.isExistingDirectory) : [],
                    recentPickleCwds: isPresented ? visibleRecent(folders) : [],
                    frequentPickleCwds: isPresented
                        ? PickyRecentPickleFolderPolicy.visibleFrequentCwds(folders.frequent(), pinned: folders.pinned(), exists: Self.isExistingDirectory)
                        : [],
                    onCreatePickleInRecentFolder: { onChoose($0) },
                    onChooseFolder: chooseFolder,
                    onRemoveRecentPickleFolder: folders.removeRecent,
                    onForgetFrequentPickleFolder: folders.forgetFrequent,
                    onPinPickleFolder: folders.pin,
                    onUnpinPickleFolder: folders.unpin,
                    onReorderPinnedPickleFolders: folders.reorderPinned,
                    purpose: .handOffMeetingAction
                )
                .onDisappear {
                    if isFolderPanelOpen { PickyHUDWorkingFolderPickerCoordinator.shared.cancelSelection() }
                }
        } else {
            content
        }
    }

    private func visibleRecent(_ folders: PickyHubMeetingHandOffFolders) -> [String] {
        let pinned = folders.pinned()
        let frequent = PickyRecentPickleFolderPolicy.visibleFrequentCwds(folders.frequent(), pinned: pinned, exists: Self.isExistingDirectory)
        return PickyRecentPickleFolderPolicy.visibleRecentCwds(folders.recent(), pinned: pinned, frequent: frequent, exists: Self.isExistingDirectory)
    }

    private func chooseFolder() {
        NSApp.activate(ignoringOtherApps: true)
        isFolderPanelOpen = PickyHUDWorkingFolderPickerCoordinator.shared.beginSelection(
            copy: .newPickle,
            onSelection: { url in
                isFolderPanelOpen = false
                onChoose(url.path)
            },
            onCancel: { isFolderPanelOpen = false }
        )
    }

    private static func isExistingDirectory(_ path: String) -> Bool {
        var isDirectory: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
    }
}
