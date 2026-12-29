//
//  PickyHubMeetingEditors.swift
//  Picky
//
//  The windows the info tab opens (approved mockup build/render-gallery/meeting-time-event-src/MeetingTimeEventMockup.swift):
//  the meeting's start, for an import whose file dates were wrong (`editMeeting` startedAt; the length stays the recording's), its
//  attendees (`editMeeting` attendees, the meeting's own list from then on), and the Google calendar event it belongs to
//  (`linkMeetingEvent`). Picky makes no event of its own: only an event of the connected calendar is linked.
//

import SwiftUI

// MARK: - Time

struct PickyHubMeetingTimeEditor: View {
    @State private var draft: PickyHubMeetingsPresentation.TimeDraft
    /// The editor opened from "일정 시각으로 맞추기": it says the start came from the event.
    let filledFromEvent: String?
    let onCancel: () -> Void
    let onSave: (Date) -> Void
    @State private var isPickingDay = false
    @State private var isPickingStart = false

    init(draft: PickyHubMeetingsPresentation.TimeDraft, filledFromEvent: String? = nil, onCancel: @escaping () -> Void, onSave: @escaping (Date) -> Void) {
        _draft = State(initialValue: draft)
        self.filledFromEvent = filledFromEvent
        self.onCancel = onCancel
        self.onSave = onSave
    }

