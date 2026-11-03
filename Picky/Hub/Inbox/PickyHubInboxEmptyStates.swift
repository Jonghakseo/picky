//
//  PickyHubInboxEmptyStates.swift
//  Picky
//
//  What the inbox page shows when there is nothing to list: the whole inbox empty, or only the selected tab.
//  Layout follows the approved mockup (build/render-gallery/inbox-empty-proposal-src/InboxEmptyMockup.swift).
//

import SwiftUI

/// Why the selected tab has nothing to list. The page picks one; the view only draws it.
enum PickyHubInboxEmptyKind: Equatable {
    /// The whole inbox is empty.
    case inbox
    /// 남은 것 is empty and an item is scheduled to arrive later.
    case remainingWithNext(PickyInboxItemSummary)
    /// 남은 것 is empty and nothing is scheduled.
    case remaining
    case scheduled
    case done

    static func forTab(_ tab: PickyInboxStore.Tab, nextArrival: PickyInboxItemSummary?) -> PickyHubInboxEmptyKind {
        switch tab {
        case .remaining: nextArrival.map { .remainingWithNext($0) } ?? .remaining
        case .scheduled: .scheduled
        case .done: .done
        }
    }
}

/// Fills the space the list and detail card would take, so switching to an empty tab does not move the layout.
struct PickyHubInboxEmptyState: View {
    let kind: PickyHubInboxEmptyKind
    /// Puts an example request in the conversation field. Never sends it.
    let onExample: (String) -> Void
    /// Opens the next scheduled item in the 예정 tab.
    let onOpenNext: (PickyInboxItemSummary) -> Void

    var body: some View {
        VStack(spacing: PickyHubTheme.Spacing.field) {
            Image(systemName: symbol)
                .pickyFont(size: 22, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.action)
                .frame(width: 52, height: 52)
                .background(Circle().fill(PickyHubTheme.Colors.actionTint))
                .accessibilityHidden(true)
            Text(titleKey)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .tracking(-0.4)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(messageKey)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 380)
            extra.padding(.top, 8)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
    }

    private var symbol: String {
        switch kind {
        case .inbox: "envelope"
        case .remainingWithNext, .remaining: "checkmark"
        case .scheduled: "clock"
        case .done: "tray"
        }
    }

    private var titleKey: LocalizedStringKey {
        switch kind {
        case .inbox: "hub.inbox.empty.title"
        case .remainingWithNext, .remaining: "hub.inbox.empty.remaining.title"
        case .scheduled: "hub.inbox.empty.scheduled.title"
        case .done: "hub.inbox.empty.done.title"
        }
    }

    private var messageKey: LocalizedStringKey {
        switch kind {
        case .inbox: "hub.inbox.empty.message"
        case .remainingWithNext: "hub.inbox.empty.remaining.next.message"
        case .remaining: "hub.inbox.empty.remaining.message"
        case .scheduled: "hub.inbox.empty.scheduled.message"
        case .done: "hub.inbox.empty.done.message"
        }
    }

    @ViewBuilder private var extra: some View {
        switch kind {
        case .remainingWithNext(let item):
            PickyHubInboxNextArrivalButton(item: item) { onOpenNext(item) }
        case .inbox, .remaining, .scheduled:
            PickyHubInboxExampleRequests(onSelect: onExample)
        case .done:
            EmptyView()
        }
    }
}

/// The next scheduled item: when it arrives and its title. Pressing it opens the item in the 예정 tab.
struct PickyHubInboxNextArrivalButton: View {
    let item: PickyInboxItemSummary
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    private var time: String { PickyHubInboxPresentation.rowTime(item) }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: "clock")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(PickyHubTheme.Colors.actionTint))
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: L10n.t("hub.inbox.empty.next.label", time))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                    Text(verbatim: item.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundColor(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: 380)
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
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: L10n.t("hub.inbox.empty.next.accessibility", item.title, time)))
        .accessibilityAddTraits(.isButton)
    }
}

/// Requests the user can start from. Pressing one fills the conversation field; the user sends it.
struct PickyHubInboxExampleRequests: View {
    let onSelect: (String) -> Void

    private static let exampleKeys = [
        "hub.inbox.empty.example.review",
        "hub.inbox.empty.example.release",
        "hub.inbox.empty.example.weekly",
    ]

    var body: some View {
        VStack(spacing: 8) {
            Text("hub.connectors.examples.title.connected")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityAddTraits(.isHeader)
            ForEach(Self.exampleKeys, id: \.self) { key in
                let text = L10n.t(key)
                PickyHubInboxExampleButton(text: text) { onSelect(text) }
            }
        }
    }
}

private struct PickyHubInboxExampleButton: View {
    let text: String
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "text.bubble")
                    .pickyFont(size: 11, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .accessibilityHidden(true)
                Text(verbatim: text)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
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
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityLabel(Text(L10n.t("hub.connectors.examples.accessibility", text)))
        .accessibilityHint(Text("hub.connectors.examples.hint"))
    }
}
