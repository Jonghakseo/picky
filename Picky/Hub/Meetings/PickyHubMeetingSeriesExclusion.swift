//
//  PickyHubMeetingSeriesExclusion.swift
//  Picky
//
//  Taking a recurring calendar event out of meeting mode (2026-11-17): the Host plans no meeting for its occurrences, so no
//  briefing is written. The inbox briefing, the calendar popover, and the delete confirmation of a planned meeting all end in
//  the same command (`setMeetingSeriesExcluded`); the calendar popover of an excluded event is the way back.
//

import SwiftUI

enum PickyHubMeetingSeriesExclusion {
    /// Asks before the series leaves meeting mode. It can be taken back, so the button is not the danger one.
    @MainActor static func confirm(modalHost: PickyHubModalHost, eventTitle: String, onConfirm: @escaping () -> Void) {
        let title = L10n.t("hub.meetings.series.exclude.confirm.title")
        modalHost.present(width: 390, accessibilityLabel: title) {
            PickyHubConfirmDialog(
                title: title,
                message: L10n.t("hub.meetings.series.exclude.confirm.message", eventTitle),
                confirmTitle: "hub.meetings.series.exclude.confirm.action",
                confirmRole: .primary,
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    onConfirm()
                }
            )
        }
    }
}

/// The delete confirmation of a planned meeting whose event repeats: this meeting only (what deleting always did), or the whole
/// recurring event from now on.
struct PickyHubPlannedMeetingDeleteDialog: View {
    enum Scope { case once, series }

    let meetingTitle: String
    let onCancel: () -> Void
    let onConfirm: (Scope) -> Void
    @State private var scope: Scope

    init(meetingTitle: String, initialScope: Scope = .once, onCancel: @escaping () -> Void, onConfirm: @escaping (Scope) -> Void) {
        self.meetingTitle = meetingTitle
        self.onCancel = onCancel
        self.onConfirm = onConfirm
        _scope = State(initialValue: initialScope)
    }

    var body: some View {
        PickyHubConfirmDialog(
            title: L10n.t("hub.meetings.delete.confirm.title"),
            message: L10n.t("hub.meetings.delete.confirm.message.planned", meetingTitle),
            confirmTitle: "hub.meetings.delete.confirm.action",
            onCancel: onCancel,
            onConfirm: { onConfirm(scope) },
            accessory: {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    PickyHubVaultApprovalRadio(
                        title: L10n.t("hub.meetings.delete.scope.once"), detail: L10n.t("hub.meetings.delete.scope.once.detail"), isSelected: scope == .once
                    ) { scope = .once }
                    PickyHubVaultApprovalRadio(
                        title: L10n.t("hub.meetings.delete.scope.series"), detail: L10n.t("hub.meetings.delete.scope.series.detail"), isSelected: scope == .series
                    ) { scope = .series }
                }
            }
        )
    }
}