    private typealias TimeWords = PickyHubMeetingsPresentation.TimeText

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMeetingEditorTitle(title: L10n.t("hub.meetings.time.editor.title"), note: L10n.t("hub.meetings.time.editor.note"))
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: PickyHubTheme.Spacing.field) {
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.meetings.time.editor.date")
                    dayButton.frame(maxWidth: .infinity, alignment: .leading)
                }
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.meetings.time.editor.start")
                    startRow
                }
            }
            if let filledFromEvent {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    // A note about what already happened, not a state to toggle: a gray info glyph, never a blue check.
                    Image(systemName: "info.circle")
                        .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .accessibilityHidden(true)
                    Text(verbatim: L10n.t("hub.meetings.time.editor.fromEvent", filledFromEvent))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.editor.save", role: .primary, keyboardShortcut: .defaultAction) { onSave(draft.start) }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
    }

    private var dayButton: some View {
        Button { isPickingDay = true } label: {
            PickyHubMeetingPickerFace(symbol: "calendar", text: TimeWords.dayText(draft.start), indicator: "chevron.down", isOpen: isPickingDay)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hub.meetings.time.editor.date"))
        .accessibilityValue(TimeWords.dayText(draft.start))
        .pickyInstantPopover(isPresented: $isPickingDay, arrowEdge: .bottom) {
            DatePicker("", selection: Binding(get: { draft.start }, set: { day in
                draft.moveToDay(of: day)
                isPickingDay = false
            }), displayedComponents: [.date])
                .labelsHidden()
                .datePickerStyle(.graphical)
                .padding(DS.Spacing.space2)
        }
    }

    /// The start, from a menu of five-minute steps (the current minute stays in it), and where the recording then ends.
    private var startRow: some View {
        HStack(spacing: 8) {
            startMenu
            if let end = draft.end, let length = draft.length {
                Text(verbatim: L10n.t("hub.meetings.time.editor.end", TimeWords.endText(start: draft.start, end: end), TimeWords.durationText(length)))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .monospacedDigit()
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }

    private var startMenu: some View {
        let text = TimeWords.timeText(draft.start)
        return Button { isPickingStart = true } label: {
            PickyHubMeetingPickerFace(symbol: nil, text: text, indicator: "chevron.up.chevron.down", isOpen: isPickingStart)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hub.meetings.time.editor.start"))
        .accessibilityValue(text)
        .pickyInstantPopover(isPresented: $isPickingStart, arrowEdge: .bottom) {
            PickyHubMeetingTimeChoiceList(
                choices: draft.startChoices().map { .init(id: $0.timeIntervalSinceReferenceDate, title: TimeWords.timeText($0), isSelected: $0 == draft.start) }
            ) { picked in
                draft.start = Date(timeIntervalSinceReferenceDate: picked)
                isPickingStart = false
            }
        }
    }
}

// MARK: - Attendees

struct PickyHubMeetingAttendeeEditor: View {
    @State private var draft: PickyHubMeetingsPresentation.AttendeeDraft
    /// The list came from the linked Google event: saving keeps it in Picky and changes nothing in the calendar.
    let fromCalendar: Bool
    let onCancel: () -> Void
    let onSave: ([PickyMeetingAttendee]) -> Void
    @FocusState private var isFocused: Bool

    init(attendees: [PickyMeetingAttendee], fromCalendar: Bool, onCancel: @escaping () -> Void, onSave: @escaping ([PickyMeetingAttendee]) -> Void) {
        _draft = State(initialValue: PickyHubMeetingsPresentation.AttendeeDraft(attendees: attendees))
        self.fromCalendar = fromCalendar
        self.onCancel = onCancel
        self.onSave = onSave
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMeetingEditorTitle(
                title: L10n.t("hub.meetings.attendees.editor.title"),
                note: L10n.t(fromCalendar ? "hub.meetings.attendees.editor.fromCalendar" : "hub.meetings.attendees.editor.note")
            )
            field
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.editor.save", role: .primary, keyboardShortcut: .defaultAction) { onSave(draft.saved) }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
        .pickyHubModalInitialFocus($isFocused)
    }

    private var field: some View {
        PickyHubWrappingHStack(spacing: 6) {
            ForEach(Array(draft.attendees.enumerated()), id: \.offset) { index, attendee in
                PickyHubMeetingAttendeeChip(attendee: attendee) { draft.attendees.remove(at: index) }
            }
            TextField(
                L10n.t(draft.attendees.isEmpty ? "hub.meetings.attendees.editor.placeholder" : "hub.meetings.attendees.editor.add"),
                text: $draft.pendingAttendees
            )
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($isFocused)
            .frame(width: draft.attendees.isEmpty ? 200 : 120)
            .padding(.vertical, DS.Spacing.space1)
            .onSubmit { draft.commitPendingAttendees() }
            .onChange(of: draft.pendingAttendees) { _, text in
                if text.contains(",") || text.contains("\n") { draft.commitPendingAttendees() }
            }
            .accessibilityLabel(L10n.t("hub.meetings.attendees.editor.title"))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, DS.Spacing.space1)
        .contentShape(Rectangle())
        .onTapGesture { isFocused = true }
        .pickyHubInputChrome(isFocused: isFocused, isMultiline: true)
    }
}

/// One attendee in the editor: the name (or the address when there is no other name), the address on hover, and a button that removes it.
private struct PickyHubMeetingAttendeeChip: View {
    let attendee: PickyMeetingAttendee
    let onRemove: () -> Void

    private var label: String { PickyHubMeetingsPresentation.AttendeeDraft.chipLabel(attendee) }

    var body: some View {
        HStack(spacing: 5) {
            Text(verbatim: label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .pickyFont(size: PickyHubTheme.Typography.glyphMark, weight: .bold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: 14, height: 14)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("hub.meetings.attendees.editor.remove", label))
        }
        .padding(.leading, DS.Spacing.space2)
        .padding(.trailing, DS.Spacing.space1)
        .padding(.vertical, DS.Spacing.space1)
        .background(Capsule().fill(PickyHubTheme.Colors.navHighlight))
        .overlay(Capsule().strokeBorder(PickyHubTheme.Colors.borderSoft, lineWidth: 1))
        .frame(maxWidth: 260, alignment: .leading)
        .help(attendee.email.map { $0 == label ? "" : $0 } ?? "")
    }
}

// MARK: - Google event

struct PickyHubMeetingEventPicker: View {
    let meeting: PickyMeetingSummary
    /// Every meeting, to tell which events another one already has.
    let meetings: [PickyMeetingSummary]
    /// The connected calendar's events between two times.
    let loadEvents: (Date, Date) async throws -> PickyCalendarListing
    let connectGoogle: () -> Void
    let onCancel: () -> Void
    let onLink: (PickyCalendarEvent) -> Void

    private enum Phase: Equatable {
        case loading
        case listed([PickyHubMeetingsPresentation.EventChoice])
        case notConnected
        case failed
    }

    @State private var day: Date
    @State private var phase = Phase.loading
    @State private var selected: String?
    @State private var request = 0
    @State private var isPickingDay = false

    init(
        meeting: PickyMeetingSummary, meetings: [PickyMeetingSummary], loadEvents: @escaping (Date, Date) async throws -> PickyCalendarListing,
        connectGoogle: @escaping () -> Void, onCancel: @escaping () -> Void, onLink: @escaping (PickyCalendarEvent) -> Void
    ) {
        self.meeting = meeting
        self.meetings = meetings
        self.loadEvents = loadEvents
        self.connectGoogle = connectGoogle
        self.onCancel = onCancel
        self.onLink = onLink
        _day = State(initialValue: Calendar.current.startOfDay(for: PickyHubMeetingsPresentation.referenceDate(meeting)))
    }

    private var choices: [PickyHubMeetingsPresentation.EventChoice] {
        if case .listed(let choices) = phase { return choices }
        return []
    }

    private var chosen: PickyCalendarEvent? { choices.first { $0.id == selected && $0.isPickable }?.event }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMeetingEditorTitle(title: L10n.t("hub.meetings.event.picker.title"), note: L10n.t("hub.meetings.event.picker.note"))
            dayBar
            list
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.event.picker.link", role: .primary, isEnabled: chosen != nil, keyboardShortcut: .defaultAction) {
                    if let chosen { onLink(chosen) }
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
        .task(id: day) { await load() }
    }

    private var dayBar: some View {
        HStack(spacing: 6) {
            Button { isPickingDay = true } label: {
                PickyHubMeetingPickerFace(symbol: "calendar", text: PickyHubMeetingsPresentation.TimeText.dayText(day), indicator: "chevron.down", isOpen: isPickingDay)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("hub.meetings.time.editor.date"))
            .accessibilityValue(PickyHubMeetingsPresentation.TimeText.dayText(day))
            .pickyInstantPopover(isPresented: $isPickingDay, arrowEdge: .bottom) {
                DatePicker("", selection: Binding(get: { day }, set: { picked in
                    day = Calendar.current.startOfDay(for: picked)
                    isPickingDay = false
                }), displayedComponents: [.date])
                    .labelsHidden()
                    .datePickerStyle(.graphical)
                    .padding(DS.Spacing.space2)
            }
            Spacer(minLength: 0)
            stepButton("chevron.left", label: "hub.meetings.event.picker.previousDay", by: -1)
            stepButton("chevron.right", label: "hub.meetings.event.picker.nextDay", by: 1)
        }
    }

    private func stepButton(_ symbol: String, label: PickyL10nKey, by days: Int) -> some View {
        Button { day = Calendar.current.date(byAdding: .day, value: days, to: day) ?? day } label: {
            Image(systemName: symbol)
                .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas, border: PickyHubTheme.Colors.border)
                .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label.resolved)
    }

    @ViewBuilder private var list: some View {
        VStack(spacing: 0) {
            switch phase {
            case .loading:
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    placeholder("hub.meetings.event.picker.loading")
                }
                .frame(maxWidth: .infinity, minHeight: 120)
            case .notConnected:
                VStack(spacing: 8) {
                    placeholder("hub.meetings.event.notConnected")
                    PickyHubButton(title: "hub.meetings.event.connect", role: .secondary, systemImage: "arrow.up.forward.app", action: connectGoogle).fixedSize()
                }
                .frame(maxWidth: .infinity, minHeight: 120)
            case .failed:
                VStack(spacing: 8) {
                    placeholder("hub.meetings.event.picker.failed")
                    PickyHubButton(title: "hub.meetings.event.picker.retry", role: .secondary, systemImage: "arrow.clockwise") { Task { await load() } }.fixedSize()
                }
                .frame(maxWidth: .infinity, minHeight: 120)
            case .listed(let choices) where choices.isEmpty:
                placeholder("hub.meetings.event.picker.empty").frame(maxWidth: .infinity, minHeight: 120)
            case .listed(let choices):
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(spacing: 0) {
                        ForEach(Array(choices.enumerated()), id: \.element.id) { index, choice in
                            PickyHubMeetingEventChoiceRow(choice: choice, isSelected: choice.id == selected) { selected = choice.id }
                            if index < choices.count - 1 {
                                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1).padding(.leading, PickyHubMeetingEventChoiceRow.titleIndent)
                            }
                        }
                    }
                }
                .frame(maxHeight: 320)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(DS.Spacing.space1)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.surface))
    }

    private func placeholder(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func load() async {
        request += 1
        let current = request
        let from = day
        let to = Calendar.current.date(byAdding: .day, value: 1, to: day) ?? day.addingTimeInterval(86_400)
        if case .listed = phase {} else { phase = .loading }
        do {
            let listing = try await loadEvents(from, to)
            guard current == request else { return }
            switch listing.state {
            case .notConnected:
                phase = .notConnected
            case .listed:
                let choices = PickyHubMeetingsPresentation.eventChoices(listing.events, for: meeting, meetings: meetings)
                phase = .listed(choices)
                if !choices.contains(where: { $0.id == selected }) { selected = PickyHubMeetingsPresentation.initialEventChoice(choices, for: meeting) }
            }
        } catch {
            guard current == request else { return }
            phase = .failed
        }
    }
}

