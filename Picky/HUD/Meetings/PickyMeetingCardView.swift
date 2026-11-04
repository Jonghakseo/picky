//
//  PickyMeetingCardView.swift
//  Picky
//
//  The meeting card: what the dock's meeting row opens. It is as wide as a conversation card
//  and shows one phase at a time: the live transcript while recording, the steps while
//  the recording becomes notes, and the notes with their action list afterwards. It draws
//  `PickyMeetingCardPresentation` and calls `PickyMeetingCardCallbacks`; the app integration
//  owns the meeting store, the engines, and the panel that hosts it.
//
//  Typing a memo re-renders only `PickyMeetingCardComposer`, which keeps its own draft.
//

import SwiftUI

struct PickyMeetingCardView: View {
    let presentation: PickyMeetingCardPresentation
    var callbacks = PickyMeetingCardCallbacks()

    /// The user's checkbox choices; anything untouched follows `PickyMeetingActionSelectionPolicy`.
    @State private var selectionOverrides: [Int: Bool] = [:]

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
        case .summarizing, .groqBudgetWait: nil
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
        }
    }

    @ViewBuilder private var headerTrailing: some View {
        switch presentation.phase {
        case .live, .liveUnavailable:
            Text(verbatim: PickyMeetingTimeFormat.elapsed(presentation.elapsed))
                .pickyFont(size: 13, weight: .semibold)
                .monospacedDigit()
                .foregroundStyle(DS.Colors.destructiveText)
        case .summarizing, .groqBudgetWait:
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
        case .live(let live): liveBody(live)
        case .liveUnavailable(let isPaused, let health): unavailableBody(isPaused: isPaused, health: health)
        case .summarizing(let progress): stepsBody(PickyMeetingCardPolicy.steps(for: progress),
                                                   note: PickyMeetingCopy("meeting.card.summarizing.note"),
                                                   appleShortcut: PickyMeetingCardPolicy.offersAppleShortcut(progress)
                                                       ? PickyMeetingCopy("meeting.card.shortcut.all") : nil,
                                                   onAppleShortcut: callbacks.onFinishWithApple)
        case .groqBudgetWait(let progress): stepsBody(PickyMeetingCardPolicy.steps(for: progress),
                                                      note: PickyMeetingCopy("meeting.card.budget.note"),
                                                      appleShortcut: PickyMeetingCopy("meeting.card.shortcut.rest"),
                                                      onAppleShortcut: callbacks.onFinishRestWithApple)
        case .done(let done): doneBody(done)
        }
    }

    private func liveBody(_ live: PickyMeetingCardLive) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if live.showsConsentNotice { consentNotice }
            healthBanner(live.health)
            Text(verbatim: L10n.t("meeting.card.live.caption"))
                .pickyFont(size: 11, weight: .semibold)
                .foregroundStyle(DS.Colors.textTertiary)
                .padding(.top, 2) // design-token-exception: caption sits 2pt under the stack's 8pt spacing
            liveLines(live.lines)
            strayCandidates(live.strayCandidates)
            controls(isPaused: live.isPaused, candidateCount: PickyMeetingCardPolicy.candidateCount(live))
        }
        .padding(DS.Spacing.space3 + 2)
    }

    private func unavailableBody(isPaused: Bool, health: PickyMeetingCardHealth) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            healthBanner(health)
            Text(verbatim: L10n.t("meeting.card.unavailable.note"))
                .pickyFont(size: 11.5)
                .foregroundStyle(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            controls(isPaused: isPaused, candidateCount: 0)
        }
        .padding(DS.Spacing.space3 + 2)
    }

    /// Shown once, so attendees hear about the recording; copying the notice is the one action, the x only hides it.
    private var consentNotice: some View {
        HStack(spacing: 6) {
            Image(systemName: "info.circle").font(.system(size: 10, weight: .semibold)) // design-token-exception: glyph beside 11pt notice text.
            Text(verbatim: L10n.t("meeting.card.consent.text")).lineLimit(1)
            Spacer(minLength: 4)
            Button(action: callbacks.onCopyConsentNotice) {
                Text(verbatim: L10n.t("meeting.card.consent.copy")).foregroundStyle(DS.Colors.accentText).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverAffordance()
            Button(action: callbacks.onDismissConsentNotice) {
                Image(systemName: "xmark")
                    .font(.system(size: 8.5, weight: .bold)) // design-token-exception: dismiss glyph smaller than any text role.
                    .foregroundStyle(DS.Colors.textTertiary)
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("meeting.card.consent.dismiss"))
        }
        .pickyFont(size: 11, weight: .medium)
        .foregroundStyle(DS.Colors.textSecondary)
        .padding(.horizontal, DS.Spacing.space2 + 2)
        .frame(height: 28)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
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
                    Text(verbatim: speakerLabel(line.speaker))
                        .pickyFont(size: 10.5, weight: .semibold)
                        .foregroundStyle(line.speaker == .me ? DS.Colors.accentText : DS.Colors.textSecondary)
                        .frame(width: 26, alignment: .leading)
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

    private func candidateChip(_ title: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: "checklist").font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside 10.5pt chip text.
            Text(verbatim: L10n.t("meeting.card.candidate", title as NSString)).lineLimit(1)
        }
        .pickyFont(size: 10.5, weight: .semibold)
        .foregroundStyle(DS.Colors.accentText)
        .padding(.horizontal, 7) // design-token-exception: 20pt capsule chip inset
        .frame(height: 20)
        .background(Capsule().fill(DS.Colors.accent.opacity(0.12)))
    }

    private func speakerLabel(_ speaker: PickyMeetingCardSpeaker?) -> String {
        switch speaker {
        case .me: L10n.t("meeting.card.speaker.me")
        case .them: L10n.t("meeting.card.speaker.them")
        case nil: ""
        }
    }

    private func controls(isPaused: Bool, candidateCount: Int) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            if candidateCount > 0 {
                Text(verbatim: L10n.t("meeting.card.candidates", Int64(candidateCount)))
                    .pickyFont(size: 11)
                    .foregroundStyle(DS.Colors.textTertiary)
            }
            Spacer()
            PickyMeetingCardButton(
                title: PickyMeetingCardPolicy.pauseButtonTitle(isPaused: isPaused).text,
                symbol: isPaused ? "play.fill" : "pause.fill", role: .secondary, action: callbacks.onTogglePause)
            PickyMeetingCardButton(title: L10n.t("meeting.card.stop"), symbol: "stop.fill", role: .destructive, action: callbacks.onStop)
        }
        .padding(.top, DS.Spacing.space1)
    }

    private func stepsBody(_ steps: [PickyMeetingStep], note: PickyMeetingCopy, appleShortcut: PickyMeetingCopy?, onAppleShortcut: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2 + 2) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in stepRow(step) }
            Text(verbatim: note.text)
                .pickyFont(size: 11.5)
                .foregroundStyle(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2) // design-token-exception: note sits 2pt under the stack's 10pt spacing
            if let appleShortcut {
                HStack {
                    Spacer()
                    PickyMeetingCardButton(title: appleShortcut.text, symbol: nil, role: .secondary, action: onAppleShortcut)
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
        let selected = PickyMeetingActionSelectionPolicy.selectedNumbers(done.actions, overrides: selectionOverrides)
        return ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: DS.Spacing.space2 + 2) {
                PickyMainAgentMarkdownText(markdown: done.summaryMarkdown, density: .compact)
                if !done.actions.isEmpty {
                    HStack {
                        Text(verbatim: L10n.t("meeting.card.actions.title", Int64(done.actions.count)))
                            .pickyFont(size: 11.5, weight: .semibold)
                            .foregroundStyle(DS.Colors.textPrimary)
                        Spacer()
                        Text(verbatim: L10n.t("meeting.card.actions.selected", Int64(selected.count)))
                            .pickyFont(size: 11)
                            .foregroundStyle(DS.Colors.textTertiary)
                    }
                    .padding(.top, 2) // design-token-exception: header sits 2pt under the stack's 10pt spacing
                    PickyMeetingActionListView(
                        rows: done.actions, overrides: selectionOverrides,
                        onToggleSelected: toggle(in: done.actions),
                        onOpenPickle: callbacks.onOpenPickle, onRetry: callbacks.onRetryAction)
                    HStack {
                        Spacer()
                        PickyMeetingCardButton(
                            title: PickyMeetingCardPolicy.processButtonTitle(selectedCount: selected.count).text,
                            symbol: "arrow.turn.up.right", role: .primary, isEnabled: !selected.isEmpty
                        ) { callbacks.onProcessSelected(selected) }
                    }
                }
            }
            .padding(DS.Spacing.space3 + 2)
        }
        .frame(maxHeight: 480)
    }

    private func toggle(in rows: [PickyMeetingActionRow]) -> (Int) -> Void {
        { number in
            guard let row = rows.first(where: { $0.number == number }) else { return }
            let current = PickyMeetingActionSelectionPolicy.isSelected(row, overrides: selectionOverrides)
            selectionOverrides[number] = !current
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
    let action: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        Button(action: action) {
            HStack(spacing: 4) {
                if let symbol { Image(systemName: symbol).font(.system(size: 10, weight: .semibold)) } // design-token-exception: glyph beside 11.5pt button text.
                Text(verbatim: title).lineLimit(1)
            }
            .pickyFont(size: 11.5, weight: .semibold)
            .fixedSize()
            .foregroundStyle(role == .secondary ? DS.Colors.textPrimary : DS.Colors.textOnAccent)
            .padding(.horizontal, DS.Spacing.space2 + 2)
            .frame(height: 26)
            .background(shape.fill(fill))
            .contentShape(shape)
            .opacity(isEnabled ? 1 : 0.5)
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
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
