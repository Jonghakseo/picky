//
//  PickyHubMeetingDetail.swift
//  Picky
//
//  The right side of the meetings page: the selected meeting's title and facts, and three tabs. 정리 holds the notes and the
//  action list, 전사 the transcript (`PickyHubMeetingTranscript.swift`), 정보 the facts and the deletions. What the buttons do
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
        var addMemo: (String) -> Void
        var removeMemo: (String) -> Void
        /// Sends a question about this meeting to the main agent. Answers whether it went, so the field can keep the words when not.
        var ask: (String) async -> Bool
        /// Opens the editor to link an event, or change the linked one.
        var editEvent: () -> Void
        var unlinkEvent: () -> Void
        /// A planned meeting: start recording it now.
        var startRecording: () -> Void = {}
        /// A planned meeting: open its briefing post in the mailbox.
        var openBriefing: () -> Void = {}
        /// A planned meeting: record it by itself when it starts.
        var setAutoRecord: (Bool) -> Void = { _ in }
        /// Saves what the user tells about the meeting (empty clears it). It applies to the next summary or transcription.
        var saveContext: (String) -> Void = { _ in }
        /// Writes the notes again from the transcript the meeting shows, with the context and memos as they are now.
        var summarizeAgain: () -> Void = {}
        /// Transcribes the recording again with the transcriber in the settings.
        var transcribeAgain: () -> Void = {}
        /// Copies `picky://meeting/<id>`, with `?t=mm:ss` when a transcript line asked for its own moment.
        var copyLink: (Int?) -> Void = { _ in }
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
    let actions: Actions
    @State private var didCopyLink = false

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
            Text(verbatim: summary.title)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            facts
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
            }
        }
    }

    @ViewBuilder private var facts: some View {
        let items = factItems
        if isCompact {
            VStack(alignment: .leading, spacing: 4) { ForEach(items) { PickyHubMeetingFact(symbol: $0.symbol, text: $0.text) } }
        } else {
            // One line when the facts fit, stacked when a long attendee list or transcriber name would cut them off.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { ForEach(items) { PickyHubMeetingFact(symbol: $0.symbol, text: $0.text).fixedSize() } }
                VStack(alignment: .leading, spacing: 4) { ForEach(items) { PickyHubMeetingFact(symbol: $0.symbol, text: $0.text) } }
            }
        }
    }

    private struct FactItem: Identifiable {
        let symbol: String
        let text: String
        var id: String { symbol }
    }

    private var factItems: [FactItem] {
        var items = [FactItem(symbol: "calendar", text: PickyHubMeetingsPresentation.whenText(summary))]
        if let names = PickyHubMeetingsPresentation.attendeeNames(summary) { items.append(FactItem(symbol: "person.2", text: names)) }
        if let transcriber = summary.transcriber {
            var text = PickyHubMeetingsPresentation.transcriberName(transcriber)
            if summary.bytes > 0 { text += " · \(PickyHubMeetingsPresentation.sizeText(summary.bytes))" }
            items.append(FactItem(symbol: "waveform", text: text))
        }
        return items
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
                onRetranscribe: actions.retranscribe,
                onUseTranscript: actions.useTranscript,
                onCopyLink: { actions.copyLink($0) }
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

    private var notesScroll: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                if let banner = PickyHubMeetingsPresentation.banner(summary) {
                    PickyHubMeetingBanner(
                        message: banner,
                        isWorking: PickyHubMeetingsPresentation.isWorking(summary),
                        isFailure: summary.status == .failed,
                        retry: PickyHubMeetingsPresentation.retry(for: summary),
                        isRetrying: busy.contains(PickyHubMeetingsBusy.retry),
                        onRetry: actions.retry
                    )
                }
                if summary.interrupted {
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.meetings.interrupted"))
                }
                if summary.status == .planned {
                    PickyHubMeetingPlannedPanel(
                        briefing: briefing,
                        autoRecord: summary.recordsAutomatically,
                        isStarting: busy.contains(PickyHubMeetingsBusy.start),
                        onOpenBriefing: actions.openBriefing,
                        onSetAutoRecord: actions.setAutoRecord,
                        onStart: actions.startRecording
                    )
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
                if let detail {
                    PickyHubMeetingContextCard(
                        context: detail.context,
                        canSummarizeAgain: summary.status == .ready && summary.visibleRunId != nil,
                        canTranscribeAgain: summary.status == .ready && summary.textOnly != true && PickyHubMeetingsPresentation.hasAudio(summary, detail: detail),
                        isSaving: busy.contains(PickyHubMeetingsBusy.context),
                        isSummarizing: busy.contains(PickyHubMeetingsBusy.retry),
                        isTranscribing: busy.contains(PickyHubMeetingsBusy.retranscribe),
                        onSave: actions.saveContext,
                        onSummarizeAgain: actions.summarizeAgain,
                        onTranscribeAgain: actions.transcribeAgain
                    )
                }
                if summary.status != .planned { memoSection(detail?.memos ?? []) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, PickyHubTheme.Spacing.field)
        }
    }

    private func memoSection(_ memos: [PickyMeetingMemo]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionLabel(L10n.t("hub.meetings.memos.title", memos.count))
            if !memos.isEmpty {
                VStack(spacing: 0) {
                    ForEach(memos) { memo in
                        PickyHubMeetingMemoRow(memo: memo, onRemove: { actions.removeMemo(memo.id) })
                        if memo.id != memos.last?.id {
                            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
                        }
                    }
                }
                .padding(.horizontal, 12)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
            }
            PickyHubMeetingMemoComposer(onAdd: actions.addMemo)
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
                    infoRow("hub.meetings.info.time", value: timeValue)
                    if let names = PickyHubMeetingsPresentation.attendeeNames(summary) {
                        infoRow("hub.meetings.info.attendees", value: names)
                    }
                    if let transcriber = summary.transcriber {
                        infoRow("hub.meetings.info.transcriber", value: PickyHubMeetingsPresentation.transcriberName(transcriber))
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
        }
    }

    // MARK: Event

    /// The event the meeting belongs to: its title and time, and the way to link one, change it, or let it go.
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
                    Text(l10n: "hub.meetings.event.none")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if PickyHubMeetingsPresentation.canEditEvent(summary) {
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        PickyHubButton(
                            title: summary.event == nil ? "hub.meetings.event.link" : "hub.meetings.event.edit",
                            role: .secondary,
                            systemImage: summary.event == nil ? "link" : "pencil",
                            isBusy: busy.contains(PickyHubMeetingsBusy.event),
                            action: actions.editEvent
                        )
                        .fixedSize()
                        if summary.event != nil {
                            PickyHubButton(
                                title: "hub.meetings.event.unlink",
                                role: .secondary,
                                systemImage: "minus.circle",
                                isBusy: busy.contains(PickyHubMeetingsBusy.event),
                                action: actions.unlinkEvent
                            )
                            .fixedSize()
                        }
                    }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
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

    private func infoRow(_ key: PickyL10nKey, value: String, showsDivider: Bool = true) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.field) {
                Text(l10n: key)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: 72, alignment: .leading)
                Text(verbatim: value)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                Spacer(minLength: 0)
            }
            .padding(.vertical, 9)
            if showsDivider { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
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
    static let start = "start"
    static let context = "context"
}

