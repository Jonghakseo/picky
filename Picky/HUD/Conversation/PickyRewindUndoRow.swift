//
//  PickyRewindUndoRow.swift
//  Picky
//
//  "N messages rewound · Undo rewind", shown above the input box right after a rewind.
//

import SwiftUI

/// Reads only the narrow notice publisher, so composer typing never re-renders it.
struct PickyRewindUndoRow: View {
    let sessionID: String
    let commands: any PickySessionCommands
    @State private var notice: PickyRewindUndoNotice?
    @State private var isUndoing = false

    var body: some View {
        Group {
            if let notice {
                PickyRewindUndoRowContent(
                    removedMessageCount: notice.removedMessageCount,
                    isUndoing: isUndoing,
                    onUndo: {
                        guard !isUndoing else { return }
                        isUndoing = true
                        Task {
                            await commands.undoRewind(sessionID: sessionID)
                            isUndoing = false
                        }
                    }
                )
                .padding(.bottom, DS.Spacing.space2)
            }
        }
        .onReceive(commands.rewindUndoNoticePublisher(for: sessionID)) { notice = $0 }
    }
}

struct PickyRewindUndoRowContent: View {
    let removedMessageCount: Int
    var isUndoing = false
    var onUndo: () -> Void = { }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.uturn.backward")
                .pickyFont(size: 11.5, weight: .semibold)
                .foregroundColor(DS.Colors.textSecondary)
                .accessibilityHidden(true)
            Text(L10n.t("hud.rewind.undo.title", removedMessageCount))
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textPrimary)
            Spacer(minLength: 4)
            Button(action: onUndo) {
                Text("hud.rewind.undo.action")
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(isUndoing ? DS.Colors.textTertiary : DS.Colors.accentText)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, DS.Spacing.space1)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isUndoing)
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space1)
        .background(DS.Colors.surface2.opacity(0.75))
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .stroke(DS.Colors.borderSubtle.opacity(0.7), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}
