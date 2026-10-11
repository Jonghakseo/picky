//
//  PickyHUDDaemonHealthPanel.swift
//  Picky
//
//  Persistent HUD notice for the local picky-agentd service. Unlike a toast it
//  stays until the cause clears or the user closes it; the Hub dashboard card
//  keeps the full recovery actions after it is closed.
//

import AppKit
import SwiftUI

enum PickyHUDDaemonHealthPanelPolicy {
    static let contentWidth: CGFloat = 272
    static let inset: CGFloat = 16
    static let screenMargin: CGFloat = 18
    static var panelWidth: CGFloat { contentWidth + inset * 2 }
}

enum PickyHUDDaemonHealthPanelLayout {
    /// Top-right of the visible frame (AppKit `maxY` is the top edge), clear of
    /// the bottom-right toast slot so a session error toast never covers it.
    static func panelFrame(visibleFrame: CGRect, panelSize: CGSize) -> CGRect {
        let margin = PickyHUDDaemonHealthPanelPolicy.screenMargin
        let width = min(panelSize.width, max(0, visibleFrame.width - margin * 2))
        let height = min(panelSize.height, max(0, visibleFrame.height - margin * 2))
        return CGRect(
            x: visibleFrame.maxX - width - margin,
            y: visibleFrame.maxY - height - margin,
            width: width,
            height: height
        )
    }
}

struct PickyHUDDaemonHealthPanelView: View {
    let presentation: PickyDaemonHealthPresentation
    let onAction: (PickyDaemonHealthAction) -> Void
    let onShowDetails: () -> Void
    let onDismiss: () -> Void

    private var isRestarting: Bool { presentation.kind == .restarting }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 9) {
                icon
                VStack(alignment: .leading, spacing: 2) {
                    Text(presentation.title)
                        .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
                        .foregroundColor(DS.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(presentation.detail)
                        .pickyFont(size: 10.5, weight: .medium, design: .rounded)
                        .foregroundColor(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !isRestarting {
                    Button(action: onDismiss) {
                        Image(systemName: "xmark")
                            .pickyFont(size: 9, weight: .semibold)
                            .foregroundColor(DS.Colors.textTertiary)
                            .padding(DS.Spacing.space1)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(L10n.t("common.dismiss"))
                    .accessibilityLabel(L10n.t("common.dismiss"))
                }
            }
            if !isRestarting {
                HStack(spacing: 6) {
                    if let primary = presentation.primaryAction {
                        pill(L10n.t(primary.titleKey), prominent: true) { onAction(primary) }
                    }
                    pill(L10n.t("daemonHealth.action.details"), prominent: false, action: onShowDetails)
                }
                .padding(.leading, 31) // design-token-exception: aligns pills with the text column (22pt icon + 9pt gap)
            }
        }
        .padding(.horizontal, PickyHUDNoticeMetrics.horizontalInset)
        .padding(.vertical, PickyHUDNoticeMetrics.statusVerticalInset)
        .frame(width: PickyHUDDaemonHealthPanelPolicy.contentWidth, alignment: .leading)
        .background(
            PickyHUDMaterialFill(shape: RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous), fallback: DS.Colors.surface1)
                .overlay(RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous).fill(DS.Colors.surface1.opacity(0.28)))
                .overlay(RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous)
                    .strokeBorder((isRestarting ? DS.Colors.borderSubtle : DS.Colors.warningText).opacity(0.55), lineWidth: 0.8))
        )
        .shadow(color: Color.black.opacity(PickyHUDNoticeMetrics.shadowOpacity), radius: PickyHUDNoticeMetrics.shadowRadius, y: PickyHUDNoticeMetrics.shadowYOffset)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var icon: some View {
        if isRestarting {
            ProgressView()
                .controlSize(.small)
                .frame(width: 22, height: 22)
                .accessibilityHidden(true)
        } else {
            Image(systemName: "exclamationmark.triangle.fill")
                .pickyFont(size: 11, weight: .semibold)
                .foregroundColor(DS.Colors.warningText)
                .frame(width: 22, height: 22)
                .background(Circle().fill(DS.Colors.warning.opacity(0.15)))
                .accessibilityHidden(true)
        }
    }

    private func pill(_ title: String, prominent: Bool, action: @escaping () -> Void) -> some View {
        // Padding and capsule live inside the label so the whole pill is the hit target.
        Button(action: action) {
            Text(title)
                .pickyFont(size: 10.5, weight: .semibold, design: .rounded)
                .foregroundColor(prominent ? DS.Colors.accentText : DS.Colors.textSecondary)
                .padding(.horizontal, DS.Spacing.space2)
                .padding(.vertical, DS.Spacing.space1)
                .background(
                    Capsule(style: .continuous)
                        .fill(prominent ? DS.Colors.accentText.opacity(0.12) : DS.Colors.surface2.opacity(0.6))
                        .overlay(Capsule(style: .continuous)
                            .strokeBorder((prominent ? DS.Colors.accentText : DS.Colors.borderSubtle).opacity(0.3), lineWidth: 0.7))
                )
                .fixedSize()
                .contentShape(Capsule(style: .continuous))
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }
}

struct PickyHUDDaemonHealthPanelRoot: View {
    let presentation: PickyDaemonHealthPresentation
    let onAction: (PickyDaemonHealthAction) -> Void
    let onShowDetails: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        PickyHUDDaemonHealthPanelView(
            presentation: presentation,
            onAction: onAction,
            onShowDetails: onShowDetails,
            onDismiss: onDismiss
        )
        .padding(PickyHUDDaemonHealthPanelPolicy.inset)
        .fixedSize(horizontal: false, vertical: true)
    }
}