// MARK: - Pieces

private struct PickyHubMeetingFact: View {
    let symbol: String
    let text: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: symbol)
                .pickyFont(size: 11, weight: .medium)
                .accessibilityHidden(true)
            Text(verbatim: text)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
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

/// One memo: the time it was written at (during the recording), its words, and a button to remove it.
private struct PickyHubMeetingMemoRow: View {
    let memo: PickyMeetingMemo
    let onRemove: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let time = PickyHubMeetingsPresentation.memoTime(memo) {
                Text(verbatim: time)
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .lineLimit(1)
                    .fixedSize()
                    .foregroundColor(PickyHubTheme.Colors.action)
            }
            Text(verbatim: memo.text)
                .pickyFont(size: PickyHubTheme.Typography.body)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Spacer(minLength: 6)
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .pickyFont(size: 10, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: 22, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PickyHubPressStyle())
            .accessibilityLabel(Text(l10n: "hub.meetings.memo.remove"))
        }
        .padding(.vertical, 9)
    }
}

/// "맥락": what the user tells about the meeting for its transcript and notes (who is who, names, products, what it was for). It is
/// kept until the user runs the notes or the transcript again here, so saving never starts work by itself.
private struct PickyHubMeetingContextCard: View {
    let context: String?
    let canSummarizeAgain: Bool
    let canTranscribeAgain: Bool
    let isSaving: Bool
    let isSummarizing: Bool
    let isTranscribing: Bool
    let onSave: (String) -> Void
    let onSummarizeAgain: () -> Void
    let onTranscribeAgain: () -> Void
    @State private var isEditing = false
    @State private var draft = ""

