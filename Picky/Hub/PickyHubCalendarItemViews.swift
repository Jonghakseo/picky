import SwiftUI

/// What the calendar's meeting and event popovers can do. The page owns the stores and the navigator; the calendar only asks.
struct PickyCalendarItemActions {
    var startRecording: (PickyCalendarItem) -> Void = { _ in }
    var setAutoRecord: (PickyMeetingSummary, Bool) -> Void = { _, _ in }
    var planMeeting: (PickyCalendarEvent) -> Void = { _ in }
    var openMeeting: (PickyMeetingSummary) -> Void = { _ in }
    var openInboxItem: (String) -> Void = { _ in }
    /// Opens the editor of an event kept in Picky, and asks before deleting one.
    var editLocalEvent: (PickyLocalCalendarEvent) -> Void = { _ in }
    var deleteLocalEvent: (PickyLocalCalendarEvent) -> Void = { _ in }
    /// Links a recorded meeting to the Google event it belongs to, after the user picked that event.
    var linkMeeting: (PickyMeetingSummary, PickyCalendarEvent) -> Void = { _, _ in }
    /// Stops planning the item's recurring event as a meeting, after asking: series ref and the event's title.
    var excludeSeries: (PickyCalendarItem, String, String) -> Void = { _, _, _ in }
    /// Plans every occurrence of an excluded recurring event as a meeting again.
    var includeSeries: (PickyCalendarEvent) -> Void = { _ in }
    /// The meeting being recorded now. The Host records one at a time, so a popover that starts another recording says what happens to it.
    var recording: PickyMeetingSummary?
    /// Item ids with a request in flight.
    var busy: Set<String> = []
    /// The last failure of a request, by item id.
    var failures: [String: String] = [:]
}

/// One meeting or event in a week cell or the compact list, in the job chips' shape with a bar for meetings.
struct PickyHubCalendarItemChip: View {
    let item: PickyCalendarItem
    /// The day whose list the chip is in: it then says the item's time on that day.
    var day: Date?
    var nameLines = 2
    let open: () -> Void
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        Button(action: open) {
            HStack(spacing: 0) {
                if let bar { Rectangle().fill(bar).frame(width: 3) }
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    let time = PickyCalendarItems.listTime(item, on: day ?? item.start, allDay: L10n.t("hub.calendar.allDay"))
                    if let time {
                        HStack(spacing: DS.Spacing.space1) {
                            PickyHubCalendarItemMark(item: item)
                            Text(verbatim: time).monospacedDigit().lineLimit(1).fixedSize()
                        }
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    }
                    HStack(spacing: DS.Spacing.space1) {
                        // A day the item fills has no time to say; the mark goes with the title.
                        if time == nil { PickyHubCalendarItemMark(item: item) }
                        Text(verbatim: displayTitle)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                            .foregroundColor(item.isMeeting || item.isLocal ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                            .lineLimit(nameLines)
                    }
                    if let meta = PickyCalendarItems.meta(item) {
                        Text(verbatim: meta)
                            .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(DS.Spacing.space1)
            }
        }
        .buttonStyle(PickyHubCalendarItemButtonStyle(fill: fill))
        .help(displayTitle)
        .accessibilityLabel(PickyHubCalendarItemChip.accessibilityText(item))
    }

    private var displayTitle: String { item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title }

    private var bar: Color? {
        switch item.kind {
        case .plannedMeeting: PickyHubTheme.Colors.action.opacity(0.45)
        case .meeting: PickyHubTheme.Colors.action
        case .event: nil
        case .localEvent: PickyHubTheme.Colors.textTertiary
        }
    }

    private var fill: Color {
        switch item.kind {
        case .meeting: PickyHubTheme.Colors.actionTint
        case .event: PickyHubTheme.Colors.canvas
        case .localEvent: PickyHubTheme.Colors.navHighlight
        case .plannedMeeting: PickyHubTheme.Colors.surface
        }
    }

    static func accessibilityText(_ item: PickyCalendarItem) -> String {
        let kind = switch item.kind {
        case .plannedMeeting: L10n.t("hub.calendar.legend.upcoming")
        case .meeting: L10n.t("hub.calendar.legend.recorded")
        case .event: L10n.t("hub.calendar.legend.event")
        case .localEvent: L10n.t("hub.calendar.legend.localEvent")
        }
        let when = item.allDay
            ? item.start.formatted(Date.FormatStyle(date: .complete, time: .omitted).locale(LocaleManager.nonisolatedEffectiveLocale))
            : item.start.formatted(Date.FormatStyle(date: .complete, time: .shortened).locale(LocaleManager.nonisolatedEffectiveLocale))
        let title = item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title
        return [title, when, kind, PickyCalendarItems.meta(item)].compactMap { $0 }.joined(separator: ", ")
    }
}

/// The small mark before an item's time: a calendar for an upcoming meeting, a waveform for a recorded one, a dot for a Google event, a
/// square for one kept in Picky.
struct PickyHubCalendarItemMark: View {
    let item: PickyCalendarItem

