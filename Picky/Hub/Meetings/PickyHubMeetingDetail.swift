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
//  A virtual meeting (a conversation with a persona) has "이어서 대화" on the tab row (the first entry of the "…" menu in the narrowest
//  window), its feedback between the notes and the actions, the transcript with time and speaker above each line at every width, and
//  an info tab of its own: the persona, the way of talking, the time, the transcription, and the recording. Nothing that belongs to a
//  meeting the Mac heard (transcribing again, the speaker count, the calendar event, the attendees) shows for it. The virtual meeting
//  mockup (.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/, scenes 40 to 43) is the reference.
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
        /// 할 일 삭제 on a row: the action with this number leaves the list for good.
        var removeAction: (Int) -> Void = { _ in }
        /// Opens the hand-off confirmation. A number is the action a "다시 맡기기" asked for: the sheet then starts with only that one
        /// checked; nil starts it with every action that can be handed off.
        var beginHandOff: (Int?) -> Void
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
        var editLocation: () -> Void = {}
        /// How many voices the next transcription tells apart; 0 lets the diarizer count them.
        var setSpeakerCount: (Int) -> Void = { _ in }
        /// Opens Hub > Integrations, where Google is connected.
        var connectGoogle: () -> Void = {}
        /// A planned meeting: start recording it now.
        var startRecording: () -> Void = {}
        /// A planned meeting: open its briefing post in the mailbox.
        var openBriefing: () -> Void = {}
        /// A planned meeting: write its briefing now ("지금 준비", "다시 준비").
        var prepareBriefing: () -> Void = {}
        /// A meeting being recorded: open its card in the dock. Nil where the app cannot (renders, tests): the button is left out.
        var openMeetingCard: (() -> Void)? = nil
        /// A meeting being recorded: the capture's own recording time, the clock the dock and the card show. Nil where the app has no
        /// capture of it (renders, tests, another run records it): the banner counts from the meeting's start time.
        var liveElapsed: (() -> TimeInterval?)? = nil
        /// A planned meeting: record it by itself when it starts.
        var setAutoRecord: (Bool) -> Void = { _ in }
        /// Saves what the user tells about the meeting (empty clears it). It applies to the next summary or transcription.
        /// Answers whether the Host took it, so the editor stays open when not.
        var saveContext: (String) async -> Bool = { _ in false }
        /// Saves the memo; the second value is the memo the editor started from, so lines the card added since are kept.
        var saveMemo: (String, String?) async -> Bool = { _, _ in false }
        /// The meeting's materials: adding, removing, reading again, and writing a text (`PickyHubMeetingMaterialsSection`).
        var materials = PickyHubMeetingMaterialsSection.Actions()
        /// Writes the notes again from the transcript the meeting shows, with the context, the memo, and the materials as they are now.
        var summarizeAgain: () -> Void = {}
        /// Copies `picky://meeting/<id>`, with `?t=mm:ss` when a transcript line asked for its own moment.
        var copyLink: (Int?) -> Void = { _ in }
        /// Says who a voice of a transcript run is: (run, voice, name, is the user); the Host writes the notes again with it once the user leaves the transcript.
        var nameVoice: (String, Int, String?, Bool) -> Void = { _, _, _, _ in }
        /// The user left the transcript after naming a voice: the notes that waited for the names are written now.
        var summarizeScheduled: () -> Void = {}
        /// Gives the meeting a new title. Answers whether the Host took it, so the header can go back to the old one when not.
        var rename: (String) async -> Bool = { _ in false }
        /// A finished virtual meeting: open the conversation again ("이어서 대화").
        var continueVirtual: () -> Void = {}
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
                // The narrowest window has no room for a third control beside the tabs: there it is the first entry of the menu.
                if canContinue && !isCompact {
                    PickyHubButton(
                        title: "hub.meetings.virtual.continue", role: .secondary, systemImage: "bubble.left.and.bubble.right",
                        isBusy: busy.contains(PickyHubMeetingsBusy.continueVirtual), action: actions.continueVirtual
                    )
                    .fixedSize()
                }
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
        let continues = canContinue && isCompact
        if canSummarize || canTranscribe || continues {
            PickyHubMeetingMoreMenu(
                canSummarizeAgain: canSummarize,
                canTranscribeAgain: canTranscribe,
                isBusy: busy.contains(PickyHubMeetingsBusy.retry) || busy.contains(PickyHubMeetingsBusy.retranscribe)
                    || busy.contains(PickyHubMeetingsBusy.continueVirtual),
                onSummarizeAgain: actions.summarizeAgain,
                onTranscribeAgain: actions.retranscribe,
                onContinue: continues ? actions.continueVirtual : nil
            )
        }
    }

    private var canContinue: Bool { PickyHubVirtualMeetingPresentation.canContinue(summary) }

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
                    .padding(.horizontal, 6) // design-token-exception: the rename field's inset, undone by the -6 below so the title text does not move
                    .padding(.vertical, 2) // design-token-exception: the rename field's inset, undone by the -2 below
                    .background(shape.fill(PickyHubTheme.Colors.canvas))
                    .overlay(shape.stroke(PickyHubTheme.Colors.border, lineWidth: 1))
                    .pickyHubFocusRing(isFocused: isTitleFieldFocused, cornerRadius: PickyHubTheme.Radius.control - 2, always: true)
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
                        .padding(.horizontal, 6) // design-token-exception: the hover fill's inset, undone by the -6 below so the title text does not move
                        .padding(.vertical, 2) // design-token-exception: the hover fill's inset, undone by the -2 below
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
        .padding(.horizontal, -6) // design-token-exception: puts the title text back where a plain title sits
        .padding(.vertical, -2) // design-token-exception: puts the title text back where a plain title sits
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

    /// When the meeting was and who was there (a virtual meeting: with whom and how), on one line that wraps at the narrowest window.
    private var meta: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: summary.isVirtual ? "bubble.left.and.bubble.right" : "calendar")
                .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .medium)
                .accessibilityHidden(true)
            Text(verbatim: summary.isVirtual ? PickyHubVirtualMeetingPresentation.headerMeta(summary) : PickyHubMeetingsPresentation.headerMeta(summary))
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
                // A virtual meeting puts time and speaker above each line at every width: the wide pane's 64pt speaker column cuts
                // a persona's name. Its two voices are named as they speak, so there is nothing to name either.
                isCompact: isCompact || summary.isVirtual,
                busy: busy,
                namesVoices: !summary.isVirtual,
                load: actions.loadTranscript,
                onUseTranscript: actions.useTranscript,
                onCopyLink: { actions.copyLink($0) },
                onNameVoice: actions.nameVoice,
                onLeaveAfterNaming: actions.summarizeScheduled,
                isRewritingNotes: isRewritingNotes,
                onSummarizeAgain: actions.summarizeAgain
            )
        case .info: if summary.isVirtual { virtualInfoTab } else { infoTab }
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
                meetingBanner(bannerText(now: now ?? timeline.date, liveElapsed: actions.liveElapsed?()))
            }
        } else {
            meetingBanner(bannerText(now: now ?? Date(), liveElapsed: nil))
        }
    }

    private func bannerText(now: Date, liveElapsed: TimeInterval?) -> String? {
        summary.isVirtual
            ? PickyHubVirtualMeetingPresentation.banner(summary, now: now, liveElapsed: liveElapsed)
            : PickyHubMeetingsPresentation.banner(summary, now: now, liveElapsed: liveElapsed)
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
                            isPreparingBriefing: busy.contains(PickyHubMeetingsBusy.briefing),
                            onOpenBriefing: actions.openBriefing,
                            onPrepareBriefing: actions.prepareBriefing,
                            onSetAutoRecord: actions.setAutoRecord,
                            onStart: actions.startRecording
                        )
                    }
                }
                if let notes = detail?.notes {
                    PickyReadingText(blocks: PickyHubMeetingsPresentation.notesBlocks(notes), style: .hubReading)
                    // A virtual meeting's feedback, between what was said and what to do.
                    if summary.isVirtual, let feedback = notes.shownFeedback {
                        VStack(alignment: .leading, spacing: 6) {
                            sectionLabel(L10n.t("hub.meetings.virtual.feedback"))
                            PickyReadingText(blocks: PickyReadingBlock.blocks(markdown: feedback), style: .hubReading)
                        }
                    }
                } else if summary.status == .ready {
                    emptyNote(PickyHubVirtualMeetingPresentation.emptyNotesKey(summary))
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

    /// 맥락, 메모, and 자료, on every meeting (a planned one too, to prepare: its briefing reads them). A meeting with notes folds them into one row under the results;
    /// one without notes yet keeps them open. Saving one on a meeting with notes offers to write the notes again.
    @ViewBuilder
    private func documents(_ detail: PickyMeetingDetail) -> some View {
        let isExpanded = documentsOpen.wrappedValue ?? PickyHubMeetingsPresentation.documentsStartExpanded(summary)
        PickyHubMeetingDocumentsToggleRow(
            isExpanded: isExpanded,
            preview: PickyHubMeetingMaterialsPresentation.documentsPreview(context: detail.context, memo: detail.memo, materials: detail.materials),
            unreadMaterials: PickyHubMeetingMaterialsPresentation.unreadCount(detail.materials),
            onToggle: { documentsOpen.wrappedValue = !isExpanded }
        )
        if isExpanded {
            Group {
                // Before the meeting, the two documents are what its briefing works from.
                if summary.status == .planned {
                    Text(l10n: "hub.meetings.docs.planned.hint")
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
                PickyHubMeetingDocumentSection(
                    kind: .context, text: detail.context, isSaving: busy.contains(PickyHubMeetingsBusy.context),
                    onSave: { text, _ in await actions.saveContext(text) }
                )
                PickyHubMeetingDocumentSection(
                    kind: .memo, text: detail.memo, isSaving: busy.contains(PickyHubMeetingsBusy.memo),
                    currentTime: isCapturing ? { [summary] in PickyHubMeetingsPresentation.memoTimeNow(summary, now: Date()) } : nil,
                    onSave: actions.saveMemo
                )
                PickyHubMeetingMaterialsSection(materials: detail.materials, actions: actions.materials, now: now)
            }
            .padding(.leading, PickyHubMeetingDocumentsToggleRow.horizontalInset)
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

    /// 할 일 N개 with the one hand-off button on the same line, then the list. The button sits on the header line, so it is in view at the
    /// default window height before the list scrolls; the meeting card puts it in the same place. It shows only when something can be
    /// handed off.
    private func actionList(_ list: [PickyMeetingAction]) -> some View {
        let rows = list.map { PickyMeetingPresentationBuilder.actionRow($0, pickleTitle: { _ in nil }) }
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center) {
                sectionLabel(L10n.t("hub.meetings.actions.title", list.count))
                Spacer(minLength: 8)
                if PickyMeetingHandoffSelectionPolicy.offersHandoff(rows) {
                    PickyHubButton(title: "hub.meetings.actions.handOff", role: .primary, systemImage: "arrow.turn.up.right") { actions.beginHandOff(nil) }
                }
            }
            PickyHubMeetingActionList(
                actions: list,
                isCompact: isCompact,
                canOpenPickle: actions.canOpenPickle,
                onToggleDone: actions.setActionDone,
                onRemove: actions.removeAction,
                onRetry: { actions.beginHandOff($0) },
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
                    infoRow(
                        "hub.meetings.info.location",
                        value: summary.location ?? L10n.t("hub.meetings.info.location.none"),
                        isPlaceholder: summary.location == nil,
                        edit: .init(title: summary.location == nil ? "hub.meetings.info.location.add" : "hub.meetings.info.location.edit", action: actions.editLocation)
                    )
                    if PickyHubMeetingsPresentation.showsSpeakerCount(summary, detail: detail) { speakerCountRow }
                    if let transcriber = summary.transcriber {
                        infoRow(
                            "hub.meetings.info.transcriber", value: PickyHubMeetingsPresentation.transcriberName(transcriber),
                            help: PickyHubMeetingsPresentation.transcriberModelID(transcriber)
                        )
                    }
                    infoRow("hub.meetings.info.size", value: sizeValue, showsDivider: false)
                }
                .padding(.horizontal, PickyHubTheme.Panel.inset)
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
            .padding(PickyHubTheme.Panel.inset)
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
        infoRow(key, value: value, isPlaceholder: isPlaceholder, showsDivider: showsDivider, help: help, hint: hint) {
            if let edit { infoEditButton(edit) }
        }
    }

    /// 화자 수: how many voices the next transcription tells apart. The menu at its end picks 자동 or a number; a count that came from
    /// the attendee list says so.
    private var speakerCountRow: some View {
        infoRow("hub.meetings.info.speakers", value: PickyHubMeetingsPresentation.speakerCountText(summary.speakerCount)) {
            if summary.speakerCountFromAttendees == true {
                Text(l10n: "hub.meetings.info.speakers.fromAttendees")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } accessory: {
            Menu {
                Picker(selection: Binding(get: { summary.speakerCount ?? 0 }, set: { actions.setSpeakerCount($0) })) {
                    Text(verbatim: PickyHubMeetingsPresentation.speakerCountText(nil)).tag(0)
                    ForEach(PickyHubMeetingsPresentation.speakerCountChoices, id: \.self) { count in
                        Text(verbatim: PickyHubMeetingsPresentation.speakerCountText(count)).tag(count)
                    }
                } label: {
                    EmptyView()
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } label: {
                infoEditLabel("hub.meetings.info.speakers.edit")
            }
            // A plain button menu keeps the label's own color and weight, so it reads like the 수정 buttons of the rows above.
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(busy.contains(PickyHubMeetingsBusy.speakers))
            .help(L10n.t("hub.meetings.info.speakers.edit"))
            .accessibilityLabel(Text(l10n: "hub.meetings.info.speakers.edit"))
        }
    }

    private func infoRow<Hint: View, Accessory: View>(
        _ key: PickyL10nKey, value: String, isPlaceholder: Bool = false, showsDivider: Bool = true, help: String? = nil,
        @ViewBuilder hint: () -> Hint, @ViewBuilder accessory: () -> Accessory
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
                accessory()
            }
            .padding(.vertical, PickyHubTheme.Panel.rowVertical)
            if showsDivider { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
        }
    }

    /// A pencil and its word; at the narrowest window only the pencil, with the word kept for VoiceOver.
    private func infoEditButton(_ edit: InfoEdit) -> some View {
        Button(action: edit.action) { infoEditLabel(edit.title) }
            .buttonStyle(.plain)
            .fixedSize()
            .help(edit.title.resolved)
            .accessibilityLabel(edit.title.resolved)
    }

    private func infoEditLabel(_ title: PickyL10nKey) -> some View {
        HStack(spacing: 4) {
            Image(systemName: "pencil")
                .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .medium)
                .accessibilityHidden(true)
            if !isCompact {
                Text(l10n: title)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            }
        }
        .foregroundColor(PickyHubTheme.Colors.textSecondary)
        .padding(.horizontal, DS.Spacing.space2)
        .frame(minHeight: 24)
        .contentShape(Rectangle())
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

    // MARK: 정보 of a virtual meeting

    /// The facts of a conversation: with whom (and what that persona is like, as the meeting has it), how, when, who wrote the
    /// transcript, and the recording with the way to delete it. The meeting itself is deleted below, as any meeting is.
    private var virtualInfoTab: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                VStack(spacing: 0) {
                    infoRow("hub.meetings.virtual.info.persona", value: summary.virtualPersonaName ?? PickyMeetingPersonaLimits.noPersonaName) {
                        Text(verbatim: PickyHubVirtualMeetingPresentation.personaLine(description: detail?.persona?.description)
                            ?? PickyHubVirtualMeetingPresentation.noPersonaLine)
                            .pickyFont(size: PickyHubTheme.Typography.caption)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let mode = summary.virtual?.mode {
                        infoRow("hub.meetings.virtual.info.mode", value: PickyHubVirtualMeetingPresentation.modeName(mode))
                    }
                    infoRow("hub.meetings.info.time", value: timeValue)
                    infoRow("hub.meetings.info.transcriber", value: PickyHubVirtualMeetingPresentation.transcriberValue(summary.virtual?.mode)) {
                        Text(l10n: "hub.meetings.virtual.info.transcriber.hint")
                            .pickyFont(size: PickyHubTheme.Typography.caption)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    infoRow(
                        "hub.meetings.virtual.info.recording", value: PickyHubVirtualMeetingPresentation.recordingValue(bytes: summary.bytes),
                        isPlaceholder: summary.bytes == 0, showsDivider: false, hint: { EmptyView() }
                    ) {
                        if !isCapturing, !(detail?.audio.isEmpty ?? true) {
                            PickyHubTextLink(title: "hub.meetings.deleteAudio", action: actions.deleteAudio)
                                .fixedSize()
                        }
                    }
                }
                .padding(.horizontal, PickyHubTheme.Panel.inset)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    PickyHubButton(
                        title: "hub.meetings.delete", role: .danger, systemImage: "trash", isBusy: busy.contains(PickyHubMeetingsBusy.delete),
                        isEnabled: !isCapturing, action: actions.deleteMeeting
                    )
                    .fixedSize()
                    if isCapturing {
                        Text(l10n: "hub.meetings.virtual.delete.talkingNote")
                            .pickyFont(size: PickyHubTheme.Typography.caption)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, PickyHubTheme.Spacing.field)
            .pickyHubFocusRingClearance()
        }
        .pickyHubFocusRingClearanceOutset()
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
    static let location = "location"
    static let speakers = "speakers"
    static let start = "start"
    static let context = "context"
    static let memo = "memo"
    static let materials = "materials"
    static let rename = "rename"
    static let voiceName = "voiceName"
    static let briefing = "briefing"
    static let continueVirtual = "continueVirtual"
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
    /// A virtual meeting in the narrowest window: "이어서 대화" leads the menu, since the tab row has no room for its button.
    var onContinue: (() -> Void)? = nil
    @State private var isHovering = false

    var body: some View {
        Menu {
            if let onContinue {
                Button(L10n.t("hub.meetings.virtual.continue"), systemImage: "bubble.left.and.bubble.right", action: onContinue)
            }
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
                .pickyFont(size: PickyHubTheme.Typography.glyphButton, weight: .medium)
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
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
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
                        .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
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
                    .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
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
        .padding(.horizontal, PickyHubTheme.Panel.inset)
        .padding(.vertical, PickyHubTheme.Panel.rowVertical)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(isFailure ? PickyHubTheme.Colors.surface : PickyHubTheme.Colors.actionTint))
        .accessibilityElement(children: .contain)
    }
}

/// What a planned meeting offers before it starts: its briefing and one way to record it. The briefing line says what will happen to
/// it (offered in the dock, written by itself) or where it is, with "지금 준비" while it is not written, the link once it is, and "다시
/// 준비" after a failure. Inside the record window the recording is the button to start now; before it, the switch that records the
/// meeting by itself when it starts.
struct PickyHubMeetingPlannedPanel: View {
    let briefing: PickyHubMeetingsPresentation.BriefingState
    let control: PickyHubMeetingsPresentation.PlannedRecordControl
    let autoRecord: Bool
    let isStarting: Bool
    var isPreparingBriefing = false
    let onOpenBriefing: () -> Void
    var onPrepareBriefing: () -> Void = {}
    let onSetAutoRecord: (Bool) -> Void
    let onStart: () -> Void

    var body: some View {
        // A meeting that is over with no briefing has nothing left to offer, so the panel is not drawn at all.
        if control != .none || briefing.panelText != nil { panel }
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let text = briefing.panelText {
                // One line where it fits; in a narrow pane the button goes under the sentence instead of breaking it.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: DS.Spacing.space2) {
                        briefingLine(text).fixedSize()
                        Spacer(minLength: 0)
                        briefingAction
                    }
                    VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                        briefingLine(text)
                        briefingAction
                    }
                }
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .padding(.vertical, PickyHubTheme.Panel.rowVertical)
                if control != .none { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
            }
            switch control {
            case .startNow:
                HStack {
                    PickyHubButton(title: "hub.meetings.startRecording", role: .primary, systemImage: "record.circle", isBusy: isStarting, action: onStart)
                        .fixedSize()
                    Spacer(minLength: 0)
                }
                .padding(.vertical, PickyHubTheme.Panel.rowVertical)
            case .autoRecordSwitch:
                HStack(spacing: 8) {
                    Image(systemName: "mic").pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium).accessibilityHidden(true)
                    Text(l10n: "hub.meetings.autoRecord")
                    Spacer(minLength: 0)
                    Toggle(L10n.t("hub.meetings.autoRecord"), isOn: Binding(get: { autoRecord }, set: onSetAutoRecord))
                        .labelsHidden()
                        .toggleStyle(.pickySwitch(.hub))
                        .controlSize(.small)
                }
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .padding(.vertical, PickyHubTheme.Panel.rowVertical)
            case .none:
                EmptyView()
            }
        }
        .padding(.horizontal, PickyHubTheme.Panel.inset)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
    }
}

