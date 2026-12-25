//
//  PickyHUDDockNotices.swift
//  Picky
//
//  Which notices sit before the dock's list as fixed chrome: the reminder of paused shortcuts, the alarm, the
//  mailbox's arrival notice, and the meeting row. The rail reserves their length, so it reads them as one value.
//

import SwiftUI

struct PickyHUDDockNotices: Equatable {
    var hasAlarm = false
    var hasMail = false
    var hasMeeting = false
    var meetingNeedsDetailLine = false
    var hasShortcutPause = false
}

extension EnvironmentValues {
    /// The notices this dock shows, from the environment values each notice is set with.
    var pickyDockNotices: PickyHUDDockNotices {
        PickyHUDDockNotices(
            hasAlarm: pickyDockAlarm != nil,
            hasMail: pickyDockMail != nil,
            hasMeeting: pickyDockMeeting != nil,
            meetingNeedsDetailLine: pickyDockMeeting?.needsDetailLine ?? false,
            hasShortcutPause: pickyDockShortcutPause != nil
        )
    }
}

extension PickyHUDDockRailLayoutPolicy {
    static func contentLength(
        projection: PickyDockProjection,
        activeSessionIDs: Set<String>,
        dockSide: PickyHUDDockSide,
        metrics: PickyHUDDockMetrics,
        fontScale: CGFloat,
        notices: PickyHUDDockNotices
    ) -> CGFloat {
        contentLength(
            projection: projection, activeSessionIDs: activeSessionIDs, dockSide: dockSide, metrics: metrics, fontScale: fontScale,
            hasAlarm: notices.hasAlarm, hasMail: notices.hasMail, hasMeeting: notices.hasMeeting,
            meetingNeedsDetailLine: notices.meetingNeedsDetailLine, hasShortcutPause: notices.hasShortcutPause
        )
    }

    static func fixedChromeLength(
        dockSide: PickyHUDDockSide,
        metrics: PickyHUDDockMetrics,
        hasDockAddUtility: Bool,
        fontScale: CGFloat,
        notices: PickyHUDDockNotices
    ) -> CGFloat {
        fixedChromeLength(
            dockSide: dockSide, metrics: metrics, hasDockAddUtility: hasDockAddUtility, fontScale: fontScale,
            hasAlarm: notices.hasAlarm, hasMail: notices.hasMail, hasMeeting: notices.hasMeeting,
            meetingNeedsDetailLine: notices.meetingNeedsDetailLine, hasShortcutPause: notices.hasShortcutPause
        )
    }
}
