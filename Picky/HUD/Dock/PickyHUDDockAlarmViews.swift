//
//  PickyHUDDockAlarmViews.swift
//  Picky
//
//  A ringing or missed alarm inside the dock. The vertical dock shows it as
//  one row above the Pickles, built on the same compact lanes as a Pickle
//  row: a collapsed dock shows only the amber alarm glyph at the screen edge,
//  and expanding reveals the message without moving the rows below. The
//  horizontal dock shows a glyph cell before the Pickles and keeps the name
//  row open with the message and its two buttons until the user acts.
//
//  The alarm is chrome, not a list entry: it never scrolls, drags, or groups,
//  and `PickyHUDDockRailLayoutPolicy.fixedChromeLength` reserves its length.
//  The mailbox's arrival notice (PickyHUDDockMailViews) sits under it.
//  With the dock hidden or minimized the notice panel shows it instead
//  (PickyHUDNoticePanelsController).
//

import Combine
import SwiftUI

/// What the dock shows for the current alarm: the oldest ringing or missed one.
struct PickyHUDDockAlarmPresentation {
    let alarm: PickyAlarm
    /// Other ringing or missed alarms waiting behind this one.
    let othersCount: Int
    let onAction: (PickyHUDAlarmPanelAction) -> Void

    var isRinging: Bool { alarm.state == .ringing }
}

private struct PickyHUDDockAlarmKey: EnvironmentKey {
    static let defaultValue: PickyHUDDockAlarmPresentation? = nil
}

private struct PickyHUDDockAlarmRowRenderHoverKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The alarm the dock shows, or nil. Set by `PickyHUDDockAlarmEnvironment`.
    var pickyDockAlarm: PickyHUDDockAlarmPresentation? {
        get { self[PickyHUDDockAlarmKey.self] }
        set { self[PickyHUDDockAlarmKey.self] = newValue }
    }

    /// Static renders only: draws the vertical alarm row as if the pointer were over it.
    var pickyDockAlarmRowRenderHover: Bool {
        get { self[PickyHUDDockAlarmRowRenderHoverKey.self] }
        set { self[PickyHUDDockAlarmRowRenderHoverKey.self] = newValue }
    }
}

/// The alarm every display's dock shows. Written only by the notice panels
/// controller, which owns the alarm list on the HUD side.
@MainActor
final class PickyHUDDockAlarmState: ObservableObject {
    @Published var presentation: PickyHUDDockAlarmPresentation?

    var isActive: Bool { presentation != nil }
}

/// Puts the current alarm into the HUD's environment. Only the views that read
/// `pickyDockAlarm` re-render when it changes.
struct PickyHUDDockAlarmEnvironment<Content: View>: View {
    @ObservedObject var state: PickyHUDDockAlarmState
    @ViewBuilder let content: () -> Content

    var body: some View {
        content().environment(\.pickyDockAlarm, state.presentation)
    }
}

enum PickyHUDDockAlarmLayout {
    /// Length the alarm adds to the rail's primary axis: the row (or cell) and
    /// the separator that sets it apart from the Pickles.
    static func length(dockSide: PickyHUDDockSide, metrics: PickyHUDDockMetrics, fontScale: CGFloat) -> CGFloat {
        if dockSide.orientation == .horizontal {
            return metrics.horizontalCompactCellSide(fontScale: fontScale) + metrics.horizontalCompactSeparatorWidth
        }
        return metrics.rowHeight(fontScale: fontScale) + metrics.chromeSpacing * 2 + metrics.chromeSeparatorThickness
    }
}

// MARK: - Shared pieces

/// Amber alarm glyph without a backdrop, like the Pickle status glyphs, so its
/// sound waves never meet an edge. It pulses while ringing; a missed alarm
/// rests as an outlined clock.
struct PickyHUDDockAlarmGlyph: View {
    let isRinging: Bool
    let side: CGFloat

    var body: some View {
        Image(systemName: isRinging ? "alarm.waves.left.and.right.fill" : "alarm")
            .font(.system(size: (side * 0.64).rounded(), weight: .semibold)) // design-token-exception: glyph sized to the status-glyph slot, like the Pickle status glyphs, not the app font scale.
            .foregroundStyle(DS.Colors.warningText)
            .pickyRepeatingPulse(isActive: isRinging, dimmedOpacity: 0.45, halfPeriod: 0.7)
            .frame(height: side)
            .accessibilityHidden(true)
    }
}

enum PickyHUDDockAlarmText {
    static func time(_ alarm: PickyAlarm) -> Text {
        let format: Date.FormatStyle = Calendar.current.isDateInToday(alarm.fireAt)
            ? .dateTime.hour().minute()
            : .dateTime.month().day().hour().minute()
        return Text(alarm.fireAt, format: format)
    }