extension PickyHubMeetingPlannedPanel {
    fileprivate func briefingLine(_ text: String) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: briefingSymbol)
                .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                .accessibilityHidden(true)
            Text(verbatim: text)
        }
        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
        .foregroundColor(briefing == .failed ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.textSecondary)
    }

    private var briefingSymbol: String {
        switch briefing {
        case .writing: "hourglass"
        case .failed: "exclamationmark.triangle"
        default: "doc.text"
        }
    }

    @ViewBuilder fileprivate var briefingAction: some View {
        if briefing.canPrepare {
            PickyHubButton(
                title: briefing == .failed ? "hub.meetings.briefing.retry" : "hub.meetings.briefing.prepare",
                role: .secondary, systemImage: briefing == .failed ? "arrow.clockwise" : "sparkles",
                isBusy: isPreparingBriefing, action: onPrepareBriefing
            )
            .fixedSize()
        } else if briefing.canOpen {
            PickyHubTextLink(title: "hub.meetings.briefing.open", action: onOpenBriefing)
        }
    }
}

/// A meeting's actions as one list of rows: the card's rows (`PickyMeetingActionRowView`) in the Hub's typography.
struct PickyHubMeetingActionList: View {
    let actions: [PickyMeetingAction]
    /// Narrow panes put each row's status under its title.
    let isCompact: Bool
    let canOpenPickle: (String) -> Bool
    let onToggleDone: (Int, Bool) -> Void
    var onRemove: (Int) -> Void = { _ in }
    /// "다시 맡기기" on the action with this number.
    let onRetry: (Int) -> Void
    let onOpenPickle: (String) -> Void

