//
//  PickyMeetingActionRowView.swift
//  Picky
//
//  One action of a meeting, drawn the same way on the meeting card and in the Hub (rule 0-7 of design/proposals/meeting-ux-2026-11.md).
//  On the left the done circle (a progress ring while a Pickle works, a caution mark when the hand-off failed). In the middle the
//  title, where in the recording the promise was made, and a line that says why it went back to open. On the right only where
//  the action stands: a quiet tag, a link to its Pickle, or "다시 맡기기", and at the edge a delete mark that shows under the
//  pointer (the row's context menu has it too). Handing work off is not a row's business: the list's header has one button for it. `PickyMeetingActionRowPolicy` decides what each state shows; the style only says how big and in which colors,
//  so each surface keeps its own typography.
//

import SwiftUI

/// The typography, colors, and sizes one surface draws an action row with.
struct PickyMeetingActionRowStyle {
    enum ButtonFeedback {
        /// The HUD's own: the control brightens under the pointer.
        case hudHover
        /// The Hub's: the control dims while pressed.
        case hubPress
    }

    var titleSize: CGFloat
    var captionSize: CGFloat
    var tagWeight: Font.Weight
    /// The done circle and the caution mark.
    var glyphSize: CGFloat
    var ringSize: CGFloat
    /// The gap between the leading glyph and the text, and the row's inner padding above and below.
    var columnSpacing: CGFloat
    var verticalPadding: CGFloat
    var chipHeight: CGFloat
    var chipInset: CGFloat
    var chipCornerRadius: CGFloat
    var feedback: ButtonFeedback
    var isTitleSelectable: Bool
    var textPrimary: Color
    var textSecondary: Color
    var textTertiary: Color
    var openCircle: Color
    var evidenceTime: Color
    var accent: Color
    var success: Color
    var warning: Color
    var hairline: Color

    static var hud: PickyMeetingActionRowStyle {
        PickyMeetingActionRowStyle(
            titleSize: 12.5, captionSize: 10.5, tagWeight: .semibold,
            glyphSize: 13, ringSize: 12,
            columnSpacing: DS.Spacing.space2 + 2, verticalPadding: DS.Spacing.space2 - 1,
            chipHeight: 22, chipInset: DS.Spacing.space2, chipCornerRadius: DS.CornerRadius.control,
            feedback: .hudHover, isTitleSelectable: false,
            textPrimary: DS.Colors.textPrimary, textSecondary: DS.Colors.textSecondary, textTertiary: DS.Colors.textTertiary,
            openCircle: DS.Colors.textTertiary, evidenceTime: DS.Colors.accentText,
            accent: DS.Colors.accentText, success: DS.Colors.successText, warning: DS.Colors.warningText,
            hairline: DS.Colors.borderSubtle)
    }
}

struct PickyMeetingActionRowView: View {
    let row: PickyMeetingActionRow
    var style: PickyMeetingActionRowStyle = .hud
    /// A narrow pane puts the status under the quote instead of beside the title.
    var isStacked = false
    /// Whether the link to the Pickle goes anywhere (the card: the dock knows it; the Hub: its window can open it).
    let canOpenPickle: Bool
    /// The new state: true sets the action done, false open again.
    let onSetDone: (Bool) -> Void
    /// 할 일 삭제: the action leaves the list for good.
    var onRemove: () -> Void = {}
    let onOpenPickle: () -> Void
    let onRetry: () -> Void
    @State private var isHovering = false
    @Environment(\.pickyMeetingActionRowRenderHover) private var renderHoverNumber

