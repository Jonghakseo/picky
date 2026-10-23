//
//  PickyHUDAlarmPanel.swift
//  Picky
//
//  The card a ringing or missed alarm shows while no dock is on screen (hidden
//  or minimized); a visible dock shows the alarm itself (PickyHUDDockAlarmViews).
//  It stays until the user dismisses or snoozes it, which is the point: a
//  cursor bubble and a spoken line are gone the moment the user looks away.
//

import AppKit
import SwiftUI

enum PickyHUDAlarmPanelPolicy {
    static let contentWidth: CGFloat = 248
    static let inset: CGFloat = 16
    static let screenMargin: CGFloat = 18
    static var panelWidth: CGFloat { contentWidth + inset * 2 }
}

enum PickyHUDAlarmPanelAction: Equatable {
    case snooze, dismiss
}

enum PickyHUDAlarmPanelLayout {
    /// Top-right corner of the visible frame (AppKit `maxY` is the top edge),
    /// `cornerTopOffset` lower so it clears the daemon notice in that corner.
    /// The transparent inset around the card may overhang the margin.
    static func panelFrame(visibleFrame: CGRect, panelSize: CGSize, cornerTopOffset: CGFloat = 0) -> CGRect {
        let inset = PickyHUDAlarmPanelPolicy.inset
        let margin = PickyHUDAlarmPanelPolicy.screenMargin
        var frame = CGRect(
            x: visibleFrame.maxX - margin - panelSize.width + inset,
            y: visibleFrame.maxY - margin - cornerTopOffset - panelSize.height + inset,
            width: panelSize.width,
            height: panelSize.height
        )
        frame.origin.y = max(frame.origin.y, visibleFrame.minY - inset)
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
                    button(L10n.t("alarm.card.snooze"), symbol: "clock.arrow.circlepath", prominent: false, action: .snooze)
                        .help(L10n.t("alarm.card.snooze.help"))
                }
                button(L10n.t("alarm.card.dismiss"), symbol: nil, prominent: true, action: .dismiss)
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
                    .padding(.horizontal, PickyHUDNoticeMetrics.countBadgeHorizontalInset)
                    .padding(.vertical, PickyHUDNoticeMetrics.countBadgeVerticalInset)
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

    private func button(_ title: String, symbol: String?, prominent: Bool, action: PickyHUDAlarmPanelAction) -> some View {
        Button { onAction(action) } label: {
            HStack(spacing: 4) {
                if let symbol { Image(systemName: symbol).pickyFont(size: 10.5, weight: .semibold) }
                Text(verbatim: title)
            }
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
