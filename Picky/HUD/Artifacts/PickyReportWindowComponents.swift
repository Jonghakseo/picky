//
//  PickyReportWindowComponents.swift
//  Picky
//
//  Report window and side panel chrome: tool buttons, tab bar, Pickle identity
//  label, and the NSPanel subclass with its close delegate.
//

import AppKit
import SwiftUI

/// Quiet, borderless tool button for the report header: no fill until hover,
/// an accent tint while its tool is on.
struct PickyReportToolButtonStyle: ButtonStyle {
    var isActive = false

    func makeBody(configuration: Configuration) -> some View {
        PickyReportToolButtonBody(configuration: configuration, isActive: isActive)
    }
}

private struct PickyReportToolButtonBody: View {
    let configuration: ButtonStyleConfiguration
    let isActive: Bool
    @Environment(\.isEnabled) private var isEnabled
    @State private var isHovered = false

    var body: some View {
        configuration.label
            .pickyFont(size: 12.5, weight: .medium)
            .foregroundStyle(isActive ? DS.Colors.accentText : DS.Colors.textSecondary)
            .padding(.horizontal, PickyReportChromeMetrics.compactInset)
            .frame(minWidth: 28, minHeight: 28)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .fill(background)
            )
            .opacity(isEnabled ? 1 : 0.45)
            .contentShape(Rectangle())
            .onHover { isHovered = $0 }
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
    }

    private var background: Color {
        if isActive { return DS.Colors.accentSubtle }
        if configuration.isPressed { return DS.Colors.surface3 }
        return isHovered ? DS.Colors.surface2 : .clear
    }
}

struct PickyReportToolDivider: View {
    var body: some View {
        Rectangle()
            .fill(DS.Colors.borderSubtle)
            .frame(width: 1, height: 16)
            .padding(.horizontal, DS.Spacing.space1)
            .accessibilityHidden(true)
    }
}

struct PickyReportHairline: View {
    var body: some View {
        Rectangle().fill(DS.Colors.borderSubtle).frame(height: 0.5).accessibilityHidden(true)
    }
}

/// Pickle name with its dock group color and name, matching the dock row.
struct PickyReportPickleIdentityLabel: View {
    let identity: PickyReportPickleIdentity

    var body: some View {
        HStack(spacing: 7) {
            Circle()
                .fill(identity.color.accent)
                .frame(width: 8, height: 8)
                .accessibilityHidden(true)
            Text(identity.title)
                .pickyFont(size: 13, weight: .semibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
            if let groupName = identity.groupName {
                Text(groupName)
                    .pickyFont(size: 11)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .padding(.horizontal, PickyReportChromeMetrics.compactInset)
                    .frame(height: 17)
                    .background(Capsule().fill(identity.color.accent.opacity(0.16)))
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// One tab per message opened from this Pickle. The selected tab carries the
/// group color underline; a hovered tab shows its close button.
struct PickyReportTabBar: View {
    let tabs: [PickyReportWindowChrome.Tab]
    let selectedID: String?
    let accent: Color
    let onSelect: (String) -> Void
    let onClose: (String) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(tabs) { tab in
                PickyReportTabItem(
                    title: tab.title,
                    isSelected: tab.id == selectedID,
                    accent: accent,
                    onSelect: { onSelect(tab.id) },
                    onClose: { onClose(tab.id) }
                )
                if tab.id != tabs.last?.id {
                    Rectangle().fill(DS.Colors.borderSubtle).frame(width: 0.5).accessibilityHidden(true)
                }
            }
        }
        .frame(height: PickyReportChromeMetrics.tabHeight)
        .overlay(alignment: .top) { PickyReportHairline() }
        .overlay(alignment: .bottom) { PickyReportHairline() }
    }
}

private struct PickyReportTabItem: View {
    let title: String
    let isSelected: Bool
    let accent: Color
    let onSelect: () -> Void
    let onClose: () -> Void
    @State private var isHovered = false

    var body: some View {
        Button(action: onSelect) {
            Text(title)
                .pickyFont(size: 11.5, weight: isSelected ? .semibold : .regular)
                .foregroundStyle(isSelected ? DS.Colors.textPrimary : DS.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .padding(.horizontal, PickyReportChromeMetrics.tabTitleInset)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // View-form background: the color form ignores safe areas and, since the
        // tab bar starts at the title bar's safe-area edge, would paint the
        // hover fill up through the title bar row and its color stripe.
        .background {
            Rectangle().fill(isHovered && !isSelected ? DS.Colors.surface2.opacity(0.6) : Color.clear)
        }
        .overlay(alignment: .leading) {
            if isHovered {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .pickyFont(size: 9, weight: .bold)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .frame(width: 18, height: 18)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.leading, PickyReportChromeMetrics.compactInset)
                .help(L10n.t("hud.report.tab.close"))
                .accessibilityLabel(L10n.t("hud.report.tab.close"))
            }
        }
        .overlay(alignment: .bottom) {
            if isSelected {
                Rectangle().fill(accent).frame(height: 2).accessibilityHidden(true)
            }
        }
        .onHover { isHovered = $0 }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

final class PickyReportPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if handlePickyCloseWindowShortcut(event) { return true }
        return super.performKeyEquivalent(with: event)
    }

    override func sendEvent(_ event: NSEvent) {
        if handlePickyCloseWindowShortcut(event) { return }
        super.sendEvent(event)
    }
}

final class PickyReportPanelDelegate: NSObject, NSWindowDelegate {
    private let onClose: @MainActor () -> Void
    private var didClose = false

    init(onClose: @escaping @MainActor () -> Void) {
        self.onClose = onClose
    }

    func windowWillClose(_ notification: Notification) {
        guard !didClose else { return }
        didClose = true
        MainActor.assumeIsolated {
            onClose()
        }
    }
}
