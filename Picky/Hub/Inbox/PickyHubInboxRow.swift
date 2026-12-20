//
//  PickyHubInboxRow.swift
//  Picky
//
//  One item in the inbox list: a dot while it is new, the title, then where it came from and when. The pointer on a row
//  shows a check (or a way back, in the Handled tab) and a trash button where the time was; the right-click menu holds the
//  same actions and the reminder presets. What each one does is the page's business, the same as the detail's buttons.
//

import SwiftUI

struct PickyHubInboxRow: View {
    struct Actions {
        /// Handles the item, or puts a handled one back (`PickyHubInboxPresentation.rowStateAction`).
        var toggleDone: () -> Void
        var delete: () -> Void
        var copyLink: () -> Void
        /// Brings the item back at a new time. Nil where the detail has no such button (a handled item, a meeting's briefing).
        var remind: ((Date) -> Void)?
    }

    let item: PickyInboxItemSummary
    let sourceLabel: String
    let isSelected: Bool
    let actions: Actions
    let onSelect: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    private var isNew: Bool { item.state == .new }
    private var stateAction: PickyHubInboxPresentation.RowStateAction { PickyHubInboxPresentation.rowStateAction(item.state) }
    /// The two quick buttons side by side; the time's place keeps at least this width while they show.
    private static let quickActionsWidth = DS.Spacing.space6 * 2 + 2

    var body: some View {
        Button(action: onSelect) {
            layout(title: titleText, metadata: metadata)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        // The buttons sit on top of the row's button, so a click on them does not also select the row. The same layout with the
        // title hidden puts them on the metadata line at any text size.
        .overlay {
            if isHovering {
                layout(title: titleText.hidden(), metadata: quickActions)
            }
        }
        .onHover { isHovering = $0 }
        .contextMenu { menu }
        .accessibilityValue(Text(verbatim: isNew ? L10n.t("hub.inbox.row.new") : ""))
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
        .accessibilityAction(named: Text(l10n: stateAction.titleKey), actions.toggleDone)
        .accessibilityAction(named: Text(l10n: "hub.inbox.action.delete"), actions.delete)
    }

    private func layout(title: some View, metadata: some View) -> some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            Circle()
                .fill(isNew ? PickyHubTheme.Colors.action : Color.clear)
                .frame(width: 8, height: 8)
                .padding(.top, 6) // design-token-exception: centres the dot on the title's first line
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                title
                metadata
            }
        }
        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
        .padding(.vertical, 10) // design-token-exception: the approved inbox mockup's row height, unchanged by the quick buttons
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var titleText: some View {
        Text(verbatim: item.title)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isNew ? .semibold : .regular)
            .foregroundColor(item.state == .done ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
            .multilineTextAlignment(.leading)
    }

    private var metadata: some View {
        HStack(spacing: 6) {
            Text(verbatim: sourceLabel)
                .lineLimit(1)
                .truncationMode(.tail)
            if item.attachmentCount > 0 {
                HStack(spacing: 2) {
                    Image(systemName: "paperclip").pickyFont(size: 10, weight: .medium)
                    Text(verbatim: "\(item.attachmentCount)")
                }
                .fixedSize()
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: L10n.t("hub.inbox.attachments.count", item.attachmentCount)))
            }
            Spacer(minLength: 4)
            time
                .opacity(isHovering ? 0 : 1)
                .frame(minWidth: isHovering ? Self.quickActionsWidth : nil, alignment: .trailing)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
    }

    @ViewBuilder private var time: some View {
        if item.state == .scheduled, item.deliverAt != nil {
            HStack(spacing: 3) {
                Image(systemName: "clock").pickyFont(size: 10, weight: .medium).accessibilityHidden(true)
                Text(verbatim: PickyHubInboxPresentation.rowTime(item))
            }
            .fixedSize()
        } else {
            Text(verbatim: PickyHubInboxPresentation.rowTime(item)).fixedSize()
        }
    }

    /// A caption-high line, like the metadata's, with the buttons centred on it: they are taller than the line and reach into
    /// the row's inset instead of making the row grow.
    private var quickActions: some View {
        Text(verbatim: " ")
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .hidden()
            .frame(maxWidth: .infinity)
            .overlay(alignment: .trailing) {
                HStack(spacing: 2) {
                    PickyHubInboxRowIconButton(title: L10n.t(stateAction.titleKey.key), systemImage: stateAction.systemImage, action: actions.toggleDone)
                    PickyHubInboxRowIconButton(title: L10n.t("hub.inbox.action.delete"), systemImage: "trash", action: actions.delete)
                }
            }
    }

    @ViewBuilder private var menu: some View {
        Button(L10n.t(stateAction.titleKey.key), action: actions.toggleDone)
        if let remind = actions.remind {
            Menu(L10n.t(item.state == .scheduled ? "hub.inbox.action.changeTime" : "hub.inbox.action.remind")) {
                ForEach(Array(zip(PickyHubInboxPresentation.reminderPresetDays, PickyHubInboxPresentation.reminderPresetTitles)), id: \.0) { days, title in
                    Button(L10n.t(title)) {
                        if let date = PickyHubInboxPresentation.reminderPresetDate(days: days) { remind(date) }
                    }
                }
            }
        }
        Button(L10n.t("hub.inbox.action.copyLink"), action: actions.copyLink)
        Divider()
        Button(L10n.t("hub.inbox.action.delete"), role: .destructive, action: actions.delete)
    }
}

/// A small icon button on a list row under the pointer. It does not take keyboard focus: the row's menu, its VoiceOver
/// actions, and the list's E and Delete keys reach the same actions.
private struct PickyHubInboxRowIconButton: View {
    let title: String
    let systemImage: String
    let action: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
                .foregroundColor(isHovering ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isHovering ? PickyHubTheme.Colors.canvas : Color.clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .focusable(false)
        .onHover { isHovering = $0 }
        .help(title)
        .accessibilityLabel(Text(verbatim: title))
    }
}
