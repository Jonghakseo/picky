//
//  PickyHUDDockMailViews.swift
//  Picky
//
//  The notice of a reminder that came due, inside the dock. It takes the
//  alarm's place in the fixed chrome, built the same way: a row above the
//  Pickles in a vertical dock, a glyph cell before them in a horizontal one,
//  below the alarm when both show. A collapsed vertical dock shows only the
//  reminder glyph. The notice has no buttons and no context menu: pointing at its row
//  only darkens the tint, a click opens the item, it goes away by itself, and
//  VoiceOver keeps "Dismiss" and "Open" as actions.
//
//  Like the alarm it is chrome, not a list entry: it never scrolls, drags, or
//  groups, and `PickyHUDDockRailLayoutPolicy.fixedChromeLength` reserves its
//  length. `PickyInboxArrivalNoticePresenter` decides what shows and for how
//  long; with every dock hidden or minimized it posts a macOS banner instead.
//

import Combine
import SwiftUI

/// The part of the notice the pointer can be over. The countdown pauses while
/// any part is hovered; the horizontal dock draws the notice in two places.
enum PickyHUDDockMailHoverPart: Hashable {
    case row
    case cell
    case nameRow
}

/// What the dock shows for the newest arrival.
struct PickyHUDDockMailPresentation {
    let itemID: String
    let title: String
    /// "Pickle · Payments refactor": where the item came from.
    let sourceLabel: String
    /// Other items that arrived while this one was showing.
    let othersCount: Int
    let onDismiss: () -> Void
    let onOpen: () -> Void
    let onHoverChanged: (PickyHUDDockMailHoverPart, Bool) -> Void

    init(
        itemID: String,
        title: String,
        sourceLabel: String,
        othersCount: Int,
        onDismiss: @escaping () -> Void = {},
        onOpen: @escaping () -> Void = {},
        onHoverChanged: @escaping (PickyHUDDockMailHoverPart, Bool) -> Void = { _, _ in }
    ) {
        self.itemID = itemID
        self.title = title
        self.sourceLabel = sourceLabel
        self.othersCount = othersCount
        self.onDismiss = onDismiss
        self.onOpen = onOpen
        self.onHoverChanged = onHoverChanged
    }
}

private struct PickyHUDDockMailKey: EnvironmentKey {
    static let defaultValue: PickyHUDDockMailPresentation? = nil
}

private struct PickyHUDDockMailRowRenderHoverKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The arrival notice the dock shows, or nil. Set by `PickyHUDDockMailEnvironment`.
    var pickyDockMail: PickyHUDDockMailPresentation? {
        get { self[PickyHUDDockMailKey.self] }
        set { self[PickyHUDDockMailKey.self] = newValue }
    }

    /// Static renders only: draws the vertical mail row as if the pointer were over it.
    var pickyDockMailRowRenderHover: Bool {
        get { self[PickyHUDDockMailRowRenderHoverKey.self] }
        set { self[PickyHUDDockMailRowRenderHoverKey.self] = newValue }
    }
}

/// The notice every display's dock shows. Written only by the arrival notice
/// presenter, so views that read `pickyDockMail` are the only ones that
/// re-render when it changes or goes away.
@MainActor
final class PickyHUDDockMailState: ObservableObject {
    @Published var presentation: PickyHUDDockMailPresentation?

    var isActive: Bool { presentation != nil }
}

/// Puts the current notice into the HUD's environment.
struct PickyHUDDockMailEnvironment<Content: View>: View {
    @ObservedObject var state: PickyHUDDockMailState
    @ViewBuilder let content: () -> Content

    var body: some View {
        content().environment(\.pickyDockMail, state.presentation)
    }
}

enum PickyHUDDockMailLayout {
    /// Length the notice adds to the rail's primary axis. The same row (or
    /// cell) and separator as the alarm's.
    static func length(dockSide: PickyHUDDockSide, metrics: PickyHUDDockMetrics, fontScale: CGFloat) -> CGFloat {
        PickyHUDDockAlarmLayout.length(dockSide: dockSide, metrics: metrics, fontScale: fontScale)
    }
}

enum PickyHUDDockMailText {
    /// "Inbox · Pickle · Payments refactor".
    static func detail(_ presentation: PickyHUDDockMailPresentation) -> String {
        L10n.t("inbox.dock.detail", presentation.sourceLabel)
    }

    static func accessibilityLabel(_ presentation: PickyHUDDockMailPresentation) -> String {
        L10n.t("inbox.dock.accessibility", presentation.title)
    }
}

// MARK: - Shared pieces

/// The reminders glyph (`note.text`, the Hub page's) in Action Blue, without a backdrop, like the alarm glyph.
struct PickyHUDDockMailGlyph: View {
    let side: CGFloat

    var body: some View {
        Image(systemName: PickyHubPage.inbox.systemImage)
            .font(.system(size: (side * 0.56).rounded(), weight: .semibold)) // design-token-exception: glyph sized to the status-glyph slot, like the alarm glyph, not the app font scale.
            .foregroundStyle(DS.Colors.accent)
            .frame(height: side)
            .accessibilityHidden(true)
    }
}

