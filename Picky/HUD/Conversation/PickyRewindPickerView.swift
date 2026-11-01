//
//  PickyRewindPickerView.swift
//  Picky
//
//  HUD sheet for choosing where a conversation goes back to. Each row is a message the user sent or the
//  answer that closed a turn. Picking an answer keeps the conversation up to it; picking a message sends it
//  back to the input box. Row wording and selection effects live in `PickyRewindPickerPresentation`.
//

import SwiftUI

struct PickyRewindPickerView: View {
    let session: PickyConversationSessionCard
    let commands: any PickySessionCommands

    @Environment(\.dismiss) private var dismiss
    @State private var targets: [PickyRewindTarget] = []
    @State private var selectedTargetID: String?
    @State private var isLoading = true
    @State private var errorMessage: String?

    var body: some View {
        PickyRewindPickerContent(
            sessionTitle: session.title,
            targets: targets,
            isLoading: isLoading,
            errorMessage: errorMessage,
            selectedTargetID: $selectedTargetID,
            onCancel: { dismiss() },
            onConfirm: confirmSelection
        )
        .task { await loadTargets() }
    }

    @MainActor
    private func loadTargets() async {
        isLoading = true
        errorMessage = nil
        selectedTargetID = nil
        do {
            targets = try await commands.loadRewindTargets(sessionID: session.id)
        } catch {
            targets = []
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    private func confirmSelection(_ entryID: String) {
        let sessionID = session.id
        dismiss()
        Task { await commands.rewind(sessionID: sessionID, toEntry: entryID) }
    }
}

/// The sheet's layout, with no loading of its own, so every state can be drawn from plain values.
struct PickyRewindPickerContent: View {
    let sessionTitle: String
    let targets: [PickyRewindTarget]
    var isLoading = false
    var errorMessage: String?
    @Binding var selectedTargetID: String?
    var onCancel: () -> Void = { }
    var onConfirm: (String) -> Void = { _ in }

    /// Tall enough for about eight rows at 100% text size before the list scrolls; the sheet stays well inside a card.
    static let listMaxHeight: CGFloat = 360

    @FocusState private var listHasFocus: Bool

    private var presentation: PickyRewindPickerPresentation {
        PickyRewindPickerPresentation(targets: targets, selectedID: selectedTargetID)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            content
            if !isLoading, errorMessage == nil, !targets.isEmpty { footerText }
            buttons
        }
        .padding(18)
        .frame(width: 420, alignment: .leading)
        .background(DS.Colors.surface1)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("hud.rewind.title")
                .font(PickyHUDTypography.title)
                .foregroundColor(DS.Colors.textPrimary)
            Text(sessionTitle)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
                .truncationMode(.tail)
            Text("hud.rewind.intro")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, DS.Spacing.space1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var content: some View {
        if isLoading {
            ProgressView()
                .frame(maxWidth: .infinity, minHeight: 140, alignment: .center)
        } else if let errorMessage {
            Text(errorMessage)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.destructiveText)
                .frame(maxWidth: .infinity, minHeight: 140, alignment: .center)
        } else if targets.isEmpty {
            Text("hud.rewind.empty")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textTertiary)
                .frame(maxWidth: .infinity, minHeight: 140, alignment: .center)
        } else {
            list
        }
    }

    private var list: some View {
        let presentation = presentation
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(targets.enumerated()), id: \.element.entryId) { index, target in
                        if presentation.dividerPlacement == .above(entryID: target.entryId) { keptDivider }
                        PickyRewindRowView(
                            target: target,
                            state: presentation.rowState(at: index),
                            createdAtText: target.createdAt.map { Self.relativeTimestamp(for: $0) },
                            onSelect: { selectedTargetID = target.entryId }
                        )
                        .id(target.entryId)
                        if presentation.dividerPlacement == .below(entryID: target.entryId) { keptDivider }
                    }
                }
                .padding(.vertical, 2)
            }
            .frame(maxHeight: Self.listMaxHeight)
            // Opens on the newest rows: that is where nearly every rewind happens.
            .defaultScrollAnchor(.bottom)
            .focusable()
            .focusEffectDisabled()
            .focused($listHasFocus)
            .onKeyPress(.upArrow) { moveSelection(by: -1, proxy: proxy) }
            .onKeyPress(.downArrow) { moveSelection(by: 1, proxy: proxy) }
            .onAppear { listHasFocus = true }
        }
    }

    private func moveSelection(by step: Int, proxy: ScrollViewProxy) -> KeyPress.Result {
        guard let next = presentation.selectionMoved(by: step) else { return .ignored }
        selectedTargetID = next
        withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(next) }
        return .handled
    }

    private var keptDivider: some View {
        HStack(spacing: 8) {
            Rectangle().fill(DS.Colors.borderStrong.opacity(0.6)).frame(height: 1)
            Text("hud.rewind.keptDivider")
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
                .fixedSize()
            Rectangle().fill(DS.Colors.borderStrong.opacity(0.6)).frame(height: 1)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var footerText: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(summaryText)
                .foregroundColor(presentation.mode == .none ? DS.Colors.textTertiary : DS.Colors.textSecondary)
            Text("hud.rewind.undoHint")
                .foregroundColor(DS.Colors.textTertiary)
        }
        .font(PickyHUDTypography.supporting)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var summaryText: String {
        switch presentation.summary {
        case .pickToSeeRemoved: L10n.t("hud.rewind.summary.none")
        case .removesMessagesAndReplies(let count): L10n.t("hud.rewind.summary.keep", count)
        case .messageReturnsReplyRemoved: L10n.t("hud.rewind.summary.edit.reply")
        case .messageReturnsLaterRemoved: L10n.t("hud.rewind.summary.edit.later")
        case .messageReturns: L10n.t("hud.rewind.summary.edit.only")
        }
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            Button("hud.rewind.cancel", action: onCancel)
                .keyboardShortcut(.cancelAction)

            Button(LocalizedStringKey(presentation.confirmTitleKey)) {
                if let selected = presentation.selectedTarget { onConfirm(selected.entryId) }
            }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.defaultAction)
            .disabled(presentation.selectedTarget == nil)
        }
    }

    private static func relativeTimestamp(for date: Date) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.unitsStyle = .abbreviated
        return formatter.localizedString(for: date, relativeTo: Date())
    }
}