    var body: some View {
        PickyMeetingActionListView(
            rows: actions.map { PickyMeetingPresentationBuilder.actionRow($0, pickleTitle: { _ in nil }) },
            style: .hub,
            isStacked: isCompact,
            canOpenPickle: { row in sessionID(of: row).map(canOpenPickle) ?? false },
            onSetDone: onToggleDone,
            onRemove: onRemove,
            onOpenPickle: { number in
                if let id = actions.first(where: { $0.number == number })?.pickleSessionId { onOpenPickle(id) }
            },
            onRetry: onRetry
        )
        .padding(.horizontal, PickyHubTheme.Panel.inset)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
    }

    private func sessionID(of row: PickyMeetingActionRow) -> String? {
        actions.first(where: { $0.number == row.number })?.pickleSessionId
    }
}

extension PickyMeetingActionRowStyle {
    /// The Hub's typography and colors for an action row.
    static var hub: PickyMeetingActionRowStyle {
        PickyMeetingActionRowStyle(
            titleSize: PickyHubTheme.Typography.body, captionSize: PickyHubTheme.Typography.caption, tagWeight: .medium,
            glyphSize: 15, ringSize: 14,
            columnSpacing: 10, verticalPadding: 9,
            chipHeight: 26, chipInset: 8, chipCornerRadius: PickyHubTheme.Radius.control,
            feedback: .hubPress, isTitleSelectable: true,
            textPrimary: PickyHubTheme.Colors.textPrimary, textSecondary: PickyHubTheme.Colors.textSecondary, textTertiary: PickyHubTheme.Colors.textTertiary,
            openCircle: PickyHubTheme.Colors.textTertiary, evidenceTime: PickyHubTheme.Colors.action,
            accent: PickyHubTheme.Colors.action, success: PickyHubTheme.Colors.success, warning: PickyHubTheme.Colors.warning,
            hairline: PickyHubTheme.Colors.borderSoft)
    }
}

