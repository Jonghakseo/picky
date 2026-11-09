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
    static let contentWidth = PickyHUDNoticeMetrics.cardContentWidth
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

    var body: some View {
        PickyHUDNoticeCard(
            tone: .warning,
            glyph: .symbol(isRinging ? "alarm.waves.left.and.right.fill" : "alarm", pulsing: isRinging),
            title: Text(verbatim: alarm.message),
            titleLineLimit: 4,
            detail: timeLine,
            detailLineLimit: 1,
            badge: othersCount > 0 ? Text(verbatim: "+\(othersCount)") : nil,
            emphasized: true,
            buttons: buttons
        )
        .help(alarm.message)
        .accessibilityLabel(L10n.t("alarm.card.accessibility"))
    }

    /// The ringing time, or "missed" before it when the alarm passed unseen.
    private var timeLine: Text {
        let format: Date.FormatStyle = Calendar.current.isDateInToday(alarm.fireAt)
            ? .dateTime.hour().minute()
            : .dateTime.month().day().hour().minute()
        let time = Text(alarm.fireAt, format: format).monospacedDigit()
        guard !isRinging else { return time }
        return Text(verbatim: L10n.t("alarm.card.missed")) + Text(verbatim: " · ") + time
    }

    private var buttons: [PickyHUDNoticeButton] {
        var buttons: [PickyHUDNoticeButton] = []
        if isRinging {
            buttons.append(PickyHUDNoticeButton(L10n.t("alarm.card.snooze"), help: L10n.t("alarm.card.snooze.help")) { onAction(.snooze) })
        }
        buttons.append(PickyHUDNoticeButton(L10n.t("alarm.card.dismiss"), prominent: true) { onAction(.dismiss) })
        return buttons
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
