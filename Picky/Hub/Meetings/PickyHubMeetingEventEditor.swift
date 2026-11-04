//
//  PickyHubMeetingEventEditor.swift
//  Picky
//
//  The window that links a calendar event to a meeting, or changes the linked one: title, start, an optional end, and the
//  attendees. The event is Picky's own record (docs/meeting-mode-plan.md 3, `linkMeetingEvent`); nothing here talks to a
//  calendar. Attendees are written as names separated by commas, `이름 <주소>` when there is an email.
//

import SwiftUI

struct PickyHubMeetingEventEditor: View {
    @State private var draft: PickyHubMeetingsPresentation.EventDraft
    let isEditing: Bool
    let onCancel: () -> Void
    let onSave: (PickyHubMeetingsPresentation.EventDraft) -> Void
    @FocusState private var isTitleFocused: Bool
    @FocusState private var isAttendeesFocused: Bool

    init(
        draft: PickyHubMeetingsPresentation.EventDraft,
        isEditing: Bool,
        onCancel: @escaping () -> Void,
        onSave: @escaping (PickyHubMeetingsPresentation.EventDraft) -> Void
    ) {
        _draft = State(initialValue: draft)
        self.isEditing = isEditing
        self.onCancel = onCancel
        self.onSave = onSave
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            Text(l10n: isEditing ? "hub.meetings.event.editor.edit" : "hub.meetings.event.editor.link")
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            field("hub.meetings.event.editor.title") {
                TextField(L10n.t("hub.meetings.event.editor.title.placeholder"), text: $draft.title)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isTitleFocused)
                    .pickyHubInputChrome(isFocused: isTitleFocused)
            }
            field("hub.meetings.event.editor.start") {
                DatePicker("", selection: $draft.start, displayedComponents: [.date, .hourAndMinute])
                    .labelsHidden()
                    .datePickerStyle(.compact)
                    .fixedSize()
            }
            field("hub.meetings.event.editor.end") {
                HStack(spacing: 10) {
                    Toggle(isOn: $draft.hasEnd) { Text(l10n: "hub.meetings.event.editor.end.set") }
                        .toggleStyle(.checkbox)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    if draft.hasEnd {
                        DatePicker("", selection: $draft.end, in: draft.start..., displayedComponents: [.date, .hourAndMinute])
                            .labelsHidden()
                            .datePickerStyle(.compact)
                            .fixedSize()
                    }
                }
            }
            field("hub.meetings.event.editor.attendees") {
                VStack(alignment: .leading, spacing: 4) {
                    TextField(L10n.t("hub.meetings.event.editor.attendees.placeholder"), text: $draft.attendees)
                        .textFieldStyle(.plain)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .focused($isAttendeesFocused)
                        .pickyHubInputChrome(isFocused: isAttendeesFocused)
                    Text(l10n: "hub.meetings.event.editor.attendees.hint")
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.event.editor.save", role: .primary, isEnabled: draft.isValid, keyboardShortcut: .defaultAction) { onSave(draft) }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
        .pickyHubModalInitialFocus($isTitleFocused)
    }

    private func field<Content: View>(_ key: PickyL10nKey, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(l10n: key)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            content()
        }
    }
}
