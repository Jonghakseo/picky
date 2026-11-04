//
//  PickyMeetingActionRowView.swift
//  Picky
//
//  One action of a meeting as the card lists it: a checkbox while it is still open, a
//  progress ring while a Pickle works on it, a check when it is done. The chip on the
//  right says where the action stands and, for a running or finished Pickle and for a
//  retry, is the button that goes there. The states and their copy come from
//  `PickyMeetingActionRowPolicy`.
//

import SwiftUI

struct PickyMeetingActionRowView: View {
    let row: PickyMeetingActionRow
    let isSelected: Bool
    let onToggleSelected: () -> Void
    let onOpenPickle: () -> Void
    let onRetry: () -> Void

    var body: some View {
        let chip = PickyMeetingActionRowPolicy.chip(row, isSelected: isSelected)
        HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
            leading.padding(.top, 1) // design-token-exception: lines the leading glyph up with the title's first line
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: "\(row.number). \(row.title)")
                    .pickyFont(size: 12.5, weight: .medium)
                    .foregroundStyle(PickyMeetingActionRowPolicy.isFinished(row) ? DS.Colors.textSecondary : DS.Colors.textPrimary)
                    .strikethrough(PickyMeetingActionRowPolicy.isFinished(row), color: DS.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                evidenceLine
                if let reason = PickyMeetingActionRowPolicy.reason(row) {
                    Text(verbatim: reason.text)
                        .pickyFont(size: 10.5, weight: .medium)
                        .foregroundStyle(DS.Colors.warningText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 6)
            chipView(chip)
        }
        .padding(.vertical, DS.Spacing.space2 - 1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(accessibilityLabel(chip))
    }

    @ViewBuilder private var evidenceLine: some View {
        let time = PickyMeetingActionRowPolicy.timeLabel(row)
        if time != nil || row.quote != nil {
            HStack(spacing: 4) {
                if let time { Text(verbatim: time).monospacedDigit().lineLimit(1).fixedSize().foregroundStyle(DS.Colors.accentText) }
                if let quote = row.quote, !quote.isEmpty {
                    Text(verbatim: "“\(quote)”").lineLimit(1).truncationMode(.tail)
                }
            }
            .pickyFont(size: 10.5)
            .foregroundStyle(DS.Colors.textTertiary)
        }
    }

    @ViewBuilder private var leading: some View {
        switch PickyMeetingActionRowPolicy.leading(row) {
        case .checkbox:
            Button(action: onToggleSelected) {
                Image(systemName: isSelected ? "checkmark.square.fill" : "square")
                    .font(.system(size: 13, weight: .medium)) // design-token-exception: checkbox glyph sized to the row's first text line.
                    .foregroundStyle(isSelected ? DS.Colors.accent : DS.Colors.textTertiary)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t(isSelected ? "meeting.action.deselect" : "meeting.action.select", row.title as NSString))
        case .progress:
            PickyMeetingProgressRing().opacity(row.state == .handing ? 0.6 : 1)
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 13)) // design-token-exception: status glyph sized to the row's first text line.
                .foregroundStyle(DS.Colors.successText)
        case .attention:
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 13)) // design-token-exception: status glyph sized to the row's first text line.
                .foregroundStyle(DS.Colors.warningText)
        }
    }

    @ViewBuilder private func chipView(_ chip: PickyMeetingActionChip) -> some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        let content = HStack(spacing: 4) {
            if let symbol = chip.symbol {
                Image(systemName: symbol).font(.system(size: 9, weight: .semibold)) // design-token-exception: glyph beside 10.5pt chip text.
            }
            Text(verbatim: chip.title.text).lineLimit(1)
        }
        .pickyFont(size: 10.5, weight: .semibold)
        .foregroundStyle(chipForeground(chip.style))
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 22)
        .background(shape.fill(chipBackground(chip.style)))
        .fixedSize()
        switch chip.command {
        case .openPickle:
            Button(action: onOpenPickle) { content.contentShape(shape) }.buttonStyle(.plain).hoverAffordance()
        case .retry:
            Button(action: onRetry) { content.contentShape(shape) }.buttonStyle(.plain).hoverAffordance()
        case nil:
            content
        }
    }

    private func chipForeground(_ style: PickyMeetingActionChipStyle) -> Color {
        switch style {
        case .neutral: DS.Colors.textSecondary
        case .accent: DS.Colors.accentText
        case .success: DS.Colors.successText
        case .quiet: DS.Colors.textTertiary
        }
    }

    private func chipBackground(_ style: PickyMeetingActionChipStyle) -> Color {
        switch style {
        case .neutral: DS.Colors.surface3
        case .accent: DS.Colors.accent.opacity(0.12)
        case .success: DS.Colors.success.opacity(0.12)
        case .quiet: .clear
        }
    }

    private func accessibilityLabel(_ chip: PickyMeetingActionChip) -> String {
        var parts = ["\(row.number). \(row.title)", chip.title.text]
        if let reason = PickyMeetingActionRowPolicy.reason(row) { parts.append(reason.text) }
        return parts.joined(separator: ", ")
    }
}

/// A 12pt ring with a fixed gap: work is going on, without a spinner that never stops repeating.
struct PickyMeetingProgressRing: View {
    var body: some View {
        ZStack {
            Circle().stroke(DS.Colors.accent.opacity(0.25), lineWidth: 2)
            Circle().trim(from: 0, to: 0.62)
                .stroke(DS.Colors.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 12, height: 12)
        .padding(1) // design-token-exception: keeps the 12pt ring on the 14pt glyph grid of the other leading states
        .accessibilityHidden(true)
    }
}

/// The action list the card shows. A hairline separates rows.
struct PickyMeetingActionListView: View {
    let rows: [PickyMeetingActionRow]
    let overrides: [Int: Bool]
    let onToggleSelected: (Int) -> Void
    let onOpenPickle: (Int) -> Void
    let onRetry: (Int) -> Void

    var body: some View {
        VStack(spacing: 0) {
            ForEach(rows) { row in
                PickyMeetingActionRowView(
                    row: row,
                    isSelected: PickyMeetingActionSelectionPolicy.isSelected(row, overrides: overrides),
                    onToggleSelected: { onToggleSelected(row.number) },
                    onOpenPickle: { onOpenPickle(row.number) },
                    onRetry: { onRetry(row.number) })
                if row.number != rows.last?.number {
                    Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1)
                }
            }
        }
    }
}
