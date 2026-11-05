//
//  PickyHubInboxMeetingPost.swift
//  Picky
//
//  What the inbox page adds to a post that came from a meeting (the summary a recording leaves, or the briefing before it).
//  The body stays the Host's markdown, which the CLI and the phone read as is; here the Mac draws the meeting's live action
//  list under it, the same rows and states as the meetings page, and a briefing offers the auto-record switch. Layout and
//  wording follow the approved mockup (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift, scenes 02 and 08).
//

import SwiftUI

/// The meeting side of a post: its current actions and the choices the post's buttons make. Built by the page from
/// `PickyMeetingStore`, so every change the Host makes to a meeting reaches the open post.
struct PickyHubInboxMeetingPost {
    var kind: PickyHubInboxPresentation.MeetingPostKind
    /// Nil when the meeting is not in the Host's list (deleted, or the first snapshot has not arrived).
    var meetingStatus: PickyMeetingStatus?
    var autoRecord: Bool
    /// The meeting's actions as the Host has them now; empty until its detail was loaded.
    var actions: [PickyMeetingAction]
    var canOpenPickle: (String) -> Bool
    var setActionDone: (Int, Bool) -> Void
    /// Hands actions to Pickles in the chosen folder; nil is the Host's default folder.
    var handOff: ([Int], String?) -> Void
    var openPickle: (String) -> Void
    var setAutoRecord: (Bool) -> Void

    /// A briefing offers "시작하면 바로 기록하기" only while the meeting has not started.
    var offersAutoRecord: Bool { kind == .briefing && meetingStatus == .planned }

    /// The summary lists what came out of the meeting; a briefing is about what comes before it.
    var showsActions: Bool { kind == .summary && !actions.isEmpty }

    /// "할 일 4개 · 3개 처리 중이거나 끝남", or just the count while nothing was handled.
    var actionsHeading: String {
        let handled = actions.filter { $0.status != .open }.count
        return handled == 0
            ? L10n.t("hub.inbox.meeting.actions.title", actions.count)
            : L10n.t("hub.inbox.meeting.actions.titleHandled", actions.count, handled)
    }
}

/// The action list under a meeting summary: a heading, a note that the meetings page shows the same list, and the rows.
struct PickyHubInboxMeetingActionsSection: View {
    let post: PickyHubInboxMeetingPost
    let isCompact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: post.actionsHeading)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if !isCompact {
                    Text(l10n: "hub.inbox.meeting.actions.sameList")
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            PickyHubMeetingActionList(
                actions: post.actions,
                isCompact: isCompact,
                canOpenPickle: post.canOpenPickle,
                onToggleDone: post.setActionDone,
                onHandOff: { post.handOff([$0], $1) },
                onOpenPickle: post.openPickle
            )
        }
    }
}