    var body: some View {
        let symbol = PickyCalendarItems.symbol(item)
        Image(systemName: symbol)
            .pickyFont(size: symbol.hasPrefix("circle") || item.isLocal ? 6 : PickyHubTheme.Typography.caption - 1, weight: .medium)
            .foregroundColor(color)
            .accessibilityHidden(true)
    }

    private var color: Color {
        switch item.kind {
        case .meeting(let meeting) where meeting.status == .recording || meeting.status == .paused: PickyHubTheme.Colors.danger
        case .meeting(let meeting) where meeting.source == .imported: PickyHubTheme.Colors.success
        case .plannedMeeting, .meeting: PickyHubTheme.Colors.action
        case .event: PickyHubTheme.Colors.textTertiary
        case .localEvent: PickyHubTheme.Colors.textSecondary
        }
    }
}

/// One line in a month cell.
struct PickyHubCalendarItemLine: View {
    let item: PickyCalendarItem
    /// A month cell is too narrow for the time and the title; the title wins.
    var showsTime = true
    /// Month cells use a size smaller type and tighter spacing so the title still has room beside the time.
    var compact = false
    /// The day the line is on, when the item may have begun on an earlier one.
    var day: Date?
    let open: () -> Void
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        Button(action: open) {
            HStack(spacing: compact ? 3 : DS.Spacing.space1) {
                PickyHubCalendarItemMark(item: item)
                if showsTime, let time = PickyCalendarItems.lineTime(item, on: day ?? item.start, short: compact) {
                    // The time is never cut or wrapped; the title gives way.
                    Text(verbatim: time)
                        .monospacedDigit()
                        .lineLimit(1)
                        .fixedSize()
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
                Text(verbatim: item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title)
                    .strikethrough(item.response == .declined)
                    .foregroundColor(item.isMeeting || item.isLocal ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .opacity(item.response == .declined ? 0.5 : 1)
            .pickyFont(size: compact ? PickyHubTheme.Typography.caption - 1.5 : PickyHubTheme.Typography.caption, weight: .regular)
            .padding(.horizontal, compact ? 2 : DS.Spacing.space1)
            .frame(minHeight: (compact ? 17 : 20) * fontScale)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .help(item.title)
        .accessibilityLabel(PickyHubCalendarItemChip.accessibilityText(item))
    }
}

private struct PickyHubCalendarItemButtonStyle: ButtonStyle {
    let fill: Color
    @State private var isHovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .background(isHovering || configuration.isPressed ? PickyHubTheme.Colors.navHighlight : fill)
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.compact))
            .overlay {
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact)
                    .stroke(PickyHubTheme.Colors.border, lineWidth: 1)
            }
            // One hit shape for the chip. The Hub window (full-size content) adds every hit shape to its drag region on
            // each scroll frame, and a single rounded rectangle is the cheapest (docs/perf-profiling.md, 2026-11).
            .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.compact))
            .onHover { isHovering = $0 }
    }
}

/// The popover of a meeting or an event: when, who, where, and what can be done with it from here.
struct PickyHubCalendarItemDetail: View {
    let item: PickyCalendarItem
    let now: Date
    let actions: PickyCalendarItemActions
    /// Events this recording may belong to, or recordings this event may have (`PickyCalendarTimeline.linkCandidates`).
    var linkCandidates: [PickyCalendarItem] = []
    /// `nil` fills the side panel; the popover keeps a fixed width.
    var width: CGFloat? = 360
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            recordingCallout
            Text(verbatim: whenText)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            Text(verbatim: item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title)
                .textSelection(.enabled)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            if seriesRef != nil { metaRow("repeat", L10n.t("hub.meetings.series.repeats")) }
            if !guests.isEmpty { metaRow("person.2", guests) }
            if let response = item.response {
                metaLabel(response == .accepted ? "checkmark.circle" : "questionmark.circle",
                          L10n.t("hub.calendar.response", PickyCalendarResponseText.short(response)),
                          color: response.warrantsCaution ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.textSecondary)
            }
            if let source { metaRow(item.isLocal ? "internaldrive" : "calendar", source) }
            if let location = item.location, !location.isEmpty { metaRow("mappin", location) }
            if let link = conferenceURL {
                Button { openURL(link) } label: {
                    metaLabel("video", link.host() ?? link.absoluteString, color: PickyHubTheme.Colors.action)
                }
                .buttonStyle(.borderless)
                .help(link.absoluteString)
            }
            switch item.kind {
            case .plannedMeeting(let meeting): planned(meeting)
            case .meeting(let meeting): recorded(meeting)
            case .event(let event): plainEvent(event)
            case .localEvent(let event): localEvent(event)
            }
            linkSuggestions
            if let failure = actions.failures[item.id] {
                PickyHubInlineStatus(tone: .error, message: failure)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(width: width)
        .frame(maxWidth: width ?? .infinity, alignment: .leading)
    }

