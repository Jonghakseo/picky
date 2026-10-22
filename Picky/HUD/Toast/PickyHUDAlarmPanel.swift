//
//  PickyHUDAlarmPanel.swift
//  Picky
//
//  The card a ringing or missed alarm shows next to the dock. It stays until
//  the user dismisses or snoozes it, which is the point: a cursor bubble and a
//  spoken line are gone the moment the user looks away. With no visible dock
//  the card falls back to the top-right corner, below the daemon notice.
//

import AppKit
import SwiftUI

enum PickyHUDAlarmPanelPolicy {
    static let contentWidth: CGFloat = 248
    static let inset: CGFloat = 16
    /// Space between the dock shell and the card.
    static let dockGap: CGFloat = 8
    static let screenMargin: CGFloat = 18
    static var panelWidth: CGFloat { contentWidth + inset * 2 }
}

enum PickyHUDAlarmPanelAction: Equatable {
    case snooze, dismiss
}

enum PickyHUDAlarmPanelLayout {
    /// Panel frame in AppKit screen coordinates (`maxY` is the top edge).
    ///
    /// The card sits just outside the dock's far end from the screen edge it
    /// is pinned to: above a bottom dock, below a top dock, and above a side
    /// dock (below it when there is no room above), lined up with the dock's
    /// screen-facing edge. Without a dock it takes the top-right corner,
    /// `cornerTopOffset` below the top so it clears the daemon notice there.
    static func panelFrame(
        railFrame: CGRect?,
        dockSide: PickyHUDDockSide,
        visibleFrame: CGRect,
        panelSize: CGSize,
        cornerTopOffset: CGFloat = 0
    ) -> CGRect {
        let inset = PickyHUDAlarmPanelPolicy.inset
        let gap = PickyHUDAlarmPanelPolicy.dockGap
        let card = CGSize(width: max(0, panelSize.width - inset * 2), height: max(0, panelSize.height - inset * 2))
        var cardOrigin: CGPoint
        if let rail = railFrame, !rail.isEmpty {
            let above = rail.maxY + gap
            let below = rail.minY - gap - card.height
            switch dockSide {
            case .bottom:
                cardOrigin = CGPoint(x: rail.minX, y: above)
            case .top:
                cardOrigin = CGPoint(x: rail.minX, y: below)
            case .left, .right:
                let x = dockSide == .left ? rail.minX : rail.maxX - card.width
                let fitsAbove = above + card.height <= visibleFrame.maxY
                cardOrigin = CGPoint(x: x, y: fitsAbove ? above : below)
            }
        } else {
            let margin = PickyHUDAlarmPanelPolicy.screenMargin
            cardOrigin = CGPoint(
                x: visibleFrame.maxX - margin - card.width,
                y: visibleFrame.maxY - margin - cornerTopOffset - card.height
            )
        }
        var frame = CGRect(origin: cardOrigin, size: card).insetBy(dx: -inset, dy: -inset)
        // Keep the visible card on screen; the transparent inset may overhang.
        frame.origin.x = min(max(frame.origin.x, visibleFrame.minX - inset), visibleFrame.maxX - frame.width + inset)
        frame.origin.y = min(max(frame.origin.y, visibleFrame.minY - inset), visibleFrame.maxY - frame.height + inset)
        return frame
    }
}

struct PickyHUDAlarmCardView: View {
    let alarm: PickyAlarm
    /// Other ringing or missed alarms waiting behind this one.
    let othersCount: Int
    let onAction: (PickyHUDAlarmPanelAction) -> Void

    private var isRinging: Bool { alarm.state == .ringing }
    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            header
            Text(verbatim: alarm.message)
                .pickyFont(size: 13, weight: .semibold, design: .rounded)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(4)
                .fixedSize(horizontal: false, vertical: true)
                .help(alarm.message)
            HStack(spacing: DS.Spacing.space1) {
                if isRinging {
                    button(L10n.t("alarm.card.snooze"), prominent: false, action: .snooze)
                        .help(L10n.t("alarm.card.snooze.help"))
                }
                button(L10n.t("alarm.card.dismiss"), prominent: true, action: .dismiss)
            }
        }
        .padding(.horizontal, PickyHUDNoticeMetrics.horizontalInset)
        .padding(.vertical, PickyHUDNoticeMetrics.statusVerticalInset)
        .frame(width: PickyHUDAlarmPanelPolicy.contentWidth, alignment: .leading)
        .background(
            PickyHUDMaterialFill(shape: shape, fallback: DS.Colors.surface1)
                .overlay(shape.fill(DS.Colors.warning.opacity(isRinging ? 0.16 : 0.06)))
                .overlay(shape.strokeBorder(DS.Colors.warningText.opacity(isRinging ? 0.6 : 0.4), lineWidth: isRinging ? 1 : 0.8))
        )
        .shadow(color: Color.black.opacity(PickyHUDNoticeMetrics.shadowOpacity), radius: PickyHUDNoticeMetrics.shadowRadius, y: PickyHUDNoticeMetrics.shadowYOffset)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.t("alarm.card.accessibility"))
    }

    private var header: some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: isRinging ? "alarm.waves.left.and.right.fill" : "alarm")
                .pickyFont(size: 12, weight: .semibold)
                .foregroundColor(DS.Colors.warningText)
                .pickyRepeatingPulse(isActive: isRinging, dimmedOpacity: 0.4, halfPeriod: 0.7)
                .accessibilityHidden(true)
            Group {
                if isRinging {
                    timeText
                } else {
                    Text(verbatim: L10n.t("alarm.card.missed")) + Text(verbatim: " · ") + timeText
                }
            }
            .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
            .foregroundColor(DS.Colors.warningText)
            .monospacedDigit()
            Spacer(minLength: 0)
            if othersCount > 0 {
                Text(verbatim: "+\(othersCount)")
                    .pickyFont(size: 10, weight: .semibold, design: .rounded)
                    .foregroundColor(DS.Colors.textSecondary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .background(Capsule(style: .continuous).fill(DS.Colors.surface3))
            }
        }
    }

    private var timeText: Text {
        let format: Date.FormatStyle = Calendar.current.isDateInToday(alarm.fireAt)
            ? .dateTime.hour().minute()
            : .dateTime.month().day().hour().minute()
        return Text(alarm.fireAt, format: format)
    }

    private func button(_ title: String, prominent: Bool, action: PickyHUDAlarmPanelAction) -> some View {
        Button { onAction(action) } label: {
            Text(verbatim: title)
                .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
                .foregroundColor(prominent ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
                .frame(maxWidth: .infinity, minHeight: 24)
                .background(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                        .fill(prominent ? DS.Colors.accent : DS.Colors.surface3)
                )
                .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }
}

struct PickyHUDAlarmPanelRoot: View {
    let alarm: PickyAlarm
    let othersCount: Int
    let onAction: (PickyHUDAlarmPanelAction) -> Void

    var body: some View {
        PickyHUDAlarmCardView(alarm: alarm, othersCount: othersCount, onAction: onAction)
            .padding(PickyHUDAlarmPanelPolicy.inset)
            .fixedSize(horizontal: false, vertical: true)
    }
}