private struct PickyHubMeetingEventChoiceRow: View {
    /// The radio's column and the gap after it, inside the row's inset: where the title starts, and the rule between rows with it.
    static let radioColumn: CGFloat = 20
    static let titleIndent = DS.Spacing.space2 + radioColumn + DS.Spacing.space2
    let choice: PickyHubMeetingsPresentation.EventChoice
    let isSelected: Bool
    let action: () -> Void
    @State private var isHovering = false

    private var detail: String {
        let event = choice.event
        let time = event.end.map { "\(PickyHubMeetingsPresentation.TimeText.timeText(event.start))–\(PickyHubMeetingsPresentation.TimeText.timeText($0))" }
            ?? PickyHubMeetingsPresentation.TimeText.timeText(event.start)
        let guests = event.guests
        var parts = [time]
        if !guests.isEmpty {
            parts.append(guests.count <= 2 ? guests.map(\.name).joined(separator: ", ") : L10n.t("hub.meetings.event.picker.people", guests.count))
        }
        if choice.takenBy != nil { parts.append(L10n.t("hub.meetings.event.picker.taken")) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .frame(width: Self.radioColumn)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(verbatim: choice.event.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : choice.event.title)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                            .foregroundColor(choice.isPickable ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                            .lineLimit(1)
                        if choice.overlapsRecording {
                            Text(l10n: "hub.meetings.event.picker.overlaps")
                                .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold)
                                .foregroundColor(PickyHubTheme.Colors.action)
                                .padding(.horizontal, DS.Spacing.space1)
                                .padding(.vertical, 1) // design-token-exception: a one-line tag inside a title row; more would push the row taller than its neighbors
                                .background(Capsule().fill(PickyHubTheme.Colors.actionTint))
                                .fixedSize()
                        }
                    }
                    Text(verbatim: detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .monospacedDigit()
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space2)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(isSelected || (isHovering && choice.isPickable) ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!choice.isPickable)
        .opacity(choice.isPickable ? 1 : 0.7)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}
// MARK: - Location

/// The meeting's place (`editMeeting` location, the meeting's own from then on). Saving it empty leaves the meeting without one.
struct PickyHubMeetingLocationEditor: View {
    @State private var text: String
    /// The place came from the linked Google event: saving keeps it in Picky and changes nothing in the calendar.
    let fromCalendar: Bool
    let onCancel: () -> Void
    let onSave: (String) -> Void
    @FocusState private var isFocused: Bool