    private var saved: String { context?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(l10n: "hub.meetings.context.title")
                Spacer(minLength: 0)
                if !isEditing, !saved.isEmpty {
                    Button(L10n.t("hub.meetings.context.edit")) { draft = saved; isEditing = true }
                        .buttonStyle(.borderless)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                }
            }
            if isEditing {
                editor
            } else if saved.isEmpty {
                Text(l10n: "hub.meetings.context.hint")
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    PickyHubButton(title: "hub.meetings.context.add", role: .secondary, systemImage: "plus", isBusy: isSaving) {
                        draft = ""
                        isEditing = true
                    }
                    .fixedSize()
                    Spacer(minLength: 0)
                }
            } else {
                Text(verbatim: saved)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
                if canSummarizeAgain || canTranscribeAgain {
                    Text(l10n: "hub.meetings.context.applyHint")
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        if canSummarizeAgain {
                            PickyHubButton(title: "hub.meetings.context.resummarize", role: .secondary, systemImage: "text.badge.checkmark",
                                           isBusy: isSummarizing, action: onSummarizeAgain)
                                .fixedSize()
                        }
                        if canTranscribeAgain {
                            PickyHubButton(title: "hub.meetings.context.retranscribe", role: .secondary, systemImage: "waveform",
                                           isBusy: isTranscribing, action: onTranscribeAgain)
                                .fixedSize()
                        }
                        Spacer(minLength: 0)
                    }
                }
            }
        }
        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
        .foregroundColor(PickyHubTheme.Colors.textSecondary)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            TextEditor(text: $draft)
                .font(.system(size: PickyHubTheme.Typography.bodySmall))
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 72, maxHeight: 160)
                .overlay(alignment: .topLeading) {
                    if draft.isEmpty {
                        Text(l10n: "hub.meetings.context.placeholder")
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .padding(.leading, 5)
                            .allowsHitTesting(false)
                    }
                }
                .pickyHubInputChrome(isFocused: true, isMultiline: true)
                .accessibilityLabel(Text(l10n: "hub.meetings.context.title"))
            Text(l10n: "hub.meetings.context.hint")
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "common.save", isBusy: isSaving) {
                    onSave(draft.trimmingCharacters(in: .whitespacesAndNewlines))
                    isEditing = false
                }
                .fixedSize()
                PickyHubButton(title: "common.cancel", role: .secondary) { isEditing = false }
                    .fixedSize()
                Spacer(minLength: 0)
            }
            .onExitCommand { isEditing = false }
        }
    }
}

/// "메모 추가": a button that opens a one-line field under the memos. It keeps its own draft, like every composer here.
private struct PickyHubMeetingMemoComposer: View {
    let onAdd: (String) -> Void
    @State private var isOpen = false
    @State private var draft = ""
    @FocusState private var isFocused: Bool

    private var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        if isOpen {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                TextField(L10n.t("hub.meetings.memo.placeholder"), text: $draft)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isFocused)
                    .onSubmit(send)
                    .onAppear { isFocused = true }
                    .accessibilityLabel(Text(l10n: "hub.meetings.memo.placeholder"))
                Button(action: send) {
                    Image(systemName: "arrow.up")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(canSend ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textTertiary)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(canSend ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.navHighlight))
                }
                .buttonStyle(PickyHubPressStyle())
                .disabled(!canSend)
                .accessibilityLabel(Text(l10n: "hub.meetings.memo.add"))
            }
            .pickyHubInputChrome(isFocused: isFocused)
            .onExitCommand { isOpen = false; draft = "" }
        } else {
            HStack {
                PickyHubButton(title: "hub.meetings.memo.add", role: .secondary, systemImage: "plus") {
                    isOpen = true
                }
                .fixedSize()
                Spacer(minLength: 0)
            }
        }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        isOpen = false
        onAdd(text)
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
        }
        .foregroundColor(isFailure ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.action)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(isFailure ? PickyHubTheme.Colors.surface : PickyHubTheme.Colors.actionTint))
        .accessibilityElement(children: .contain)
    }
}

/// One action of the meeting. The Host owns its state; this draws it and reports what the user pressed.
/// What a planned meeting offers before it starts: its briefing (a link to the post), the switch that records it by itself, and
/// a button to start now.
struct PickyHubMeetingPlannedPanel: View {
    let briefing: PickyHubMeetingsPresentation.BriefingState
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
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            HStack {
                PickyHubButton(title: "hub.meetings.startRecording", role: .primary, systemImage: "record.circle", isBusy: isStarting, action: onStart)
                    .fixedSize()
                Spacer(minLength: 0)
            }
            .padding(.vertical, 10)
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
                    Text(verbatim: reason)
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
