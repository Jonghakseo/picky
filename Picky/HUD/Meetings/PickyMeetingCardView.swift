//
//  PickyMeetingCardView.swift
//  Picky
//
//  The meeting card: what the dock's meeting row opens. It is as wide as a conversation card
//  and shows one phase at a time: the live transcript while recording, the steps while
//  the recording becomes notes, and the notes with their action list afterwards. A virtual meeting shows its conversation
//  instead of the live transcript, and its finished card adds the feedback and "이어서 대화". It draws
//  `PickyMeetingCardPresentation` and calls `PickyMeetingCardCallbacks`; the app integration
//  owns the meeting store, the engines, and the panel that hosts it.
//
//  Typing a memo re-renders only `PickyMeetingCardComposer`, which keeps its own draft.
//

import SwiftUI

struct PickyMeetingCardView: View {
    let presentation: PickyMeetingCardPresentation
    var callbacks = PickyMeetingCardCallbacks()

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(DS.Spacing.space3 + 2)
            divider
            bodyContent
            if let placeholder = PickyMeetingCardPolicy.composerPlaceholder(for: presentation.phase), let submit = composerSubmit {
                divider
                PickyMeetingCardComposer(
                    placeholder: placeholder.text,
                    confirmation: PickyMeetingCardPolicy.composerConfirmation(for: presentation.phase)?.text,
                    onSubmit: submit
                )
                .padding(DS.Spacing.space2 + 2)
            }
        }
        .frame(width: PickyHUDDockLayout.detailWidth)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }

    private var divider: some View {
        Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1)
    }

    private var composerSubmit: ((String) -> Void)? {
        switch presentation.phase {
        case .live, .liveUnavailable: callbacks.onSubmitMemo
        case .done: callbacks.onAsk
        case .conversation: callbacks.onSubmitTyped
        case .summarizing, .groqBudgetWait, .upcoming, .detectedCall: nil
        }
    }

    // MARK: Header

    private var header: some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
            headerGlyph
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: presentation.title)
                    .pickyFont(size: 14, weight: .semibold)
                    .foregroundStyle(DS.Colors.textPrimary)
                    .lineLimit(2)
                Text(verbatim: PickyMeetingCardPolicy.metaLine(presentation))
                    .pickyFont(size: 11)
                    .foregroundStyle(DS.Colors.textSecondary)
                    .lineLimit(2)
            }
            Spacer(minLength: DS.Spacing.space2)
            headerTrailing
        }
    }

    @ViewBuilder private var headerGlyph: some View {
        switch presentation.phase {
        case .upcoming:
            Image(systemName: "calendar")
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(DS.Colors.accent)
        case .detectedCall:
            Image(systemName: "phone.fill")
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(DS.Colors.accent)
        case .live(let live):
            Image(systemName: live.isPaused ? "pause.fill" : "mic.fill")
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(live.isPaused ? DS.Colors.textSecondary : DS.Colors.destructive)
        case .liveUnavailable(let isPaused, _):
            Image(systemName: isPaused ? "pause.fill" : "mic.fill")
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(isPaused ? DS.Colors.textSecondary : DS.Colors.destructive)
        case .summarizing, .groqBudgetWait:
            Image(systemName: "sparkles")
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(DS.Colors.accent)
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(DS.Colors.success)
        case .conversation(let conversation):
            Image(systemName: PickyVirtualMeetingPolicy.symbol(for: conversation.floor))
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block.
                .foregroundStyle(isMicOpen(conversation) ? DS.Colors.destructive : DS.Colors.textSecondary)
                .frame(minWidth: 18) // design-token-exception: keeps the title in place as the glyph changes between mic, waveform, and dots.
        }
    }

    private func isMicOpen(_ conversation: PickyMeetingCardConversation) -> Bool {
        PickyVirtualMeetingPolicy.isMicOpen(floor: conversation.floor, mode: conversation.mode)
    }

    @ViewBuilder private var headerTrailing: some View {
        switch presentation.phase {
        case .live, .liveUnavailable:
            Text(verbatim: PickyMeetingTimeFormat.elapsed(presentation.elapsed))
                .pickyFont(size: 13, weight: .semibold)
                .monospacedDigit()
                .foregroundStyle(DS.Colors.destructiveText)
        case .conversation(let conversation):
            // Red only while the microphone is open, like the glyph and the dock row.
            Text(verbatim: PickyMeetingTimeFormat.elapsed(presentation.elapsed))
                .pickyFont(size: 13, weight: .semibold)
                .monospacedDigit()
                .foregroundStyle(isMicOpen(conversation) ? DS.Colors.destructiveText : DS.Colors.textSecondary)
        case .summarizing, .groqBudgetWait, .upcoming, .detectedCall:
            EmptyView()
        case .done:
            Button(action: callbacks.onOpenMeetingPage) {
                Text(verbatim: L10n.t("meeting.card.openPage"))
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundStyle(DS.Colors.accentText)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverAffordance()
        }
    }

    // MARK: Phases

    @ViewBuilder private var bodyContent: some View {
        switch presentation.phase {
        case .upcoming(let upcoming): upcomingBody(upcoming)
        case .detectedCall: callBody
        case .live(let live): liveBody(live)
        case .liveUnavailable(let isPaused, let health): unavailableBody(isPaused: isPaused, health: health)
        case .summarizing(let progress):
            let steps = PickyMeetingCardPolicy.steps(for: progress)
            let shortcut = PickyMeetingCardPolicy.shortcut(for: progress)
            // The Groq shortcut appears 30 seconds into the run, with nothing else on the card changing: only this body re-reads
            // the clock, once, at that moment.
            PickyMeetingTimedBody(from: shortcut?.appearsAt) { now in
                stepsBody(steps, note: PickyMeetingCopy("meeting.card.summarizing.note"),
                          shortcut: shortcut.flatMap { $0.isVisible(at: now) ? $0 : nil }, onShortcut: callbacks.onFinishWithApple)
            }
        case .groqBudgetWait(let progress):
            stepsBody(PickyMeetingCardPolicy.steps(for: progress), note: PickyMeetingCopy("meeting.card.summarizing.note"),
                      shortcut: PickyMeetingCardPolicy.shortcut(for: progress), onShortcut: callbacks.onFinishRestWithApple)
        case .done(let done): doneBody(done)
        case .conversation(let conversation): conversationBody(conversation)
        }
    }

    // MARK: Before the recording

    private func upcomingBody(_ upcoming: PickyMeetingCardUpcoming) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if upcoming.briefing != .off {
                Text(verbatim: L10n.t("meeting.card.upcoming.briefing"))
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .padding(.top, 2) // design-token-exception: caption sits 2pt under the stack's 8pt spacing
                briefingSection(upcoming)
            }
            HStack(spacing: DS.Spacing.space2) {
                switch PickyMeetingCardPolicy.recordControl(upcoming) {
                case .start:
                    Spacer()
                    declineButton
                    PickyMeetingCardButton(title: L10n.t("meeting.card.start"), symbol: "mic.fill", role: .primary, action: callbacks.onStartRecording)
                case .autoRecordSwitch:
                    // Earlier than the record window, "기록 시작" would attach what is recorded now to a meeting that has not begun.
                    Toggle(isOn: Binding(get: { upcoming.autoRecord }, set: callbacks.onSetAutoRecord)) {
                        Text(verbatim: L10n.t("hub.meetings.autoRecord"))
                            .pickyFont(size: 12)
                            .foregroundStyle(DS.Colors.textPrimary)
                    }
                    .toggleStyle(.pickySwitch(.hud, showsLabel: true))
                    .controlSize(.small)
                    Spacer()
                    declineButton
                }
            }
            .padding(.top, DS.Spacing.space1)
        }
        .padding(DS.Spacing.space3 + 2)
    }

    /// The briefing under its caption: the first lines and a link once it is ready; what it gathers and "브리핑 준비" while it is only
    /// offered; a line while it is written; why it could not be, with "다시 준비". Before the record window "브리핑 준비" is the card's
    /// main answer, so it is the primary button; inside it, recording stays the primary one.
    @ViewBuilder private func briefingSection(_ upcoming: PickyMeetingCardUpcoming) -> some View {
        switch upcoming.briefing {
        case .ready:
            if let preview = upcoming.briefingPreview {
                PickyMainAgentMarkdownText(markdown: preview, density: .compact)
            }
            Button(action: callbacks.onOpenBriefing) {
                HStack(spacing: DS.Spacing.space1) {
                    Text(verbatim: L10n.t("meeting.card.upcoming.openBriefing"))
                    Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside 11pt link text.
                }
                .pickyFont(size: 11, weight: .semibold)
                .foregroundStyle(DS.Colors.accentText)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverAffordance()
        case .offered:
            briefingNote(L10n.t("meeting.card.upcoming.briefing.offer"), color: DS.Colors.textBody)
            PickyMeetingCardButton(
                title: L10n.t("meeting.dock.briefing.prepare"), symbol: "sparkles", role: upcoming.canRecordNow ? .secondary : .primary,
                action: callbacks.onPrepareBriefing)
        case .preparing:
            HStack(spacing: DS.Spacing.space2) {
                ProgressView().controlSize(.small)
                briefingNote(L10n.t("meeting.card.upcoming.briefing.preparing"), color: DS.Colors.textBody)
            }
        case .failed:
            briefingNote(L10n.t("meeting.card.upcoming.briefing.failed"), color: DS.Colors.cautionText)
            PickyMeetingCardButton(
                title: L10n.t("meeting.dock.briefing.retry"), symbol: "arrow.clockwise", role: .secondary, action: callbacks.onPrepareBriefing)
        case .off:
            EmptyView()
        }
    }

    private func briefingNote(_ text: String, color: Color) -> some View {
        Text(verbatim: text)
            .pickyFont(size: 12.5)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var callBody: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(verbatim: L10n.t("meeting.card.call.question"))
                .pickyFont(size: 12.5)
                .foregroundStyle(DS.Colors.textBody)
            HStack(spacing: DS.Spacing.space2) {
                Spacer()
                declineButton
                PickyMeetingCardButton(title: L10n.t("meeting.card.start"), symbol: "mic.fill", role: .primary, action: callbacks.onStartRecording)
            }
            .padding(.top, DS.Spacing.space1)
        }
        .padding(DS.Spacing.space3 + 2)
    }

    private var declineButton: some View {
        PickyMeetingCardButton(title: L10n.t("meeting.card.decline"), symbol: nil, role: .secondary, action: callbacks.onDeclineRecording)
    }

    /// The Host's question at the top of a live card: the next meeting's time came. It is a question, not a warning, so it wears
    /// the accent's quiet fill.
    @ViewBuilder private var handoverBanner: some View {
        if let handover = presentation.handover {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: 2) { // design-token-exception: title and detail sit 2pt apart
                    Text(verbatim: L10n.t("meeting.card.handover.title", handover.nextTitle as NSString))
                        .pickyFont(size: 12.5, weight: .semibold)
                        .foregroundStyle(DS.Colors.textPrimary)
                    Text(verbatim: L10n.t("meeting.card.handover.detail"))
                        .pickyFont(size: 11.5)
                        .foregroundStyle(DS.Colors.textSecondary)
                }
                .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: DS.Spacing.space2) {
                    Spacer()
                    PickyMeetingCardButton(title: L10n.t("meeting.card.handover.continue"), symbol: nil, role: .secondary) {
                        callbacks.onKeepRecording(handover.nextMeetingID)
                    }
                    PickyMeetingCardButton(title: L10n.t("meeting.card.handover.switch"), symbol: nil, role: .primary) {
                        callbacks.onSwitchRecording(handover.nextMeetingID)
                    }
                }
            }
            .padding(DS.Spacing.space2 + 2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.accentSubtle))
            .accessibilityElement(children: .contain)
        }
    }

    // MARK: Live

    private func liveBody(_ live: PickyMeetingCardLive) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            handoverBanner
            healthBanner(live.health)
            Text(verbatim: L10n.t("meeting.card.live.caption"))
                .pickyFont(size: 11, weight: .semibold)
                .foregroundStyle(DS.Colors.textTertiary)
                .padding(.top, 2) // design-token-exception: caption sits 2pt under the stack's 8pt spacing
            liveLines(live.lines)
            strayCandidates(live.strayCandidates)
            controls(isPaused: live.isPaused)
        }
        .padding(DS.Spacing.space3 + 2)
    }

    private func unavailableBody(isPaused: Bool, health: PickyMeetingCardHealth) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            handoverBanner
            healthBanner(health)
            Text(verbatim: L10n.t("meeting.card.unavailable.note"))
                .pickyFont(size: 11.5)
                .foregroundStyle(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            controls(isPaused: isPaused)
        }
        .padding(DS.Spacing.space3 + 2)
    }

    @ViewBuilder private func healthBanner(_ health: PickyMeetingCardHealth) -> some View {
        if let notice = PickyMeetingCardPolicy.healthNotice(health) {
            HStack(alignment: .top, spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10, weight: .semibold)) // design-token-exception: glyph beside 11pt notice text.
                Text(verbatim: notice.text).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .pickyFont(size: 11, weight: .medium)
            .foregroundStyle(health == .silent ? DS.Colors.warningText : DS.Colors.cautionText)
            .padding(.horizontal, DS.Spacing.space2 + 2)
            .padding(.vertical, 6) // design-token-exception: two-line banner inset
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .fill((health == .silent ? DS.Colors.warning : DS.Colors.caution).opacity(0.12)))
        }
    }

    private func liveLines(_ lines: [PickyMeetingCardLine]) -> some View {
        let visible = PickyMeetingCardPolicy.visibleLines(lines)
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(visible) { line in
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    // Both labels sit hidden behind the shown one, so every row's column is as wide as the longer
                    // label ("Them" in English) and the lines start at one edge.
                    ZStack(alignment: .leading) {
                        Text(verbatim: speakerLabel(.me)).hidden()
                        Text(verbatim: speakerLabel(.them)).hidden()
                        Text(verbatim: speakerLabel(line.speaker))
                            .foregroundStyle(line.speaker == .me ? DS.Colors.accentText : DS.Colors.textSecondary)
                    }
                    .pickyFont(size: 10.5, weight: .semibold)
                    .lineLimit(1)
                    .frame(minWidth: 26, alignment: .leading)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: line.text)
                            .pickyFont(size: 12.5)
                            .foregroundStyle(line.isFinal ? DS.Colors.textBody : DS.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                        ForEach(Array(line.actionCandidates.enumerated()), id: \.offset) { _, candidate in candidateChip(candidate) }
                    }
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// Promises whose line is no longer on the card: the chips, one under the other, so none is lost with the scrolling.
    @ViewBuilder private func strayCandidates(_ titles: [String]) -> some View {
        if !titles.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(titles.enumerated()), id: \.offset) { _, title in candidateChip(title) }
            }
            .accessibilityElement(children: .contain)
        }
    }

    /// A neutral chip: it is not a button, so it does not wear Action Blue.
    private func candidateChip(_ title: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: "checklist").font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside 10.5pt chip text.
            Text(verbatim: L10n.t("meeting.card.candidate", title as NSString)).lineLimit(1)
        }
        .pickyFont(size: 10.5, weight: .semibold)
        .foregroundStyle(DS.Colors.textSecondary)
        .padding(.horizontal, 7) // design-token-exception: 20pt capsule chip inset
        .frame(height: 20)
        .background(Capsule().fill(DS.Colors.surface3))
    }

    private func speakerLabel(_ speaker: PickyMeetingCardSpeaker?) -> String {
        switch speaker {
        case .me: L10n.t("meeting.card.speaker.me")
        case .them: L10n.t("meeting.card.speaker.them")
        case nil: ""
        }
    }

    private func controls(isPaused: Bool) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Spacer()
            PickyMeetingCardButton(
                title: PickyMeetingCardPolicy.pauseButtonTitle(isPaused: isPaused).text,
                symbol: isPaused ? "play.fill" : "pause.fill", role: .secondary, action: callbacks.onTogglePause)
            PickyMeetingCardButton(title: L10n.t("meeting.card.stop"), symbol: "stop.fill", role: .destructive, action: callbacks.onStop)
        }
        .padding(.top, DS.Spacing.space1)
    }

    private func stepsBody(_ steps: [PickyMeetingStep], note: PickyMeetingCopy, shortcut: PickyMeetingShortcut?, onShortcut: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2 + 2) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in stepRow(step) }
            Text(verbatim: note.text)
                .pickyFont(size: 11.5)
                .foregroundStyle(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2) // design-token-exception: note sits 2pt under the stack's 10pt spacing
            if let shortcut {
                HStack(spacing: DS.Spacing.space2) {
                    Text(verbatim: shortcut.detail.text)
                        .pickyFont(size: 11)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: DS.Spacing.space2)
                    PickyMeetingCardButton(title: shortcut.title.text, symbol: nil, role: .secondary, action: onShortcut)
                }
            }
        }
        .padding(DS.Spacing.space3 + 2)
    }

    private func stepRow(_ step: PickyMeetingStep) -> some View {
        HStack(spacing: DS.Spacing.space2 + 2) {
            switch step.state {
            case .done:
                Image(systemName: "checkmark.circle.fill").font(.system(size: 13)).foregroundStyle(DS.Colors.successText) // design-token-exception: step glyph sized to the 12.5pt title.
            case .running:
                PickyMeetingProgressRing()
            case .paused:
                Image(systemName: "clock").font(.system(size: 13)).foregroundStyle(DS.Colors.warningText) // design-token-exception: step glyph sized to the 12.5pt title.
            case .waiting:
                Image(systemName: "circle").font(.system(size: 13)).foregroundStyle(DS.Colors.textTertiary) // design-token-exception: step glyph sized to the 12.5pt title.
            }
            Text(verbatim: step.title.text)
                .pickyFont(size: 12.5, weight: step.state == .running ? .semibold : .regular)
                .foregroundStyle(step.state == .waiting ? DS.Colors.textTertiary : DS.Colors.textPrimary)
            if let detail = step.detail {
                Text(verbatim: detail.text).pickyFont(size: 11).foregroundStyle(DS.Colors.textTertiary)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    private func doneBody(_ done: PickyMeetingCardDone) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            doneScroll(done)
            if let virtual = done.virtual {
                divider
                continueConversationRow(virtual)
            }
        }
    }

    /// A finished virtual meeting can go on: the notes are written again once it ends a second time, or for the first time when the
    /// user said nothing before.
    private func continueConversationRow(_ virtual: PickyMeetingCardVirtualDone) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(verbatim: PickyVirtualMeetingPolicy.continueNote(virtual).text)
                .pickyFont(size: 11)
                .foregroundStyle(DS.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: DS.Spacing.space2)
            PickyMeetingCardButton(
                title: L10n.t("meeting.virtual.resume"), symbol: "bubble.left.and.bubble.right", role: .secondary, isBusy: virtual.isContinuing,
                action: callbacks.onContinueConversation)
        }
        .padding(.horizontal, DS.Spacing.space3 + 2)
        .padding(.vertical, DS.Spacing.space2 + 2)
    }

    private func doneScroll(_ done: PickyMeetingCardDone) -> some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: DS.Spacing.space2 + 2) {
                if done.virtual?.hasNotes == false {
                    // The user said nothing, so nothing was written up; going on with the conversation writes the notes.
                    Text(verbatim: L10n.t("meeting.virtual.card.noNotes"))
                        .pickyFont(size: 12)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    PickyMainAgentMarkdownText(markdown: done.summaryMarkdown, density: .compact)
                }
                if let feedback = PickyVirtualMeetingPolicy.feedback(done.virtual) {
                    Text(verbatim: L10n.t("meeting.virtual.card.feedback"))
                        .pickyFont(size: 11.5, weight: .semibold)
                        .foregroundStyle(DS.Colors.textPrimary)
                    PickyMainAgentMarkdownText(markdown: feedback, density: .compact)
                }
                if !done.actions.isEmpty {
                    // The one hand-off button sits on the list's header line, so it stays in view however long the summary or the
                    // list is (the Hub puts it in the same place). It shows only when something can be handed off.
                    HStack(alignment: .center) {
                        Text(verbatim: L10n.t("meeting.card.actions.title", Int64(done.actions.count)))
                            .pickyFont(size: 11.5, weight: .semibold)
                            .foregroundStyle(DS.Colors.textPrimary)
                        Spacer(minLength: DS.Spacing.space2)
                        if PickyMeetingHandoffSelectionPolicy.offersHandoff(done.actions) {
                            PickyMeetingCardButton(
                                title: PickyMeetingCardPolicy.handoffButtonTitle.text,
                                symbol: "arrow.turn.up.right", role: .primary, action: callbacks.onHandOff)
                        }
                    }
                    .padding(.top, 2) // design-token-exception: header sits 2pt under the stack's 10pt spacing
                    PickyMeetingActionListView(
                        rows: done.actions,
                        canOpenPickle: { PickyMeetingActionRowPolicy.dockKnowsPickle($0) },
                        onSetDone: callbacks.onSetActionDone,
                        onRemove: callbacks.onRemoveAction,
                        onOpenPickle: callbacks.onOpenPickle,
                        onRetry: callbacks.onRetryAction)
                }
            }
            .padding(DS.Spacing.space3 + 2)
        }
        .frame(maxHeight: 480)
    }
}