    /// "Alarm · 6:20 PM" or "Missed alarm · 6:20 PM".
    static func status(_ alarm: PickyAlarm) -> Text {
        let title = alarm.state == .ringing ? L10n.t("alarm.dock.ringing") : L10n.t("alarm.card.missed")
        return Text(verbatim: "\(title) · ") + time(alarm)
    }

    static func accessibilityLabel(_ alarm: PickyAlarm) -> String {
        let title = alarm.state == .ringing ? L10n.t("alarm.dock.ringing") : L10n.t("alarm.card.missed")
        return "\(title), \(alarm.message)"
    }
}

/// The two controls, labeled in words so "ring again in 5 minutes" is not left
/// to an icon. Snooze exists only while the alarm rings. In a narrow lane the
/// labels shorten step by step instead of truncating: the clock icon goes
/// first, then OK becomes a check mark, then snooze becomes "5 min".
struct PickyHUDDockAlarmButtons: View {
    let presentation: PickyHUDDockAlarmPresentation
    let height: CGFloat
    /// Fill the available width with two equal buttons instead of sizing to the text.
    var fills = false

    private struct Labels {
        let snooze: String
        let snoozeSymbol: String?
        let dismiss: String?
    }

    var body: some View {
        let full = L10n.t("alarm.card.snooze")
        ViewThatFits(in: .horizontal) {
            buttons(Labels(snooze: full, snoozeSymbol: "clock.arrow.circlepath", dismiss: L10n.t("alarm.card.dismiss")))
            buttons(Labels(snooze: full, snoozeSymbol: nil, dismiss: L10n.t("alarm.card.dismiss")))
            buttons(Labels(snooze: full, snoozeSymbol: nil, dismiss: nil))
            buttons(Labels(snooze: L10n.t("alarm.dock.snooze.short"), snoozeSymbol: nil, dismiss: nil))
        }
    }

    private func buttons(_ labels: Labels) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            if presentation.isRinging {
                button(labels.snooze, symbol: labels.snoozeSymbol, prominent: false, action: .snooze)
                    .help(L10n.t("alarm.card.snooze.help"))
            }
            button(labels.dismiss, symbol: labels.dismiss == nil ? "checkmark" : nil, prominent: true, action: .dismiss)
                .help(L10n.t("alarm.card.dismiss"))
        }
    }

    private func button(_ title: String?, symbol: String?, prominent: Bool, action: PickyHUDAlarmPanelAction) -> some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        return Button { presentation.onAction(action) } label: {
            HStack(spacing: 3) {
                if let symbol { Image(systemName: symbol).pickyFont(size: 10, weight: .bold) }
                if let title { Text(verbatim: title).lineLimit(1).fixedSize() }
            }
            .pickyFont(size: 11, weight: .semibold, design: .rounded)
            .foregroundStyle(prominent ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, title == nil ? DS.Spacing.space1 + 2 : DS.Spacing.space2)
            .frame(minHeight: height, maxHeight: height)
            .frame(maxWidth: fills ? .infinity : nil)
            .background(shape.fill(prominent ? DS.Colors.accent : DS.Colors.surface3))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .accessibilityLabel(title ?? L10n.t("alarm.card.dismiss"))
    }
}

/// "+2" for alarms waiting behind the shown one. Small enough to sit on the
/// glyph's corner without hiding the clock.
struct PickyHUDDockAlarmOthersBadge: View {
    /// Component metrics for the corner badge. It must stay an 11pt circle for
    /// a one-digit count so it sits on the glyph's corner without hiding the
    /// clock; `DS.Spacing.space1` (4pt) would widen it to 16pt.
    enum Metrics {
        static let horizontalPadding: CGFloat = 2.5
        static let minimumSide: CGFloat = 11
    }

    let count: Int

    var body: some View {
        if count > 0 {
            Text(verbatim: "+\(count)")
                .pickyFont(size: 7.5, weight: .heavy, design: .rounded)
                .foregroundStyle(DS.Colors.textOnAccent)
                .padding(.horizontal, Metrics.horizontalPadding)
                .frame(minWidth: Metrics.minimumSide, minHeight: Metrics.minimumSide)
                .background(Capsule().fill(DS.Colors.warningText))
                .overlay(Capsule().stroke(DS.Colors.surface1, lineWidth: 1))
                .accessibilityHidden(true)
        }
    }
}