    var body: some View {
        let trailing = PickyMeetingActionRowPolicy.trailing(row)
        let canRemove = PickyMeetingActionRowPolicy.canRemove(row)
        HStack(alignment: .top, spacing: style.columnSpacing) {
            leading.padding(.top, 1) // design-token-exception: lines the leading glyph up with the title's first line
            VStack(alignment: .leading, spacing: 3) {
                title
                evidenceLine
                reasonLine
                if isStacked, trailing != .none { trailingView(trailing).padding(.top, 3) } // design-token-exception: status sits 3pt under the text column
            }
            Spacer(minLength: 6)
            if !isStacked { trailingView(trailing) }
            // Always laid out, so the row does not shift when the pointer comes in; a row that cannot be removed keeps the same edge.
            removeButton.opacity(canRemove && (isHovering || renderHoverNumber == row.number) ? 1 : 0).disabled(!canRemove)
        }
        .padding(.vertical, style.verticalPadding)
        .contentShape(Rectangle())
        .onHover { isHovering = $0 }
        .contextMenu {
            if canRemove { Button(L10n.t("meeting.action.remove"), systemImage: "trash", role: .destructive, action: onRemove) }
        }
        .accessibilityElement(children: .contain)
    }

    private var removeButton: some View {
        Button(action: onRemove) {
            Image(systemName: "xmark")
                .font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph sized like the ones beside the row's tags.
                .foregroundStyle(style.textTertiary)
                .frame(width: 16, height: style.chipHeight) // design-token-exception: a 16pt hit column at the row's edge, as tall as its tags.
                .contentShape(Rectangle())
        }
        .modifier(PickyMeetingActionButtonStyle(feedback: style.feedback))
        .help(L10n.t("meeting.action.remove"))
        .accessibilityLabel(L10n.t("meeting.action.remove"))
    }

    private var title: some View {
        let finished = PickyMeetingActionRowPolicy.isFinished(row)
        return Text(verbatim: row.title)
            .pickyFont(size: style.titleSize, weight: .medium)
            .foregroundStyle(finished ? style.textSecondary : style.textPrimary)
            .strikethrough(finished, color: style.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubSelectableText(style.isTitleSelectable)
    }

    @ViewBuilder private var evidenceLine: some View {
        let time = PickyMeetingActionRowPolicy.timeLabel(row)
        if time != nil || row.quote?.isEmpty == false {
            HStack(spacing: 4) {
                if let time { Text(verbatim: time).monospacedDigit().lineLimit(1).fixedSize().foregroundStyle(style.evidenceTime) }
                if let quote = row.quote, !quote.isEmpty {
                    Text(verbatim: "“\(quote)”").lineLimit(1).truncationMode(.tail)
                }
            }
            .pickyFont(size: style.captionSize)
            .foregroundStyle(style.textTertiary)
        }
    }

    @ViewBuilder private var reasonLine: some View {
        if let reason = PickyMeetingActionRowPolicy.reason(row) {
            Text(verbatim: reason.copy.text)
                .pickyFont(size: style.captionSize, weight: .medium)
                .foregroundStyle(reason.tone == .warning ? style.warning : style.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .help(reason.detail ?? "")
        }
    }

    // MARK: Leading

    @ViewBuilder private var leading: some View {
        switch PickyMeetingActionRowPolicy.leading(row) {
        case .toggle(let isDone):
            Button { onSetDone(!isDone) } label: {
                Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: style.glyphSize, weight: .medium)) // design-token-exception: status glyph sized to the row's first text line.
                    .foregroundStyle(isDone ? style.success : style.openCircle)
                    .contentShape(Circle())
            }
            .modifier(PickyMeetingActionButtonStyle(feedback: style.feedback))
            .accessibilityLabel(L10n.t(isDone ? "meeting.action.markOpen" : "meeting.action.markDone"))
        case .progress(let isFaint):
            PickyMeetingProgressRing(size: style.ringSize, color: style.accent).opacity(isFaint ? 0.6 : 1)
        case .attention:
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: style.glyphSize)) // design-token-exception: status glyph sized to the row's first text line.
                .foregroundStyle(style.warning)
                .accessibilityHidden(true)
        }
    }

    // MARK: Trailing

    @ViewBuilder private func trailingView(_ trailing: PickyMeetingActionTrailing) -> some View {
        switch trailing {
        case .none:
            EmptyView()
        case .tag(let title, let symbol):
            HStack(spacing: 4) {
                if let symbol { Image(systemName: symbol).font(.system(size: 9, weight: .semibold)) } // design-token-exception: glyph beside caption-size tag text.
                Text(verbatim: title.text).lineLimit(1)
            }
            .pickyFont(size: style.captionSize, weight: style.tagWeight)
            .foregroundStyle(style.textTertiary)
            .frame(height: style.chipHeight)
            .fixedSize()
        case .pickleLink(let title, let pickleTitle, let isFinished):
            let color = isFinished ? style.success : style.accent
            Button(action: onOpenPickle) { chip(title.text, symbol: "arrow.up.right", color: color) }
                .modifier(PickyMeetingActionButtonStyle(feedback: style.feedback))
                .disabled(!canOpenPickle)
                .help(pickleTitle ?? "")
        case .retry:
            Button(action: onRetry) { chip(PickyMeetingCopy("meeting.action.chip.retry").text, symbol: "arrow.clockwise", color: style.accent) }
                .modifier(PickyMeetingActionButtonStyle(feedback: style.feedback))
        }
    }

    /// The glyph comes first on both surfaces, like the tags beside it, so the card and the Hub draw the same chip.
    private func chip(_ title: String, symbol: String, color: Color) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside caption-size chip text.
            Text(verbatim: title).lineLimit(1)
        }
        .pickyFont(size: style.captionSize, weight: .semibold)
        .foregroundStyle(color)
        .padding(.horizontal, style.chipInset)
        .frame(height: style.chipHeight)
        .background(RoundedRectangle(cornerRadius: style.chipCornerRadius, style: .continuous).fill(color.opacity(0.12)))
        .fixedSize()
        .contentShape(Rectangle())
    }
}