// MARK: - Conversation

extension PickyMeetingCardView {
    /// A virtual meeting's live card: notices, the newest lines with the other side named after the persona, what the floor is doing,
    /// and the buttons. The field under it (or none while paused) comes from the card's composer policy.
    func conversationBody(_ conversation: PickyMeetingCardConversation) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            ForEach(Array(PickyVirtualMeetingPolicy.banners(conversation).enumerated()), id: \.offset) { _, banner in
                conversationBanner(banner)
            }
            conversationLines(PickyMeetingCardPolicy.visibleLines(conversation.lines), personaName: conversation.personaName)
            conversationStatus(PickyVirtualMeetingPolicy.status(conversation))
            HStack(spacing: DS.Spacing.space2) {
                Spacer()
                ForEach(Array(PickyVirtualMeetingPolicy.controls(floor: conversation.floor).enumerated()), id: \.offset) { _, control in
                    PickyMeetingCardButton(title: control.title.text, symbol: control.symbol, role: control.role) {
                        switch control.action {
                        case .togglePause: callbacks.onTogglePause()
                        case .stop: callbacks.onStop()
                        }
                    }
                }
            }
            .padding(.top, DS.Spacing.space1)
        }
        .padding(DS.Spacing.space3 + 2)
    }

    /// The speaker column is as wide as the longer of "나" and the persona's name, up to a cap where a long name is cut.
    private func conversationLines(_ lines: [PickyMeetingCardLine], personaName: String) -> some View {
        let me = L10n.t("meeting.card.speaker.me")
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    PickyCappedWidthLayout(cap: Self.speakerColumnLimit) {
                        ZStack(alignment: .leading) {
                            Text(verbatim: me).hidden()
                            Text(verbatim: personaName).hidden()
                            Text(verbatim: line.speaker == .me ? me : personaName)
                                .foregroundStyle(line.speaker == .me ? DS.Colors.accentText : DS.Colors.textSecondary)
                        }
                        .pickyFont(size: 10.5, weight: .semibold)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    }
                    Text(verbatim: line.text)
                        .pickyFont(size: 12.5)
                        .foregroundStyle(line.isFinal ? DS.Colors.textBody : DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// Where a long persona name is cut in the speaker column.
    static let speakerColumnLimit: CGFloat = 96

    private func conversationStatus(_ status: PickyVirtualMeetingStatus) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
            Image(systemName: status.symbol).pickyFont(size: 10, weight: .semibold)
            Text(verbatim: status.copy.text).pickyFont(size: 11.5).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(status.isWarning ? DS.Colors.cautionText : DS.Colors.textSecondary)
        .padding(.top, DS.Spacing.space1)
        .accessibilityElement(children: .combine)
    }

    /// The shape of the recording's health banner.
    private func conversationBanner(_ banner: PickyVirtualMeetingBanner) -> some View {
        let text = banner.tone == .accent ? DS.Colors.accentText : DS.Colors.cautionText
        let fill = banner.tone == .accent ? DS.Colors.accent : DS.Colors.caution
        return HStack(alignment: .top, spacing: 6) {
            Image(systemName: banner.symbol).font(.system(size: 10, weight: .semibold)) // design-token-exception: glyph beside 11pt notice text.
            Text(verbatim: banner.copy.text).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .pickyFont(size: 11, weight: .medium)
        .foregroundStyle(text)
        .padding(.horizontal, DS.Spacing.space2 + 2)
        .padding(.vertical, 6) // design-token-exception: two-line banner inset
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(fill.opacity(0.12)))
        .accessibilityElement(children: .combine)
    }
}