    /// A recording and an event at the same time are shown twice until they are linked. Picky only offers the link.
    @ViewBuilder private var linkSuggestions: some View {
        // The recording in progress that overlaps an event has its own place at the top of the popover (`recordingCallout`).
        let listed = linkCandidates.filter { candidate in
            guard case .linkToRecording(let recording) = recordChoice else { return true }
            return candidate.meeting?.id != recording.id
        }
        let pairs: [(meeting: PickyMeetingSummary, event: PickyCalendarEvent, other: PickyCalendarItem)] = listed.prefix(2).compactMap { other in
            switch (item.kind, other.kind) {
            case (.meeting(let meeting), .event(let event)): (meeting, event, other)
            case (.event(let event), .meeting(let meeting)): (meeting, event, other)
            default: nil
            }
        }
        if !pairs.isEmpty {
            divider
            Text(item.isMeeting ? "hub.calendar.link.eventsTitle" : "hub.calendar.link.recordingsTitle")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            ForEach(pairs, id: \.other.id) { pair in
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(verbatim: (pair.other.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : pair.other.title) + " · "
                         + PickyCalendarItems.timeText(pair.other, range: true, allDay: L10n.t("hub.calendar.allDay")))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    PickyHubButton(title: item.isMeeting ? "hub.calendar.link.toEvent" : "hub.calendar.link.toRecording", role: .secondary,
                                   systemImage: "link", isBusy: actions.busy.contains(item.id)) { actions.linkMeeting(pair.meeting, pair.event) }
                        .fixedSize()
                }
            }
            Text("hub.calendar.link.hint")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Kinds

    @ViewBuilder private func planned(_ meeting: PickyMeetingSummary) -> some View {
        divider
        // One switch before the record window, "start recording" inside it, neither once it is over (the meetings page asks the same rule).
        if PickyHubMeetingsPresentation.plannedRecordControl(meeting, now: now) == .autoRecordSwitch {
            HStack {
                Text("hub.meetings.autoRecord")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Toggle("hub.meetings.autoRecord", isOn: Binding(get: { meeting.autoRecord == true }, set: { actions.setAutoRecord(meeting, $0) }))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .controlSize(.mini)
                    .disabled(actions.busy.contains(item.id))
            }
        }
        buttons {
            if recordChoice.startsRecording { recordButton }
            if let briefing = meeting.briefingItemId {
                PickyHubButton(title: "hub.calendar.item.openBriefing", role: recordChoice.startsRecording ? .secondary : .primary, systemImage: "envelope") {
                    actions.openInboxItem(briefing)
                }
                .fixedSize()
            }
        }
        switchNote
        HStack(spacing: PickyHubTheme.Spacing.field) {
            openMeetingLink(meeting)
            // One occurrence the user planned out of an excluded series has nothing left to exclude.
            if let seriesRef, item.googleEvent?.seriesExcluded != true {
                Button { actions.excludeSeries(item, seriesRef, meeting.event?.title ?? meeting.title) } label: {
                    Text("hub.meetings.series.exclude")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                }
                .buttonStyle(.borderless)
                .disabled(actions.busy.contains(item.id))
            }
        }
    }

    @ViewBuilder private func recorded(_ meeting: PickyMeetingSummary) -> some View {
        let recording = meeting.status == .recording || meeting.status == .paused
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: recording ? "mic.fill" : "checklist")
                .foregroundColor(recording ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.action).accessibilityHidden(true)
            // While it records there are no to-dos yet; say what it is doing instead.
            Text(verbatim: recording ? L10n.t("hub.meetings.status.recording") : PickyCalendarItems.actionsText(meeting.actionCounts))
        }
        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
        .foregroundColor(PickyHubTheme.Colors.textSecondary)
        buttons {
            PickyHubButton(title: "hub.calendar.item.openMeeting", systemImage: "arrow.up.right") { actions.openMeeting(meeting) }
                .fixedSize()
        }
    }

    /// An occurrence of a recurring event the user took out of meeting mode: why it is not a meeting, and the way back.
    @ViewBuilder private func excludedEvent(_ event: PickyCalendarEvent) -> some View {
        divider
        Text("hub.meetings.series.excluded.note")
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) { excludedButtons(event) }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) { excludedButtons(event) }
        }
        .padding(.top, DS.Spacing.space1)
        switchNote
    }

    @ViewBuilder private func excludedButtons(_ event: PickyCalendarEvent) -> some View {
        PickyHubButton(title: "hub.meetings.series.include", systemImage: "repeat", isBusy: actions.busy.contains(item.id)) { actions.includeSeries(event) }
            .fixedSize()
        // Under way: it can only be recorded, as with any event.
        if recordChoice.startsRecording {
            PickyHubButton(title: "hub.meetings.startRecording", role: .secondary, systemImage: "mic", isEnabled: !actions.busy.contains(item.id)) { actions.startRecording(item) }
                .fixedSize()
        } else if canPlan {
            PickyHubButton(title: "hub.meetings.series.planOnce", role: .secondary, systemImage: "waveform", isEnabled: !actions.busy.contains(item.id)) { actions.planMeeting(event) }
                .fixedSize()
        }
    }

    @ViewBuilder private func plainEvent(_ event: PickyCalendarEvent) -> some View {
        if event.seriesExcluded == true, !isLinkingToRecording {
            excludedEvent(event)
        } else if case .linkToRecording(let recording) = recordChoice {
            // Another meeting is recording at this event's time: "start recording" could only fail or cut it short.
            buttons {
                PickyHubButton(title: "hub.calendar.link.toRecording", systemImage: "link", isBusy: actions.busy.contains("meeting:\(recording.id)")) {
                    actions.linkMeeting(recording, event)
                }
                .fixedSize()
            }
            Text("hub.calendar.link.hint")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        } else if recordChoice.startsRecording || canPlan {
            // The hint explains planning; an event already under way can only be recorded.
            if canPlan {
                Text("hub.calendar.event.hint")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            buttons {
                if recordChoice.startsRecording { recordButton }
                if canPlan {
                    PickyHubButton(title: "hub.calendar.event.plan", role: recordChoice.startsRecording ? .secondary : .primary, systemImage: "waveform",
                                   isBusy: actions.busy.contains(item.id)) { actions.planMeeting(event) }
                        .fixedSize()
                }
            }
            switchNote
        }
    }

    /// An event kept in Picky: its note and what the user can do with it. It has nothing to do with meetings.
    @ViewBuilder private func localEvent(_ event: PickyLocalCalendarEvent) -> some View {
        if let notes = event.notes, !notes.isEmpty {
            Text(verbatim: notes)
                .textSelection(.enabled)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, DS.Spacing.space1)
        }
        let isBusy = actions.busy.contains(item.id)
        buttons {
            PickyHubButton(title: "hub.calendar.local.edit", role: .secondary, systemImage: "pencil", isEnabled: !isBusy) { actions.editLocalEvent(event) }
                .fixedSize()
            PickyHubButton(title: "hub.calendar.local.delete", role: .secondary, systemImage: "trash", isBusy: isBusy) { actions.deleteLocalEvent(event) }
                .fixedSize()
        }
    }

    // MARK: Parts

    /// The top of the popover when the meeting being recorded overlaps this event: which recording it is.
    @ViewBuilder private var recordingCallout: some View {
        if case .linkToRecording(let recording) = recordChoice {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                Image(systemName: "mic.fill").frame(width: 14).foregroundColor(PickyHubTheme.Colors.danger).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text("hub.calendar.link.recordingNow")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    Text(verbatim: recording.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : recording.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(DS.Spacing.space2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact).fill(PickyHubTheme.Colors.surface))
            .accessibilityElement(children: .combine)
        }
    }

    /// Under "start recording" while another meeting is recording: that one ends and its notes start.
    @ViewBuilder private var switchNote: some View {
        if case .recordAndSwitch(let recording) = recordChoice {
            Text(verbatim: L10n.t("hub.calendar.event.switchRecording.detail", recording.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : recording.title))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var recordButton: some View {
        PickyHubButton(title: "hub.meetings.startRecording", systemImage: "mic", isBusy: actions.busy.contains(item.id)) {
            actions.startRecording(item)
        }
        .fixedSize()
    }

    private func openMeetingLink(_ meeting: PickyMeetingSummary) -> some View {
        Button { actions.openMeeting(meeting) } label: {
            Text("hub.calendar.item.openMeeting")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.action)
        }
        .buttonStyle(.borderless)
    }

    private func buttons<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) { content() }
            .padding(.top, DS.Spacing.space1)
    }

    private var divider: some View {
        Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1).padding(.vertical, DS.Spacing.space1)
    }

    private func metaRow(_ symbol: String, _ text: String) -> some View {
        metaLabel(symbol, text, color: PickyHubTheme.Colors.textSecondary).textSelection(.enabled)
    }

    private func metaLabel(_ symbol: String, _ text: String, color: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
            Image(systemName: symbol).frame(width: 14).foregroundColor(PickyHubTheme.Colors.textTertiary).accessibilityHidden(true)
            Text(verbatim: text).foregroundColor(color).fixedSize(horizontal: false, vertical: true)
        }
        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
    }

    // MARK: Values

    private var recordPhase: PickyMeetingRecordWindow.Phase {
        PickyMeetingRecordWindow.phase(start: item.start, end: item.end, allDay: item.allDay, now: now)
    }

    private var recordChoice: PickyCalendarRecordChoice {
        PickyCalendarRecordChoice.choose(for: item, recording: actions.recording, candidates: linkCandidates, canRecordNow: recordPhase == .open)
    }

    private var canPlan: Bool { !item.allDay && item.start > now }

    /// The recurring event the item is an occurrence of, from the calendar or from the meeting's own event.
    private var seriesRef: String? { item.googleEvent?.seriesRef ?? item.meeting?.event?.seriesRef }

    private var isLinkingToRecording: Bool {
        if case .linkToRecording = recordChoice { return true }
        return false
    }

    private var guests: String {
        let names: [String]
        if let meeting = item.meeting, case let attendees = meeting.people, !attendees.isEmpty {
            names = attendees.map(\.name)
        } else {
            names = item.googleEvent?.guests.map(\.name) ?? []
        }
        guard !names.isEmpty else { return "" }
        let readable = names.map { PickyCalendarItems.guestName($0) }
        let shown = readable.prefix(4).joined(separator: ", ")
        return readable.count > 4 ? L10n.t("hub.calendar.item.guestsMore", shown, Int64(readable.count - 4)) : shown
    }

    private var conferenceURL: URL? {
        guard let text = item.googleEvent?.conferenceUrl, let url = URL(string: text), url.scheme == "https" else { return nil }
        return url
    }

    /// Where a plain event is kept. A meeting has its own page and says nothing here.
    private var source: String? {
        switch item.kind {
        case .localEvent: L10n.t("hub.calendar.source.local")
        case .event(let event): event.ref.hasPrefix("google:") ? L10n.t("hub.calendar.source.google") : nil
        case .plannedMeeting, .meeting: nil
        }
    }

    private var whenText: String {
        let locale = LocaleManager.nonisolatedEffectiveLocale
        func dayText(_ date: Date) -> String { date.formatted(.dateTime.month().day().weekday(.abbreviated).locale(locale)) }
        let day = dayText(item.start)
        // The day the event ends on when it is another one; an all-day event's end is the start of the day after its last.
        let lastDay = item.end.map { $0 > item.start ? $0.addingTimeInterval(-1) : $0 }.flatMap { Calendar.current.isDate($0, inSameDayAs: item.start) ? nil : $0 }
        if item.allDay { return ([day] + (lastDay.map { [dayText($0)] } ?? [])).joined(separator: " – ") + " · " + L10n.t("hub.calendar.allDay") }
        if lastDay != nil, let end = item.end, !item.isMeeting {
            return day + " " + PickyCalendarItems.clock(item.start) + " – " + dayText(end) + " " + PickyCalendarItems.clock(end)
        }
        var text = day + " " + PickyCalendarItems.timeText(item, range: true, allDay: "")
        if case .meeting(let meeting) = item.kind, let duration = meeting.durationMs, duration >= 60_000 {
            text += " · " + L10n.t("hub.calendar.item.recordedMinutes", Int64(duration / 60_000))
        }
        return text
    }
}