/// Puts the notices before the rail's list as fixed chrome, each set apart by
/// a separator: a row on top of a vertical rail, a cell at the start of a
/// horizontal one. The reminder of paused shortcuts comes first, then the alarm,
/// the mailbox's arrival notice, and the meeting row, all read from the environment. Without a
/// notice the list is unchanged. The notices share one flat stack.
struct PickyHUDDockNoticeLead<List: View>: View {
    @Environment(\.pickyDockAlarm) private var alarm
    @Environment(\.pickyDockMail) private var mail
    @Environment(\.pickyDockMeeting) private var meeting
    @Environment(\.pickyDockShortcutPause) private var shortcutPause
    let orientation: PickyHUDDockOrientation
    let metrics: PickyHUDDockMetrics
    let cellSide: CGFloat
    let crossSize: CGFloat
    /// The horizontal rail's own hover bookkeeping: which notice previews in the name row.
    let onCellHover: (PickyHUDDockPreviewTarget, Bool) -> Void
    @ViewBuilder let list: () -> List

    var body: some View {
        if alarm == nil && mail == nil && meeting == nil && shortcutPause == nil {
            list()
        } else if orientation == .horizontal {
            HStack(spacing: 0) {
                if let shortcutPause {
                    PickyHUDDockShortcutPauseCell(presentation: shortcutPause, side: cellSide)
                        .onHover { onCellHover(.shortcutPause, $0) }
                    horizontalSeparator
                }
                if let alarm {
                    PickyHUDDockAlarmCell(presentation: alarm, side: cellSide)
                        .onHover { onCellHover(.alarm, $0) }
                    horizontalSeparator
                }
                if let mail {
                    PickyHUDDockMailCell(presentation: mail, side: cellSide)
                        .onHover { onCellHover(.mail, $0) }
                    horizontalSeparator
                }
                if let meeting {
                    PickyHUDDockMeetingCell(presentation: meeting, side: cellSide)
                        .onHover { onCellHover(.meeting, $0) }
                    horizontalSeparator
                }
                list()
            }
        } else {
            VStack(spacing: metrics.chromeSpacing) {
                if let shortcutPause {
                    PickyHUDDockShortcutPauseRow(presentation: shortcutPause, metrics: metrics)
                        .frame(width: crossSize)
                    PickyHUDDockAlarmSeparator(thickness: metrics.chromeSeparatorThickness)
                        .frame(width: crossSize)
                }
                if let alarm {
                    PickyHUDDockAlarmRow(presentation: alarm, metrics: metrics)
                        .frame(width: crossSize)
                    PickyHUDDockAlarmSeparator(thickness: metrics.chromeSeparatorThickness)
                        .frame(width: crossSize)
                }
                if let mail {
                    PickyHUDDockMailRow(presentation: mail, metrics: metrics)
                        .frame(width: crossSize)
                    PickyHUDDockAlarmSeparator(thickness: metrics.chromeSeparatorThickness)
                        .frame(width: crossSize)
                }
                if let meeting {
                    PickyHUDDockMeetingRow(presentation: meeting, metrics: metrics)
                        .frame(width: crossSize)
                    PickyHUDDockAlarmSeparator(thickness: metrics.chromeSeparatorThickness)
                        .frame(width: crossSize)
                }
                list()
            }
        }
    }

    private var horizontalSeparator: some View {
        Rectangle().fill(DS.Colors.borderSubtle)
            .frame(width: metrics.chromeSeparatorThickness, height: metrics.utilityButtonSide - 6)
            .frame(width: metrics.horizontalCompactSeparatorWidth, height: cellSide)
    }
}

/// The horizontal name row's content while a notice is the preview target: the alarm's, the mailbox's, or the meeting's.
struct PickyHUDDockNoticeNameRow: View {
    @Environment(\.pickyDockAlarm) private var alarm
    @Environment(\.pickyDockMail) private var mail
    @Environment(\.pickyDockMeeting) private var meeting
    @Environment(\.pickyDockShortcutPause) private var shortcutPause
    let target: PickyHUDDockPreviewTarget
    let metrics: PickyHUDDockMetrics

    @ViewBuilder var body: some View {
        switch target {
        case .alarm: PickyHUDDockAlarmNameRow(presentation: alarm, metrics: metrics)
        case .mail: PickyHUDDockMailNameRow(presentation: mail, metrics: metrics)
        case .meeting: PickyHUDDockMeetingNameRow(presentation: meeting, metrics: metrics)
        case .shortcutPause: PickyHUDDockShortcutPauseNameRow(presentation: shortcutPause, metrics: metrics)
        default: EmptyView()
        }
    }
}

/// The rule under the vertical alarm row, inset the same on both sides of
/// whatever is visible: the icon lane while the dock rests, the full width once
/// it expands. A single full-width rule would be clipped to the resting lane
/// and look cut off on one side.
struct PickyHUDDockAlarmSeparator: View {
    let thickness: CGFloat
    @Environment(\.pickyDockCompactLayout) private var compactLayout