/// Gives its one subview its natural width up to `cap`, and no more: a short persona name keeps the column narrow, a long one is cut.
/// A `frame(maxWidth:)` would instead stretch the column to the cap whatever the name.
private struct PickyCappedWidthLayout: Layout {
    let cap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let subview = subviews.first else { return .zero }
        return subview.sizeThatFits(capped(subview))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let subview = subviews.first else { return }
        subview.place(at: bounds.origin, anchor: .topLeading, proposal: capped(subview))
    }

    /// Keeps the row's first-text-baseline alignment: the name and the line's text sit on one baseline.
    func explicitAlignment(
        of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
    ) -> CGFloat? {
        guard let subview = subviews.first else { return nil }
        return bounds.minY + subview.dimensions(in: capped(subview))[guide]
    }

    private func capped(_ subview: LayoutSubview) -> ProposedViewSize {
        ProposedViewSize(width: min(subview.sizeThatFits(.unspecified).width, cap), height: nil)
    }
}

/// Draws `content` with the current time, and once more at `date` when that is still ahead; with no date it draws once. The
/// schedule ends there, so nothing keeps ticking afterwards.
private struct PickyMeetingTimedBody<Content: View>: View {
    let from: Date?
    @ViewBuilder let content: (Date) -> Content

    var body: some View {
        if let from {
            TimelineView(OnceAt(date: from)) { context in content(context.date) }
        } else {
            content(Date())
        }
    }