/// One bubble in the rewind list. A message the user sent sits on the right, an answer on the left; the label under
/// the text names the speaker too, so the bubble color is never the only cue.
struct PickyRewindRowView: View {
    let target: PickyRewindTarget
    let state: PickyRewindPickerPresentation.RowState
    let createdAtText: String?
    var onSelect: () -> Void = { }

    private var isUser: Bool { target.role == .user }
    private var removed: Bool { state == .removed }
    private var chosen: Bool { state == .chosen }
    private var isCurrent: Bool { state == .current }

    var body: some View {
        let row = HStack(alignment: .top, spacing: 8) {
            if isUser {
                Spacer(minLength: 28)
                bubble
                roleIcon
            } else {
                roleIcon
                bubble
                Spacer(minLength: 28)
            }
        }
        return Button(action: onSelect) { row.contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .disabled(isCurrent)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityLabel)
            .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }

    private var bubble: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: statusSymbol)
                .pickyFont(size: 13, weight: .semibold)
                .foregroundColor(chosen ? DS.Colors.accentText : removed ? DS.Colors.destructiveText : DS.Colors.textTertiary)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 5) {
                Text(target.displayText)
                    .font(PickyHUDTypography.supporting)
                    .strikethrough(removed, color: DS.Colors.textTertiary)
                    .foregroundColor(textColor)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 6) {
                    Text(metaLine)
                        .font(PickyHUDTypography.meta)
                        .foregroundColor(DS.Colors.textTertiary)
                        .lineLimit(1)
                    if target.showsImageChip {
                        badge(target.imageCountText, symbol: "photo", foreground: DS.Colors.textSecondary, background: DS.Colors.surface3.opacity(0.8))
                    }
                    if removed {
                        badge(L10n.t("hud.rewind.badge.removed"), symbol: "trash", foreground: DS.Colors.destructiveText, background: DS.Colors.destructive.opacity(0.14))
                    } else if chosen && isUser {
                        badge(L10n.t("hud.rewind.badge.backToInput"), symbol: "arrow.down.to.line", foreground: DS.Colors.accentText, background: DS.Colors.accentSubtle.opacity(0.7))
                    } else if isCurrent {
                        badge(L10n.t("hud.rewind.currentPosition"), symbol: nil, foreground: DS.Colors.textSecondary, background: DS.Colors.surface3.opacity(0.8))
                    }
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(fill))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .stroke(stroke, lineWidth: chosen ? 1.5 : 1)
        )
        .help(target.detail ?? "")
    }

    private var roleIcon: some View {
        Image(systemName: isUser ? "person.fill" : "sparkle")
            .pickyFont(size: 10.5, weight: .semibold)
            .foregroundColor(isUser ? DS.Colors.accentText : DS.Colors.textSecondary)
            .frame(width: 22, height: 22)
            .background(Circle().fill(isUser ? DS.Colors.accentSubtle.opacity(0.6) : DS.Colors.surface3.opacity(0.9)))
            .opacity(removed || isCurrent ? 0.5 : 1)
            .padding(.top, 1) // design-token-exception: optical nudge aligning the 22pt role badge with the first text line
    }

    private var statusSymbol: String {
        if chosen { return "checkmark.circle.fill" }
        if removed { return "minus.circle" }
        if isCurrent { return target.status == .cancelled ? "stop.circle" : "circle.dashed" }
        return "circle"
    }

    private var textColor: Color {
        removed || isCurrent || target.displaysPlaceholder ? DS.Colors.textTertiary : DS.Colors.textPrimary
    }

    private var fill: Color {
        if removed { return DS.Colors.destructive.opacity(0.07) }
        if isUser { return DS.Colors.accentSubtle.opacity(chosen ? 0.95 : isCurrent ? 0.45 : 0.7) }
        return DS.Colors.surface3.opacity(isCurrent ? 0.45 : 0.84)
    }

    private var stroke: Color {
        if chosen { return DS.Colors.accentText.opacity(0.7) }
        if removed { return DS.Colors.destructive.opacity(0.28) }
        return DS.Colors.borderSubtle.opacity(0.55)
    }

    private var metaLine: String {
        [target.roleLabel, createdAtText].compactMap { $0 }.joined(separator: " · ")
    }

    private var accessibilityLabel: String {
        var parts = [metaLine, target.displayText]
        if chosen { parts.append(L10n.t(isUser ? "hud.rewind.badge.backToInput" : "hud.rewind.a11y.keptUpToHere")) }
        if removed { parts.append(L10n.t("hud.rewind.badge.removed")) }
        if isCurrent { parts.append(L10n.t("hud.rewind.currentPosition")) }
        return parts.joined(separator: ", ")
    }

    private func badge(_ text: String, symbol: String?, foreground: Color, background: Color) -> some View {
        HStack(spacing: 3) {
            if let symbol { Image(systemName: symbol).pickyFont(size: 8.5, weight: .semibold) }
            Text(text).font(PickyHUDTypography.meta)
        }
        .foregroundColor(foreground)
        .padding(.horizontal, 6)
        .padding(.vertical, 2) // design-token-exception: compact status capsule sized to the meta text line
        .background(Capsule(style: .continuous).fill(background))
        .fixedSize()
    }
}