    init(location: String, fromCalendar: Bool, onCancel: @escaping () -> Void, onSave: @escaping (String) -> Void) {
        _text = State(initialValue: location)
        self.fromCalendar = fromCalendar
        self.onCancel = onCancel
        self.onSave = onSave
    }

    /// What is saved: trimmed, and no longer than the Host takes.
    private var saved: String { String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500)) }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMeetingEditorTitle(
                title: L10n.t("hub.meetings.location.editor.title"),
                note: L10n.t(fromCalendar ? "hub.meetings.location.editor.fromCalendar" : "hub.meetings.location.editor.note")
            )
            TextField(L10n.t("hub.meetings.location.editor.placeholder"), text: $text)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($isFocused)
                .onSubmit { onSave(saved) }
                .accessibilityLabel(L10n.t("hub.meetings.location.editor.title"))
                .pickyHubInputChrome(isFocused: isFocused)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.editor.save", role: .primary, keyboardShortcut: .defaultAction) { onSave(saved) }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset + 4)
        .pickyHubModalInitialFocus($isFocused)
    }
}

// MARK: - Shared pieces (the calendar's event editor uses them too)

struct PickyHubMeetingEditorTitle: View {
    let title: String
    let note: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: note)
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct PickyHubMeetingEditorLabel: View {
    let key: PickyL10nKey

    var body: some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .fixedSize()
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
    }
}