    private struct OnceAt: TimelineSchedule {
        let date: Date

        func entries(from startDate: Date, mode: TimelineScheduleMode) -> [Date] {
            startDate < date ? [startDate, date] : [startDate]
        }
    }
}

/// The card's own small button: 26pt tall, Action Blue when primary, red when it ends something.
struct PickyMeetingCardButton: View {
    enum Role {
        case primary
        case secondary
        case destructive
    }

    let title: String
    let symbol: String?
    let role: Role
    var isEnabled = true
    /// The command is on its way: a small spinner stands in for the glyph and the button takes no second press.
    var isBusy = false
    let action: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        let isActive = isEnabled && !isBusy
        Button(action: action) {
            HStack(spacing: 4) {
                if isBusy {
                    ProgressView().controlSize(.mini).accessibilityHidden(true)
                } else if let symbol {
                    Image(systemName: symbol).font(.system(size: 10, weight: .semibold)) // design-token-exception: glyph beside 11.5pt button text.
                }
                Text(verbatim: title).lineLimit(1)
            }
            .pickyFont(size: 11.5, weight: .semibold)
            .fixedSize()
            .foregroundStyle(role == .secondary ? DS.Colors.textPrimary : DS.Colors.textOnAccent)
            .padding(.horizontal, DS.Spacing.space2 + 2)
            .frame(height: 26)
            .background(shape.fill(fill))
            .contentShape(shape)
            .opacity(isActive ? 1 : 0.5)
        }
        .buttonStyle(.plain)
        .disabled(!isActive)
        .hoverAffordance()
        .accessibilityLabel(title)
    }

    private var fill: Color {
        switch role {
        case .primary: DS.Colors.accent
        case .secondary: DS.Colors.surface3
        case .destructive: DS.Colors.destructive
        }
    }
}

