//
//  PickyHUDDockShortcutPauseViews.swift
//  Picky
//
//  The dock's reminder that the user paused Picky's shortcuts (PickyShortcutPause.swift). It is fixed chrome like the
//  alarm and the mailbox notice, placed before them: a row on top of a vertical dock, a glyph cell at the start of a
//  horizontal one. A click anywhere on it resumes the shortcuts. It shows only for a pause the user made; a pause
//  caused by the app in front ends by itself.
//

import Combine
import SwiftUI

struct PickyHUDDockShortcutPausePresentation {
    let onResume: () -> Void
}

private struct PickyHUDDockShortcutPauseKey: EnvironmentKey {
    static let defaultValue: PickyHUDDockShortcutPausePresentation? = nil
}

extension EnvironmentValues {
    /// The pause reminder the dock shows, or nil. Set by `PickyHUDDockShortcutPauseEnvironment`.
    var pickyDockShortcutPause: PickyHUDDockShortcutPausePresentation? {
        get { self[PickyHUDDockShortcutPauseKey.self] }
        set { self[PickyHUDDockShortcutPauseKey.self] = newValue }
    }
}

/// The reminder every display's dock shows. Written by `PickyShortcutPauseHUDPresenter`.
@MainActor
final class PickyHUDDockShortcutPauseState: ObservableObject {
    @Published var presentation: PickyHUDDockShortcutPausePresentation?

    var isActive: Bool { presentation != nil }
}

struct PickyHUDDockShortcutPauseEnvironment<Content: View>: View {
    @ObservedObject var state: PickyHUDDockShortcutPauseState
    @ViewBuilder let content: () -> Content

    var body: some View {
        content().environment(\.pickyDockShortcutPause, state.presentation)
    }
}

enum PickyHUDDockShortcutPauseLayout {
    /// Length the reminder adds to the rail's primary axis: the same row (or cell) and separator as the alarm's.
    static func length(dockSide: PickyHUDDockSide, metrics: PickyHUDDockMetrics, fontScale: CGFloat) -> CGFloat {
        PickyHUDDockAlarmLayout.length(dockSide: dockSide, metrics: metrics, fontScale: fontScale)
    }
}

/// Neutral pause glyph: the state is not an error and asks for nothing.
struct PickyHUDDockShortcutPauseGlyph: View {
    let side: CGFloat

    var body: some View {
        Image(systemName: "pause.circle.fill")
            .font(.system(size: (side * 0.64).rounded(), weight: .semibold)) // design-token-exception: glyph sized to the status-glyph slot, like the alarm glyph, not the app font scale.
            .foregroundStyle(DS.Colors.textSecondary)
            .frame(height: side)
            .accessibilityHidden(true)
    }
}

/// "Resume" as words, or as a play mark where the words do not fit. It only shows what a click on the row does; the
/// row is the button.
private struct PickyHUDDockShortcutPauseResumeMark: View {
    let height: CGFloat
    let showsTitle: Bool

    var body: some View {
        Group {
            if showsTitle {
                Text(verbatim: L10n.t("shortcutPause.dock.resume")).lineLimit(1).fixedSize()
            } else {
                Image(systemName: "play.fill")
            }
        }
        .pickyFont(size: 11, weight: .semibold, design: .rounded)
        .foregroundStyle(DS.Colors.textOnAccent)
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: height)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.accent))
    }
}

private struct PickyHUDDockShortcutPauseLabel: View {
    let metrics: PickyHUDDockMetrics
    var weight: Font.Weight = .medium

    var body: some View {
        // The title is cut with an ellipsis and the button becomes a mark before either gets smaller letters.
        ViewThatFits(in: .horizontal) {
            line(titleIsFixed: true, showsResumeTitle: true)
            line(titleIsFixed: false, showsResumeTitle: false)
        }
    }

    private func line(titleIsFixed: Bool, showsResumeTitle: Bool) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            Text(verbatim: L10n.t("shortcutPause.dock.title"))
                .pickyFont(size: metrics.pickleTitleFontSize, weight: weight)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .fixedSize(horizontal: titleIsFixed, vertical: false)
            Spacer(minLength: 0)
            PickyHUDDockShortcutPauseResumeMark(height: metrics.rowActionSide + 4, showsTitle: showsResumeTitle)
        }
    }
}

// MARK: - Vertical dock

struct PickyHUDDockShortcutPauseRow: View {
    let presentation: PickyHUDDockShortcutPausePresentation
    let metrics: PickyHUDDockMetrics
    @Environment(\.pickyDockCompactLayout) private var compactLayout
    @Environment(\.pickyAppFontScale) private var fontScale
    @State private var isHovered = false

    private var layout: PickyHUDDockCompactLayout {
        compactLayout ?? PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
    }

    var body: some View {
        Button(action: presentation.onResume) {
            PickyHUDDockCompactLanes(layout: layout) {
                PickyHUDDockShortcutPauseGlyph(side: metrics.rowGlyphSide + 7)
            } label: {
                PickyHUDDockShortcutPauseLabel(metrics: metrics)
                    .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
                    .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
                    .opacity(layout.showsLabels ? 1 : 0)
            }
            .frame(height: metrics.rowHeight(fontScale: fontScale))
            .background(
                RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                    .fill(layout.showsLabels ? (isHovered ? DS.Colors.surface4 : DS.Colors.surface3) : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .help(L10n.t("shortcutPause.dock.help"))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.t("shortcutPause.status.manual"))
        .accessibilityHint(L10n.t("shortcutPause.menu.resume"))
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: - Horizontal dock

/// The glyph cell at the start of the horizontal rail. A click resumes.
struct PickyHUDDockShortcutPauseCell: View {
    let presentation: PickyHUDDockShortcutPausePresentation
    let side: CGFloat

    var body: some View {
        Button(action: presentation.onResume) {
            PickyHUDDockShortcutPauseGlyph(side: (side * 0.6).rounded())
                .frame(width: side, height: side)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(L10n.t("shortcutPause.dock.help"))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.t("shortcutPause.status.manual"))
        .accessibilityHint(L10n.t("shortcutPause.menu.resume"))
    }
}

/// Name row content while the pointer is over the cell; empty once the reminder is gone.
struct PickyHUDDockShortcutPauseNameRow: View {
    let presentation: PickyHUDDockShortcutPausePresentation?
    let metrics: PickyHUDDockMetrics

    var body: some View {
        if let presentation {
            Button(action: presentation.onResume) {
                PickyHUDDockShortcutPauseLabel(metrics: metrics, weight: .semibold).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("shortcutPause.menu.resume"))
        } else {
            Spacer(minLength: 0)
        }
    }
}