extension EnvironmentValues {
    /// Static renders only: the number of the action whose row is drawn as if the pointer were over it.
    @Entry var pickyMeetingActionRowRenderHover: Int?
}

private struct PickyMeetingActionButtonStyle: ViewModifier {
    let feedback: PickyMeetingActionRowStyle.ButtonFeedback

    func body(content: Content) -> some View {
        switch feedback {
        case .hudHover: content.buttonStyle(.plain).hoverAffordance()
        case .hubPress: content.buttonStyle(PickyHubPressStyle())
        }
    }
}

/// A ring with a fixed gap: work is going on, without a spinner that never stops repeating.
struct PickyMeetingProgressRing: View {
    var size: CGFloat = 12
    var color: Color = DS.Colors.accent

    var body: some View {
        ZStack {
            Circle().stroke(color.opacity(0.25), lineWidth: 2)
            Circle().trim(from: 0, to: 0.62)
                .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: size, height: size)
        .padding(1) // design-token-exception: keeps the ring on the glyph grid of the other leading states
        .accessibilityHidden(true)
    }
}

/// The action list: rows with a hairline between them.
struct PickyMeetingActionListView: View {
    let rows: [PickyMeetingActionRow]
    var style: PickyMeetingActionRowStyle = .hud
    var isStacked = false
    let canOpenPickle: (PickyMeetingActionRow) -> Bool
    let onSetDone: (Int, Bool) -> Void
    var onRemove: (Int) -> Void = { _ in }
    let onOpenPickle: (Int) -> Void
    let onRetry: (Int) -> Void

    var body: some View {
        VStack(spacing: 0) {
            ForEach(rows) { row in
                PickyMeetingActionRowView(
                    row: row, style: style, isStacked: isStacked,
                    canOpenPickle: canOpenPickle(row),
                    onSetDone: { onSetDone(row.number, $0) },
                    onRemove: { onRemove(row.number) },
                    onOpenPickle: { onOpenPickle(row.number) },
                    onRetry: { onRetry(row.number) })
                if row.number != rows.last?.number {
                    Rectangle().fill(style.hairline).frame(height: 1)
                }
            }
        }
    }
}