/// The memo or question field. It owns its draft so typing re-renders nothing else on the card. After a send it says
/// `confirmation` in place of the placeholder for a moment, so the user sees the words went somewhere.
struct PickyMeetingCardComposer: View {
    let placeholder: String
    var confirmation: String?
    let onSubmit: (String) -> Void
    @State private var draft = ""
    @State private var showsConfirmation = false
    @State private var confirmationTask: Task<Void, Never>?

    /// How long the confirmation replaces the placeholder.
    static let confirmationDuration: Duration = .seconds(2)

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            TextField(showsConfirmation ? (confirmation ?? placeholder) : placeholder, text: $draft)
                .textFieldStyle(.plain)
                .pickyFont(size: 12)
                .foregroundStyle(DS.Colors.textPrimary)
                .onSubmit(send)
                .onChange(of: draft) { _, newValue in if !newValue.isEmpty { showsConfirmation = false } }
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 10, weight: .bold)) // design-token-exception: send glyph inside a 22pt circle.
                    .foregroundStyle(canSend ? DS.Colors.textOnAccent : DS.Colors.textTertiary)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(canSend ? DS.Colors.accent : DS.Colors.surface3))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel(L10n.t("meeting.card.composer.send"))
        }
        .padding(.horizontal, DS.Spacing.space2 + 2)
        .frame(height: 34)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
        .onDisappear { confirmationTask?.cancel() }
    }

    private var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        onSubmit(text)
        guard confirmation != nil else { return }
        showsConfirmation = true
        confirmationTask?.cancel()
        confirmationTask = Task { @MainActor in
            try? await Task.sleep(for: Self.confirmationDuration)
            guard !Task.isCancelled else { return }
            showsConfirmation = false
        }
    }
}
