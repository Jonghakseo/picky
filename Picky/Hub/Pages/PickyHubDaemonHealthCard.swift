//
//  PickyHubDaemonHealthCard.swift
//  Picky
//
//  Dashboard card for the local picky-agentd service. Stays while the problem
//  lasts, even after the HUD panel is closed, and carries every recovery action.
//

import SwiftUI

/// Narrow owner: observes only the daemon health store, so the rest of the
/// dashboard never re-renders on daemon state changes.
struct PickyHubDaemonHealthSection: View {
    @ObservedObject var store: PickyDaemonHealthStore

    var body: some View {
        if let presentation = store.presentation {
            PickyHubDaemonHealthCard(presentation: presentation, onAction: store.perform)
                .padding(.top, PickyHubTheme.Spacing.field)
        }
    }
}

struct PickyHubDaemonHealthCard: View {
    let presentation: PickyDaemonHealthPresentation
    let onAction: (PickyDaemonHealthAction) -> Void

    private var isFailure: Bool { presentation.kind == .failed }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
                icon
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text(presentation.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    Text(presentation.detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    if let technicalDetail = presentation.technicalDetail {
                        Text(technicalDetail)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .lineLimit(2)
                            .truncationMode(.middle)
                            .pickyHubSelectableText()
                    }
                }
            }
            if !presentation.allActions.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: PickyHubTheme.Spacing.related) { buttons }
                    VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) { buttons }
                }
                .padding(.leading, 21) // design-token-exception: aligns buttons with the text column (13pt icon + 8pt gap)
            }
        }
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(
            fill: PickyHubTheme.Colors.surface,
            border: isFailure ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.border
        )
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var icon: some View {
        if isFailure {
            Image(systemName: "exclamationmark.triangle.fill")
                .pickyFont(size: 13, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.warning)
                .accessibilityHidden(true)
        } else {
            ProgressView()
                .controlSize(.small)
                .frame(width: 13, height: 13)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder private var buttons: some View {
        if let primary = presentation.primaryAction {
            PickyHubButton(title: primary.titleKey, role: .primary) { onAction(primary) }
        }
        ForEach(presentation.secondaryActions, id: \.self) { action in
            PickyHubButton(title: action.titleKey, role: .secondary) { onAction(action) }
        }
    }
}