/// The face of the day buttons: a control-height box with the value and a small indicator.
struct PickyHubMeetingPickerFace: View {
    let symbol: String?
    let text: String
    let indicator: String
    let isOpen: Bool
    var isInvalid = false

    var body: some View {
        HStack(spacing: 7) {
            if let symbol {
                Image(systemName: symbol)
                    .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            Text(verbatim: text)
                .monospacedDigit()
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
            Image(systemName: indicator)
                .pickyFont(size: PickyHubTheme.Typography.glyphMark, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas,
                      border: isInvalid ? PickyHubTheme.Colors.danger : (isOpen ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border))
        .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        .fixedSize()
    }
}

/// The list the start button opens: one row per time, the current one checked and scrolled into view. Picking a row answers its id.
struct PickyHubMeetingTimeChoiceList: View {
    struct Choice: Identifiable {
        let id: Double
        let title: String
        let isSelected: Bool
    }

    let choices: [Choice]
    let onPick: (Double) -> Void

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: true) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(choices) { choice in
                        PickyHubMeetingTimeChoiceRow(choice: choice) { onPick(choice.id) }.id(choice.id)
                    }
                }
            }
            .frame(height: 240)
            .onAppear {
                if let selected = choices.first(where: \.isSelected) { proxy.scrollTo(selected.id, anchor: .center) }
            }
        }
        .padding(DS.Spacing.space1)
        .frame(width: 180)
        // The popover is its own hosting view; the Hub's type ramp does not reach it by itself.
        .environment(\.pickyHubTypographyEnabled, true)
        .environment(\.pickySubtleMenuPalette, .hub)
    }
}

private struct PickyHubMeetingTimeChoiceRow: View {
    let choice: PickyHubMeetingTimeChoiceList.Choice
    let action: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "checkmark")
                    .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .bold)
                    .foregroundColor(PickyHubTheme.Colors.action)
                    .opacity(choice.isSelected ? 1 : 0)
                    .frame(width: 12)
                    .accessibilityHidden(true)
                Text(verbatim: choice.title)
                    .monospacedDigit()
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: choice.isSelected ? .semibold : .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .frame(minHeight: 28)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(choice.isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(choice.isSelected ? [.isSelected] : [])
    }
}