    var body: some View {
        let rule = Rectangle().fill(DS.Colors.borderSubtle).frame(height: thickness)
        if let layout = compactLayout, !layout.showsLabels {
            HStack(spacing: 0) {
                if !layout.iconOnLeadingEdge { Spacer(minLength: 0) }
                rule.padding(.horizontal, DS.Spacing.space2)
                    .frame(width: layout.iconColumnWidth)
                if layout.iconOnLeadingEdge { Spacer(minLength: 0) }
            }
        } else {
            rule.padding(.horizontal, DS.Spacing.space2)
        }
    }
}

// MARK: - Vertical dock

/// One dock row. At rest the label lane shows the message (and on L the
/// status line); while the pointer is over the row the two buttons take the
/// label lane, the way a Pickle row reveals its archive button.
struct PickyHUDDockAlarmRow: View {
    let presentation: PickyHUDDockAlarmPresentation
    let metrics: PickyHUDDockMetrics
    @Environment(\.pickyDockCompactLayout) private var compactLayout
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyDockAlarmRowRenderHover) private var renderHover
    @State private var isHovered = false

    private var layout: PickyHUDDockCompactLayout {
        compactLayout ?? PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
    }

    var body: some View {
        let alarm = presentation.alarm
        PickyHUDDockCompactLanes(layout: layout) {
            PickyHUDDockAlarmGlyph(isRinging: presentation.isRinging, side: metrics.rowGlyphSide + 7)
                .overlay(alignment: layout.badgeAlignment) {
                    PickyHUDDockAlarmOthersBadge(count: presentation.othersCount).offset(layout.badgeOffset(1))
                }
        } label: {
            ZStack(alignment: .leading) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: alarm.message)
                        .pickyFont(size: metrics.pickleTitleFontSize, weight: .medium)
                        .foregroundStyle(DS.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if metrics.showsRowDetailLine {
                        PickyHUDDockAlarmText.status(alarm)
                            .font(PickyHUDTypography.meta)
                            .foregroundStyle(DS.Colors.warningText)
                            .lineLimit(1)
                    }
                }
                .opacity(showsButtons ? 0 : 1)
                if showsButtons {
                    PickyHUDDockAlarmButtons(presentation: presentation, height: metrics.rowActionSide + 4, fills: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
            .opacity(layout.showsLabels ? 1 : 0)
            .allowsHitTesting(layout.showsLabels)
        }
        .frame(height: metrics.rowHeight(fontScale: fontScale))
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(DS.Colors.warning.opacity(layout.showsLabels ? (presentation.isRinging ? 0.12 : 0.06) : 0))
        )
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .help(alarm.message)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(PickyHUDDockAlarmText.accessibilityLabel(alarm))
    }

    private var showsButtons: Bool { (isHovered || renderHover) && layout.showsLabels }

}

// MARK: - Horizontal dock

/// The glyph cell at the start of the horizontal rail.
struct PickyHUDDockAlarmCell: View {
    let presentation: PickyHUDDockAlarmPresentation
    let side: CGFloat

    var body: some View {
        PickyHUDDockAlarmGlyph(isRinging: presentation.isRinging, side: (side * 0.6).rounded())
            .overlay(alignment: PickyHUDDockHorizontalCompactLayout.badgeAlignment) {
                PickyHUDDockAlarmOthersBadge(count: presentation.othersCount)
                    .offset(PickyHUDDockHorizontalCompactLayout.badgeOffset(6))
            }
            .frame(width: side, height: side)
            .contentShape(Rectangle())
            .help(presentation.alarm.message)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(PickyHUDDockAlarmText.accessibilityLabel(presentation.alarm))
    }
}

/// Name row content while the alarm is the preview target; empty once it is gone.
struct PickyHUDDockAlarmNameRow: View {
    let presentation: PickyHUDDockAlarmPresentation?
    let metrics: PickyHUDDockMetrics

    var body: some View {
        if let presentation { content(presentation) } else { Spacer(minLength: 0) }
    }

    private func content(_ presentation: PickyHUDDockAlarmPresentation) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            if !presentation.isRinging {
                Text(verbatim: L10n.t("alarm.card.missed"))
                    .pickyFont(size: metrics.pickleTitleFontSize - 1, weight: .semibold)
                    .foregroundStyle(DS.Colors.warningText)
                    .lineLimit(1)
                    .fixedSize()
            }
            Text(verbatim: presentation.alarm.message)
                .pickyFont(size: metrics.pickleTitleFontSize, weight: .semibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .help(presentation.alarm.message)
            Spacer(minLength: DS.Spacing.space1)
            PickyHUDDockAlarmButtons(presentation: presentation, height: metrics.rowActionSide + 4)
        }
    }
}
