//
//  PickyHubInboxComponents.swift
//  Picky
//
//  Small pieces of the inbox page: a list row, an attachment chip, the quiet icon button, the reminder picker, and
//  the tabs. Layout and tokens follow the approved mockup (build/render-gallery/inbox-proposal-src/InboxMockup.swift).
//

import AppKit
import SwiftUI

/// One item in the list: a dot while it is new, the title, then where it came from and when.
struct PickyHubInboxRow: View {
    let item: PickyInboxItemSummary
    let sourceLabel: String
    let isSelected: Bool
    let onSelect: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    private var isNew: Bool { item.state == .new }

    var body: some View {
        Button(action: onSelect) {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                Circle()
                    .fill(isNew ? PickyHubTheme.Colors.action : Color.clear)
                    .frame(width: 8, height: 8)
                    .padding(.top, 6)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: item.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isNew ? .semibold : .regular)
                        .foregroundColor(item.state == .done ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
                    metadata
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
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
        .accessibilityValue(Text(verbatim: isNew ? L10n.t("hub.inbox.row.new") : ""))
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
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
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
    }
}

/// An attachment under the body. Opens in the default app; the context menu shows it in Finder.
struct PickyHubInboxAttachmentChip: View {
    let attachment: PickyInboxAttachment
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button {
            NSWorkspace.shared.open(URL(fileURLWithPath: attachment.path))
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "doc")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: attachment.name)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(verbatim: PickyHubInboxPresentation.sizeText(attachment.size))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .pickyHubCard(
                radius: PickyHubTheme.Radius.control,
                fill: isHovering ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.surface
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .contextMenu {
            Button(L10n.t("hub.inbox.attachment.reveal")) {
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: attachment.path)])
            }
        }
        .fixedSize()
    }
}

/// An icon-only button without a border. The name stays in the tooltip and the VoiceOver label, so the action row
/// fits the 1020pt window beside the text buttons.
struct PickyHubInboxQuietIconButton: View {
    let title: String
    let systemImage: String
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(isHovering ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textTertiary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .help(title)
        .accessibilityLabel(Text(verbatim: title))
    }
}

/// The date and time an item should arrive, for "remind me again" and "change time".
struct PickyHubInboxReminderPicker: View {
    let confirmTitle: PickyL10nKey
    let onConfirm: (Date) -> Void
    let onCancel: () -> Void
    @State private var date: Date

    init(initial: Date, confirmTitle: PickyL10nKey, onConfirm: @escaping (Date) -> Void, onCancel: @escaping () -> Void) {
        _date = State(initialValue: initial)
        self.confirmTitle = confirmTitle
        self.onConfirm = onConfirm
        self.onCancel = onCancel
    }

    var body: some View {
        let now = Date()
        let latest = Calendar.current.date(byAdding: .day, value: PickyHubInboxPresentation.maxReminderDays, to: now) ?? now
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            DatePicker(
                selection: $date,
                in: now...latest,
                displayedComponents: [.date, .hourAndMinute]
            ) {
                Text(l10n: confirmTitle)
            }
            .datePickerStyle(.graphical)
            .labelsHidden()
            .environment(\.locale, LocaleManager.nonisolatedEffectiveLocale)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel).fixedSize()
                PickyHubButton(title: confirmTitle.key, role: .primary) { onConfirm(date) }.fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.field)
        .frame(width: 280)
    }
}

/// The three tabs above the list. Each shows how many items it holds.
struct PickyHubInboxTabs: View {
    let counts: [PickyInboxStore.Tab: Int]
    @Binding var selection: PickyInboxStore.Tab

    var body: some View {
        HStack(spacing: 4) {
            tab(.scheduled, titleKey: "hub.inbox.tab.scheduled")
            tab(.remaining, titleKey: "hub.inbox.tab.remaining")
            tab(.done, titleKey: "hub.inbox.tab.done")
        }
        .accessibilityElement(children: .contain)
    }

    private func tab(_ tab: PickyInboxStore.Tab, titleKey: String) -> some View {
        PickyHubInboxTabButton(
            title: L10n.t(titleKey, counts[tab] ?? 0),
            isSelected: selection == tab
        ) { selection = tab }
    }
}

private struct PickyHubInboxTabButton: View {
    let title: String
    let isSelected: Bool
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .monospacedDigit()
                .foregroundColor(isSelected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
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
