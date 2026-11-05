//
//  PickyHubMeetingEventEditor.swift
//  Picky
//
//  The window that links a calendar event to a meeting, or changes the linked one: the title, the day, the start, how long it runs,
//  and the attendees. The event is Picky's own record (docs/meeting-mode-plan.md 3, `linkMeetingEvent`); nothing here talks to a
//  calendar. The end is chosen as a length after the start, so it moves with the start. Attendees are chips; typing a name or an
//  address and pressing Return or a comma adds one. Layout follows the approved mockup
//  (build/render-gallery/meeting-event-editor-src/MeetingEventEditorMockup.swift).
//

import SwiftUI

struct PickyHubMeetingEventEditor: View {
    @State private var draft: PickyHubMeetingsPresentation.EventDraft
    let isEditing: Bool
    /// Where the event came from; a Google event says that changes here stay in Picky.
    var origin: PickyMeetingCalendarEventOrigin? = nil
    let onCancel: () -> Void
    let onSave: (PickyHubMeetingsPresentation.EventDraft) -> Void
    @FocusState private var focus: Field?
    @State private var isPickingDay = false
    @State private var isPickingStart = false
    @State private var isPickingEnd = false

    private enum Field: Hashable { case title, attendees }

    init(
        draft: PickyHubMeetingsPresentation.EventDraft,
        isEditing: Bool,
        origin: PickyMeetingCalendarEventOrigin? = nil,
        onCancel: @escaping () -> Void,
        onSave: @escaping (PickyHubMeetingsPresentation.EventDraft) -> Void
    ) {
        _draft = State(initialValue: draft)
        self.isEditing = isEditing
        self.origin = origin
        self.onCancel = onCancel
        self.onSave = onSave
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: 4) {
                Text(l10n: isEditing ? "hub.meetings.event.editor.edit" : "hub.meetings.event.editor.link")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                if origin == .google {
                    Text(l10n: "hub.meetings.event.editor.googleNote")
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            // A grid, so the label column takes the widest label at any text size.
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: PickyHubTheme.Spacing.field) {
                GridRow {
                    label("hub.meetings.event.editor.title")
                    TextField(L10n.t("hub.meetings.event.editor.title.placeholder"), text: $draft.title)
                        .textFieldStyle(.plain)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .focused($focus, equals: .title)
                        .pickyHubInputChrome(isFocused: focus == .title)
                }
                GridRow {
                    label("hub.meetings.event.editor.date")
                    dayButton.frame(maxWidth: .infinity, alignment: .leading)
                }
                GridRow {
                    label("hub.meetings.event.editor.time")
                    timeRow
                }
                GridRow(alignment: .top) {
                    label("hub.meetings.event.editor.attendees")
                    attendeesField
                }
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(
                    title: isEditing ? "hub.meetings.event.editor.save" : "hub.meetings.event.editor.link.save",
                    role: .primary, isEnabled: draft.isValid, keyboardShortcut: .defaultAction
                ) { onSave(draft) }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
        .pickyHubModalInitialFocus($focus, .title)
    }

    private func label(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .fixedSize()
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
    }

    // MARK: Day and time

    private var dayButton: some View {
        Button { isPickingDay = true } label: {
            pickerFace(symbol: "calendar", text: PickyHubMeetingsPresentation.EventDraft.dayText(draft.start), indicator: "chevron.down", isOpen: isPickingDay)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hub.meetings.event.editor.date"))
        .accessibilityValue(PickyHubMeetingsPresentation.EventDraft.dayText(draft.start))
        .pickyInstantPopover(isPresented: $isPickingDay, arrowEdge: .bottom) {
            DatePicker("", selection: Binding(get: { draft.start }, set: { day in
                draft.moveToDay(of: day)
                isPickingDay = false
            }), displayedComponents: [.date])
                .labelsHidden()
                .datePickerStyle(.graphical)
                .padding(10)
        }
    }

    /// Start, end, and the length; when the length does not fit beside them it goes under them.
    private var timeRow: some View {
        let pickers = HStack(spacing: 6) {
            startMenu
            Text(verbatim: "–")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            endMenu
        }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                pickers
                lengthText
                Spacer(minLength: 0)
            }
            VStack(alignment: .leading, spacing: 4) {
                pickers
                lengthText
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var lengthText: some View {
        if let duration = draft.duration {
            Text(verbatim: PickyHubMeetingsPresentation.EventDraft.durationText(duration))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize()
        }
    }

    private var startMenu: some View {
        let text = PickyHubMeetingsPresentation.EventDraft.timeText(draft.start)
        return Button { isPickingStart = true } label: {
            pickerFace(symbol: nil, text: text, indicator: "chevron.up.chevron.down", isOpen: isPickingStart)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hub.meetings.event.editor.start"))
        .accessibilityValue(text)
        .pickyInstantPopover(isPresented: $isPickingStart, arrowEdge: .bottom) {
            PickyHubMeetingTimeChoiceList(
                choices: draft.startChoices().map { .init(id: $0.timeIntervalSinceReferenceDate, title: PickyHubMeetingsPresentation.EventDraft.timeText($0), isSelected: $0 == draft.start) },
                footer: nil
            ) { picked in
                if let picked { draft.start = Date(timeIntervalSinceReferenceDate: picked) }
                isPickingStart = false
            }
        }
    }

    private var endMenu: some View {
        typealias Draft = PickyHubMeetingsPresentation.EventDraft
        let text = draft.duration.map { Draft.endText(start: draft.start, duration: $0) }
        return Button { isPickingEnd = true } label: {
            pickerFace(symbol: nil, text: text ?? L10n.t("hub.meetings.event.editor.end.none"), indicator: "chevron.up.chevron.down",
                       isOpen: isPickingEnd, isPlaceholder: text == nil)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hub.meetings.event.editor.end"))
        .accessibilityValue(text ?? L10n.t("hub.meetings.event.editor.end.none"))
        .pickyInstantPopover(isPresented: $isPickingEnd, arrowEdge: .bottom) {
            PickyHubMeetingTimeChoiceList(
                choices: draft.durationChoices.map {
                    .init(id: $0, title: Draft.endText(start: draft.start, duration: $0), detail: Draft.durationText($0), isSelected: draft.duration == $0)
                },
                footer: .init(id: -1, title: L10n.t("hub.meetings.event.editor.end.none"), isSelected: draft.duration == nil)
            ) { picked in
                draft.duration = picked
                isPickingEnd = false
            }
        }
    }

    /// The face the day button and the time menus share: a control-height box with the value and a small indicator.
    private func pickerFace(symbol: String?, text: String, indicator: String, isOpen: Bool, isPlaceholder: Bool = false) -> some View {
        HStack(spacing: 7) {
            if let symbol {
                Image(systemName: symbol)
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            Text(verbatim: text)
                .monospacedDigit()
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(isPlaceholder ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
            Image(systemName: indicator)
                .pickyFont(size: 9, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 10)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas,
                      border: isOpen ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border)
        .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        .fixedSize()
    }

    // MARK: Attendees

    private var attendeesField: some View {
        PickyHubWrappingHStack(spacing: 6) {
            ForEach(Array(draft.attendees.enumerated()), id: \.offset) { index, attendee in
                PickyHubMeetingAttendeeChip(attendee: attendee) { draft.attendees.remove(at: index) }
            }
            TextField(
                L10n.t(draft.attendees.isEmpty ? "hub.meetings.event.editor.attendees.placeholder" : "hub.meetings.event.editor.attendees.add"),
                text: $draft.pendingAttendees
            )
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($focus, equals: .attendees)
            .frame(width: draft.attendees.isEmpty ? 200 : 120)
            .padding(.vertical, 4)
            .onSubmit { draft.commitPendingAttendees() }
            .onChange(of: draft.pendingAttendees) { _, text in
                if text.contains(",") || text.contains("\n") { draft.commitPendingAttendees() }
            }
            .accessibilityLabel(L10n.t("hub.meetings.event.editor.attendees"))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .onTapGesture { focus = .attendees }
        .pickyHubInputChrome(isFocused: focus == .attendees, isMultiline: true)
    }
}

/// One attendee in the editor: the name (or the address when there is no other name), the address on hover, and a button that removes it.
private struct PickyHubMeetingAttendeeChip: View {
    let attendee: PickyMeetingAttendee
    let onRemove: () -> Void

    private var label: String { PickyHubMeetingsPresentation.EventDraft.chipLabel(attendee) }

    var body: some View {
        HStack(spacing: 5) {
            Text(verbatim: label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .pickyFont(size: 8, weight: .bold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: 14, height: 14)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("hub.meetings.event.editor.attendee.remove", label))
        }
        .padding(.leading, 9)
        .padding(.trailing, 5)
        .padding(.vertical, 4)
        .background(Capsule().fill(PickyHubTheme.Colors.navHighlight))
        .overlay(Capsule().strokeBorder(PickyHubTheme.Colors.borderSoft, lineWidth: 1))
        .frame(maxWidth: 260, alignment: .leading)
        .help(attendee.email.map { $0 == label ? "" : $0 } ?? "")
    }
}

/// The list a time button opens: one row per choice, the current one checked and scrolled into view, and an optional row under a divider
/// ("끝 시간 없음"). Picking a row answers its id; the footer answers nil.
struct PickyHubMeetingTimeChoiceList: View {
    struct Choice: Identifiable {
        let id: Double
        let title: String
        var detail: String? = nil
        let isSelected: Bool
    }

    let choices: [Choice]
    let footer: Choice?
    let onPick: (Double?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(choices) { choice in row(choice, answers: choice.id).id(choice.id) }
                    }
                }
                .frame(maxHeight: 240)
                .fixedSize(horizontal: false, vertical: true)
                .onAppear {
                    if let selected = choices.first(where: \.isSelected) { proxy.scrollTo(selected.id, anchor: .center) }
                }
            }
            if let footer {
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1).padding(.vertical, 4)
                row(footer, answers: nil)
            }
        }
        .padding(5)
        .frame(minWidth: 196)
        .fixedSize(horizontal: true, vertical: false)
        // The popover is its own hosting view; the Hub's type ramp does not reach it by itself.
        .environment(\.pickyHubTypographyEnabled, true)
    }

    private func row(_ choice: Choice, answers value: Double?) -> some View {
        PickyHubMeetingTimeChoiceRow(choice: choice) { onPick(value) }
    }
}

struct PickyHubMeetingTimeChoiceRow: View {
    let choice: PickyHubMeetingTimeChoiceList.Choice
    let action: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "checkmark")
                    .pickyFont(size: 10, weight: .bold)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .opacity(choice.isSelected ? 1 : 0)
                    .frame(width: 12)
                    .accessibilityHidden(true)
                Text(verbatim: choice.title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: choice.isSelected ? .semibold : .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 12)
                if let detail = choice.detail {
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 8)
            .frame(minHeight: 28)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(choice.isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(choice.isSelected ? [.isSelected] : [])
    }
}