/// "+2" for items that arrived behind the shown one. Neutral, because the
/// glyph is already blue.
struct PickyHUDDockMailOthersBadge: View {
    let count: Int

    var body: some View {
        if count > 0 {
            Text(verbatim: "+\(count)")
                .pickyFont(size: 7.5, weight: .heavy, design: .rounded)
                .foregroundStyle(DS.Colors.surface1)
                .padding(.horizontal, PickyHUDDockAlarmOthersBadge.Metrics.horizontalPadding)
                .frame(minWidth: PickyHUDDockAlarmOthersBadge.Metrics.minimumSide,
                       minHeight: PickyHUDDockAlarmOthersBadge.Metrics.minimumSide)
                .background(Capsule().fill(DS.Colors.textPrimary))
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Vertical dock

/// One dock row. The label lane shows the title (and on L the source line).
/// Pointing at the row darkens its tint; a click anywhere on it opens the item.
struct PickyHUDDockMailRow: View {
    let presentation: PickyHUDDockMailPresentation
    let metrics: PickyHUDDockMetrics
    @Environment(\.pickyDockCompactLayout) private var compactLayout
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockMailRowRenderHover) private var renderHover
    @State private var isHovered = false

    private var layout: PickyHUDDockCompactLayout {
        compactLayout ?? PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
    }

    var body: some View {
        PickyHUDDockCompactLanes(layout: layout) {
            PickyHUDDockMailGlyph(side: metrics.rowGlyphSide + 7)
                .overlay(alignment: layout.badgeAlignment) {
                    PickyHUDDockMailOthersBadge(count: presentation.othersCount).offset(layout.badgeOffset(1))
                }
        } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: presentation.title)
                    .pickyFont(size: metrics.pickleTitleFontSize, weight: .medium)
                    .foregroundStyle(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if metrics.showsRowDetailLine {
                    Text(verbatim: PickyHUDDockMailText.detail(presentation))
                        .font(PickyHUDTypography.meta)
                        .foregroundStyle(DS.Colors.textSecondary)
                        .lineLimit(1)
                }
            }
            // The words never take the click: it goes to the row, which opens the item.
            .frame(maxWidth: .infinity, alignment: .leading)
            .allowsHitTesting(false)
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
            .opacity(layout.showsLabels ? 1 : 0)
        }
        .frame(height: metrics.rowHeight(fontScale: fontScale))
        // The tint is drawn above `openBody`; a filled shape takes clicks, so it must let them through to the row's button.
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(DS.Colors.accent.opacity(layout.showsLabels ? (isHovered || renderHover ? 0.20 : 0.10) : 0))
                .allowsHitTesting(false)
        )
        .background(openBody)
        .contentShape(Rectangle())
        .onHover {
            isHovered = $0
            presentation.onHoverChanged(.row, $0)
        }
        .help(presentation.title)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(PickyHUDDockMailText.accessibilityLabel(presentation))
        .accessibilityAction(named: Text(verbatim: L10n.t("common.dismiss")), presentation.onDismiss)
        .accessibilityAction(named: Text(verbatim: L10n.t("inbox.dock.open")), presentation.onOpen)
    }

    /// The row body: a click anywhere on the row opens the item.
    private var openBody: some View {
        Button(action: presentation.onOpen) { Rectangle().fill(Color.clear).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityHidden(true)
    }
}

// MARK: - Horizontal dock

/// The glyph cell at the start of the horizontal rail. A click opens the item.
struct PickyHUDDockMailCell: View {
    let presentation: PickyHUDDockMailPresentation
    let side: CGFloat

    var body: some View {
        Button(action: presentation.onOpen) {
            PickyHUDDockMailGlyph(side: (side * 0.6).rounded())
                .overlay(alignment: PickyHUDDockHorizontalCompactLayout.badgeAlignment) {
                    PickyHUDDockMailOthersBadge(count: presentation.othersCount)
                        .offset(PickyHUDDockHorizontalCompactLayout.badgeOffset(6))
                }
                .frame(width: side, height: side)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { presentation.onHoverChanged(.cell, $0) }
        .help(presentation.title)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(PickyHUDDockMailText.accessibilityLabel(presentation))
        .accessibilityAction(named: Text(verbatim: L10n.t("common.dismiss")), presentation.onDismiss)
        .accessibilityAction(named: Text(verbatim: L10n.t("inbox.dock.open")), presentation.onOpen)
    }
}

/// Name row content while the notice is the preview target: the title, which a click opens
/// the item with. Empty once it is gone.
struct PickyHUDDockMailNameRow: View {
    let presentation: PickyHUDDockMailPresentation?
    let metrics: PickyHUDDockMetrics

    var body: some View {
        if let presentation { content(presentation) } else { Spacer(minLength: 0) }
    }

    private func content(_ presentation: PickyHUDDockMailPresentation) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            // The title opens the item, like the cell and the vertical row.
            Button(action: presentation.onOpen) {
                HStack(spacing: 0) {
                    Text(verbatim: presentation.title)
                        .pickyFont(size: metrics.pickleTitleFontSize, weight: .semibold)
                        .foregroundStyle(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: DS.Spacing.space1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(presentation.title)
        }
        .onHover { presentation.onHoverChanged(.nameRow, $0) }
    }
}