/// Asked right after the user changed the speaker count of a meeting that already has a transcript: the count is saved, and only a
/// new transcription uses it. The transcriber is the user's pick here, starting on the one the meeting was transcribed with, because
/// Groq takes the recording and its share again and Apple stays on this Mac.
struct PickyHubMeetingSpeakerCountDialog: View {
    /// The saved count; nil when the user chose 자동.
    let count: Int?
    /// The transcription or the notes under way, which transcribing again gives up; nil when the meeting is at rest.
    let interrupts: PickyHubMeetingsPresentation.SpeakerCountFollowUp.Interrupted?
    let onLater: () -> Void
    /// Transcribes again with the chosen transcriber.
    let onTranscribeAgain: (String) -> Void
    @State private var transcriber: String
    private let listsTranscribers: Bool

    init(
        count: Int?, interrupts: PickyHubMeetingsPresentation.SpeakerCountFollowUp.Interrupted? = nil, initialTranscriber: String,
        listsTranscribers: Bool = false, onLater: @escaping () -> Void, onTranscribeAgain: @escaping (String) -> Void
    ) {
        self.count = count
        self.interrupts = interrupts
        self.listsTranscribers = listsTranscribers
        self.onLater = onLater
        self.onTranscribeAgain = onTranscribeAgain
        _transcriber = State(initialValue: initialTranscriber)
    }

    var body: some View {
        PickyHubConfirmDialog(
            title: L10n.t("hub.meetings.info.speakers.ask.title"),
            message: PickyHubMeetingsPresentation.speakerCountAskMessage(count: count, interrupts: interrupts),
            confirmTitle: "hub.meetings.context.retranscribe",
            confirmRole: .primary,
            cancelTitle: "common.later",
            onCancel: onLater,
            onConfirm: { onTranscribeAgain(transcriber) },
            accessory: { PickyHubMeetingTranscriberChooser(transcriber: $transcriber, startsOpen: listsTranscribers) }
        )
    }
}
