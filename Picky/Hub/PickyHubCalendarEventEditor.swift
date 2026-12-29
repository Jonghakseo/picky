import SwiftUI

/// The dialog that adds a calendar event to Picky or changes one. It stays open until the Host has the event, so a refused or unanswered
/// save keeps what was written.
struct PickyHubCalendarEventEditor: View {
    let title: String
    @State private var form: PickyLocalCalendarEventForm
    let onCancel: () -> Void
    /// Saves the event; the dialog closes itself through `onSaved` when it returns.
    let save: (PickyLocalCalendarDraft) async throws -> Void
    let onSaved: (PickyLocalCalendarDraft) -> Void
    @State private var isSaving = false
    @State private var failure: String?
    @FocusState private var focus: Field?

    private enum Field: Hashable { case title, location }

    init(title: String, form: PickyLocalCalendarEventForm, failure: String? = nil, onCancel: @escaping () -> Void,
         save: @escaping (PickyLocalCalendarDraft) async throws -> Void, onSaved: @escaping (PickyLocalCalendarDraft) -> Void) {
        self.title = title
        _form = State(initialValue: form)
        _failure = State(initialValue: failure)
        self.onCancel = onCancel
        self.save = save
        self.onSaved = onSaved
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubMeetingEditorTitle(title: title, note: L10n.t("hub.calendar.local.editor.note"))
            Grid(alignment: .topLeading, horizontalSpacing: PickyHubTheme.Spacing.field, verticalSpacing: DS.Spacing.space3) {
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.calendar.local.editor.title")
                    field("hub.calendar.local.editor.title", placeholder: "hub.calendar.local.editor.title.placeholder", text: $form.title, .title)
                }
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.calendar.allDay")
                    Toggle("hub.calendar.allDay", isOn: $form.allDay)
                        .labelsHidden()
                        .toggleStyle(.pickySwitch(.hub))
                        .controlSize(.mini)
                        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                }
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.calendar.local.editor.start")
                    PickyHubCalendarMomentPicker(label: "hub.calendar.local.editor.start", date: form.start, showsTime: !form.allDay) { form.moveStart(to: $0) }
                }
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.calendar.local.editor.end")
                    VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                        PickyHubCalendarMomentPicker(label: "hub.calendar.local.editor.end", date: form.end, showsTime: !form.allDay, isInvalid: form.problem() != nil) { form.end = $0 }
                        if let problem = form.problem() {
                            Text(l10n: problem == .endNotAfterStart ? "hub.calendar.local.editor.endNotAfterStart" : "hub.calendar.local.editor.lastDayBeforeFirst")
                                .pickyFont(size: PickyHubTheme.Typography.caption)
                                .foregroundColor(PickyHubTheme.Colors.danger)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.calendar.local.editor.location")
                    field("hub.calendar.local.editor.location", placeholder: "hub.calendar.local.editor.optional", text: $form.location, .location)
                }
                GridRow {
                    PickyHubMeetingEditorLabel(key: "hub.calendar.local.editor.notes")
                    PickyHubTextArea(text: $form.notes, placeholder: L10n.t("hub.calendar.local.editor.optional"), lines: 3...8,
                                     accessibilityLabel: L10n.t("hub.calendar.local.editor.notes"))
                }
            }
            .disabled(isSaving)
            if let failure { PickyHubInlineStatus(tone: .error, message: failure) }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                PickyHubButton(title: "hub.meetings.editor.save", role: .primary, isBusy: isSaving, isEnabled: form.draft() != nil,
                               keyboardShortcut: .defaultAction, action: submit)
            }
        }
        .padding(PickyHubTheme.Spacing.group)
        .pickyHubModalInitialFocus($focus, .title)
    }

    private func field(_ label: PickyL10nKey, placeholder: PickyL10nKey, text: Binding<String>, _ field: Field) -> some View {
        TextField("", text: text, prompt: Text(verbatim: placeholder.resolved).foregroundColor(PickyHubTheme.Colors.textTertiary))
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($focus, equals: field)
            .onSubmit(submit)
            .accessibilityLabel(label.resolved)
            .pickyHubInputChrome(isFocused: focus == field)
    }

    private func submit() {
        guard !isSaving, let draft = form.draft() else { return }
        isSaving = true
        failure = nil
        Task { @MainActor in
            do {
                try await save(draft)
                onSaved(draft)
            } catch {
                failure = PickyLocalCalendarError.message(for: error)
            }
            isSaving = false
        }
    }
}

/// A day button and, for a timed event, a time button, as the meeting time editor draws them.
private struct PickyHubCalendarMomentPicker: View {
    let label: PickyL10nKey
    let date: Date
    let showsTime: Bool
    var isInvalid = false
    let onPick: (Date) -> Void
    @State private var isPickingDay = false
    @State private var isPickingTime = false

    private typealias Words = PickyHubMeetingsPresentation.TimeText

    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Button { isPickingDay = true } label: {
                PickyHubMeetingPickerFace(symbol: "calendar", text: Words.dayText(date), indicator: "chevron.down", isOpen: isPickingDay, isInvalid: isInvalid)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("hub.calendar.local.editor.day", label.resolved))
            .accessibilityValue(Words.dayText(date))
            .pickyInstantPopover(isPresented: $isPickingDay, arrowEdge: .bottom) {
                DatePicker("", selection: Binding(get: { date }, set: { day in
                    onPick(Words.sameTime(as: date, on: day))
                    isPickingDay = false
                }), displayedComponents: [.date])
                    .labelsHidden()
                    .datePickerStyle(.graphical)
                    .padding(DS.Spacing.space2)
            }
            if showsTime {
                Button { isPickingTime = true } label: {
                    PickyHubMeetingPickerFace(symbol: nil, text: Words.timeText(date), indicator: "chevron.up.chevron.down", isOpen: isPickingTime, isInvalid: isInvalid)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.t("hub.calendar.local.editor.time", label.resolved))
                .accessibilityValue(Words.timeText(date))
                .pickyInstantPopover(isPresented: $isPickingTime, arrowEdge: .bottom) {
                    PickyHubMeetingTimeChoiceList(
                        choices: PickyLocalCalendarEventForm.timeChoices(on: date).map { .init(id: $0.timeIntervalSinceReferenceDate, title: Words.timeText($0), isSelected: $0 == date) }
                    ) { picked in
                        onPick(Date(timeIntervalSinceReferenceDate: picked))
                        isPickingTime = false
                    }
                }
            }
        }
    }
}
