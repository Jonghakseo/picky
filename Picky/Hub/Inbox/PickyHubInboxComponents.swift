//
//  PickyHubInboxComponents.swift
//  Picky
//
//  Small pieces of the inbox page: a list row, an attachment chip, the quiet icon button, the reminder menu, and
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

/// The items on the open one's topic, newest first, whatever tab each is in. A check marks the open one; the right column
/// says where the others are, in the tabs' words. Picking one opens it in its own tab.
struct PickyHubInboxTopicMenu: View {
    let items: [PickyInboxItemSummary]
    let currentID: String
    let onSelect: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(items) { item in
                PickyHubInboxTopicMenuRow(item: item, isCurrent: item.id == currentID) { onSelect(item.id) }
            }
        }
        .padding(6)
        .frame(width: 380)
    }
}

private struct PickyHubInboxTopicMenuRow: View {
    let item: PickyInboxItemSummary
    let isCurrent: Bool
    let action: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: "checkmark")
                    .pickyFont(size: 10, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .opacity(isCurrent ? 1 : 0)
                    .frame(width: 12)
                    .accessibilityHidden(true)
                Text(verbatim: PickyHubInboxPresentation.topicRowTime(item))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: 72, alignment: .leading)
                    .lineLimit(1)
                Text(verbatim: item.title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: item.state == .new ? .semibold : .regular)
                    .foregroundColor(item.state == .done ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                stateLabel
            }
            .padding(.horizontal, 8)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isCurrent || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(isCurrent ? [.isSelected] : [])
    }

    @ViewBuilder private var stateLabel: some View {
        switch item.state {
        case .new:
            Circle()
                .fill(PickyHubTheme.Colors.action)
                .frame(width: 7, height: 7)
                .accessibilityLabel(Text(l10n: "hub.inbox.row.new"))
        case .pending:
            EmptyView()
        case .done:
            Text(l10n: "hub.inbox.topic.state.done")
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize()
        case .scheduled:
            HStack(spacing: 3) {
                Image(systemName: "clock").pickyFont(size: 10, weight: .medium).accessibilityHidden(true)
                Text(l10n: "hub.inbox.topic.state.scheduled")
            }
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize()
        }
    }
}

/// When an item should arrive, for "remind me again" and "change time": the composer's "when to send" menu (presets
/// with their times, then "Custom time"), titled with the inbox action and limited to the Host's 90 days.
struct PickyHubInboxReminderMenu: View {
    let title: PickyL10nKey
    /// Where "Custom time" starts: the item's current arrival when it is still ahead, otherwise the next full hour.
    var initial: Date? = nil
    let onConfirm: (Date) -> Void
    let onCancel: () -> Void
    @State private var customDraft: PickyCustomSendTimeDraft?

    var body: some View {
        PickySendTimingMenuView(
            title: L10n.t(title.key),
            options: PickyHubInboxPresentation.reminderOptions(),
            isPluginInstalled: true,
            isInstallingPlugin: false,
            installError: nil,
            onSelect: select,
            onInstallPlugin: {},
            customTime: customDraftBinding,
            onCustomBack: { customDraft = nil },
            onCustomCancel: onCancel,
            customScheduleTitle: L10n.t(title.key)
        )
    }

    private var customDraftBinding: Binding<PickyCustomSendTimeDraft>? {
        guard let draft = customDraft else { return nil }
        return Binding(get: { customDraft ?? draft }, set: { customDraft = $0 })
    }

    private func select(_ timing: PickySendTiming) {
        if timing == .custom {
            customDraft = PickyHubInboxPresentation.customReminderDraft(initial: initial)
        } else if let date = PickyHubInboxPresentation.reminderDate(for: timing) {
            onConfirm(date)
        }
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
