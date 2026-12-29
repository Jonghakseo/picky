import AppKit
import SwiftUI

/// Day, week and month. Scheduled jobs are not a view of their own: they sit in a lane under the week grid, in a list beside the
/// day strip, and as failure marks on the month.
enum PickyCronCalendarMode: Hashable, CaseIterable {
    case day, week, month
}

/// Whether the shown period's Google events could be read: still loading, listed, not connected, or failed to read.
enum PickyCalendarGoogleStatus: Equatable {
    case loading
    case listed
    case notConnected
    case failed
}

/// What a static render (the Hub guides) opens on, the way a click would: a meeting or event by its item id, or one run of a job.
enum PickyHubCalendarInitialSelection {
    case item(String)
    case occurrence(PickyCronCalendarOccurrence)
}

/// One request to show a day. Each has its own id, so asking for the same day again goes there again.
struct PickyHubCalendarReveal: Equatable {
    let id = UUID()
    let day: Date
}

struct PickyHubCronCalendarView: View {
    let jobs: [PickyCronJobPresentation]
    let now: Date
    let items: [PickyCalendarItem]
    let itemActions: PickyCalendarItemActions
    let googleStatus: PickyCalendarGoogleStatus?
    let connectGoogle: () -> Void
    let retryGoogle: () -> Void
    let readPrompt: (PickyCronCalendarOccurrence) -> PickyCronInstructions
    let loadedHistoryInterval: DateInterval?
    let onVisibleIntervalChange: (DateInterval) -> Void
    let recovery: PickyCronJobRecoveryActions?
    /// A day to go to, unless it is shown already: the day of an event the user just added.
    let reveal: PickyHubCalendarReveal?
    /// While a Hub dialog is up, the arrow keys and esc belong to it.
    let keyboardSuspended: () -> Bool
    @StateObject private var data: PickyCronCalendarData
    @State private var anchor: Date
    @State private var mode: PickyCronCalendarMode
    @State private var scrollHour: Int?
    @State private var needsEventFocus = false
    @State private var selection: PickyCronCalendarOccurrence?
    @State private var selectedDay: Date?
    @State private var selectedEventIDs: Set<String>?
    @State private var prompt = PickyCronInstructions(result: .missing)
    @State private var selectedItemID: String?
    /// The Google event the selected item shows: a planned meeting made from an event replaces it under a new id.
    @State private var selectedItemRef: String?
    /// The user's choice for the jobs lane. `nil` follows the period: open while something failed, folded otherwise.
    @State private var laneChoice: Bool?
    @State private var cardWidth: CGFloat = 0
    @State private var mainHeight: CGFloat = 0
    @Environment(\.pickyAppFontScale) private var fontScale

    init(jobs: [PickyCronJobPresentation], now: Date = Date(), mode: PickyCronCalendarMode = .week,
         items: [PickyCalendarItem] = [],
         itemActions: PickyCalendarItemActions = .init(),
         googleStatus: PickyCalendarGoogleStatus? = nil,
         connectGoogle: @escaping () -> Void = {},
         retryGoogle: @escaping () -> Void = {},
         readPrompt: @escaping (PickyCronCalendarOccurrence) -> PickyCronInstructions = { _ in .init(result: .missing) },
         loadedHistoryInterval: DateInterval? = nil,
         onVisibleIntervalChange: @escaping (DateInterval) -> Void = { _ in },
         recovery: PickyCronJobRecoveryActions? = nil,
         reveal: PickyHubCalendarReveal? = nil,
         keyboardSuspended: @escaping () -> Bool = { false },
         initialSelection: PickyHubCalendarInitialSelection? = nil) {
        self.recovery = recovery
        self.reveal = reveal
        self.keyboardSuspended = keyboardSuspended
        self.jobs = jobs
        self.now = now
        self.items = items
        self.itemActions = itemActions
        self.googleStatus = googleStatus
        self.connectGoogle = connectGoogle
        self.retryGoogle = retryGoogle
        self.readPrompt = readPrompt
        self.loadedHistoryInterval = loadedHistoryInterval
        self.onVisibleIntervalChange = onVisibleIntervalChange
        _anchor = State(initialValue: now)
        _mode = State(initialValue: mode)
        switch initialSelection {
        case .item(let id):
            if let item = items.first(where: { $0.id == id }) {
                _selectedItemID = State(initialValue: item.id)
                _selectedItemRef = State(initialValue: item.googleEvent?.ref ?? item.meeting?.event?.ref)
            }
        case .occurrence(let occurrence):
            _selection = State(initialValue: occurrence)
            _prompt = State(initialValue: readPrompt(occurrence))
        case nil:
            break
        }
        let calendar = Self.calendar
        let days = Self.days(mode: mode, anchor: now, calendar: calendar)
        _data = StateObject(wrappedValue: PickyCronCalendarData(Self.input(jobs: jobs, mode: mode, days: days, now: now, calendar: calendar)))
        // The target must exist before the first scroll layout; an onChange-only
        // target is overwritten by the scroll view's initial position update.
        _scrollHour = State(initialValue: Self.scrollHour(items: items, now: now, calendar: calendar))
    }

    private static var calendar: Calendar {
        var value = Calendar.current
        value.firstWeekday = 2
        return value
    }
    private var calendar: Calendar { Self.calendar }

    /// The days the mode shows around `anchor`: the day, its week, or the whole weeks that hold its month.
    static func days(mode: PickyCronCalendarMode, anchor: Date, calendar: Calendar) -> [Date] {
        let first: Date, end: Date
        switch mode {
        case .day:
            return [calendar.startOfDay(for: anchor)]
        case .week:
            let week = calendar.dateInterval(of: .weekOfYear, for: anchor)!
            first = week.start
            end = week.end
        case .month:
            let month = calendar.dateInterval(of: .month, for: anchor)!
            first = calendar.dateInterval(of: .weekOfYear, for: month.start)!.start
            end = calendar.dateInterval(of: .weekOfYear, for: month.end.addingTimeInterval(-1))!.end
        }
        return (0..<(calendar.dateComponents([.day], from: first, to: end).day ?? 7))
            .compactMap { calendar.date(byAdding: .day, value: $0, to: first) }
    }

    /// Every job with an occurrence in the period is shown: the filters are gone, and a past week keeps its finished one-time jobs.
    static func input(jobs: [PickyCronJobPresentation], mode: PickyCronCalendarMode, days: [Date], now: Date, calendar: Calendar) -> PickyCronCalendarInput {
        let interval = DateInterval(start: days.first!, end: calendar.date(byAdding: .day, value: 1, to: days.last!)!)
        return PickyCronCalendarInput(jobs: jobs, interval: interval, now: now, showsFinished: true, calendar: calendar,
                                      laneDays: mode == .month ? [] : days, occurrenceLimit: mode == .month ? 500 : 5_000)
    }

    private var days: [Date] { Self.days(mode: mode, anchor: anchor, calendar: calendar) }
    private var visibleInterval: DateInterval {
        .init(start: days.first!, end: calendar.date(byAdding: .day, value: 1, to: days.last!)!)
    }
    private var input: PickyCronCalendarInput { Self.input(jobs: jobs, mode: mode, days: days, now: now, calendar: calendar) }
    /// The detail opens beside the grid when there is room for both; a narrow Hub keeps the popover.
    private var usesPanel: Bool { cardWidth >= 760 * fontScale }
    private var panelWidth: CGFloat { 300 * fontScale }
    private var hasSelection: Bool { selection != nil || selectedDay != nil || selectedItemID != nil }

    var body: some View {
        let result = data.layout.result
        let dayItems = PickyCalendarDayItems(items: items, days: days, calendar: calendar)
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(spacing: 0) {
                toolbar
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
                connectSentence
                HStack(alignment: .top, spacing: 0) {
                    mainContent(dayItems)
                        .frame(maxWidth: .infinity)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { mainHeight = $0 }
                    if usesPanel, hasSelection {
                        panel.frame(width: panelWidth, height: max(mainHeight, 240 * fontScale))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card))
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { cardWidth = $0 }
            if jobs.contains(where: \.historyTruncated) {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.historyTruncated"))
            }
            if result.truncated, mode != .month {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.truncated"))
            }
            if !result.unsupportedJobIDs.isEmpty {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.unsupportedRules"))
            }
            inactiveJobs
        }
        .onChange(of: input) { _, value in data.update(value) }
        .onChange(of: reveal) { _, reveal in
            if let day = reveal?.day, !visibleInterval.contains(day) { anchor = day }
        }
        .onChange(of: visibleInterval, initial: true) { _, range in
            data.update(input)
            laneChoice = nil
            needsEventFocus = items.isEmpty
            onVisibleIntervalChange(range)
            focusSchedule()
        }
        .pickyInstantPopover(isPresented: Binding(
            get: { !usesPanel && hasSelection },
            set: { if !$0 { closeSelection() } }
        ), presentationIdentity: {
            if let selectedItemID { return AnyHashable(selectedItemRef ?? selectedItemID) }
            if let selection { return AnyHashable(selection.id) }
            return selectedDay.map(AnyHashable.init)
        }, pointsAtClick: true) {
            selectionContent(inPanel: false)
        }
        .onChange(of: items) { _, _ in
            if selectedItemID != nil, selectedItem == nil { selectedItemID = nil; selectedItemRef = nil }
            if needsEventFocus, !items.isEmpty {
                focusSchedule()
                needsEventFocus = false
            }
        }
        .onChange(of: loadedHistoryInterval) { _, _ in data.update(input) }
        .onChange(of: jobs) { _, _ in
            data.update(input)
            if let day = selectedDay, listedEvents(day).isEmpty,
               selectedEventIDs != nil || (dayItems.byDay[day] ?? []).isEmpty {
                selectedDay = nil
                selectedEventIDs = nil
            }
            if let selected = selection {
                if data.layout.events.contains(where: { $0.id == selected.id }) || jobs.contains(where: { $0.id == selected.job.id }) {
                    prompt = readPrompt(currentSelection(selected, events: data.layout.events))
                } else {
                    selection = nil
                    prompt = .init(result: .missing)
                }
            }
        }
    }

    // MARK: Content

    @ViewBuilder private func mainContent(_ dayItems: PickyCalendarDayItems) -> some View {
        if cardWidth > 0, cardWidth < 660 * fontScale {
            agenda(dayItems).frame(height: 440 * fontScale)
        } else {
            switch mode {
            case .day:
                let day = calendar.startOfDay(for: anchor)
                PickyHubCalendarDayView(day: day, items: dayItems.byDay[day] ?? [], jobRows: data.layout.lane.rows, now: now,
                                        calendar: calendar, selectedItemID: selectedItemID, open: openItem, openCell: openCell)
            case .week:
                VStack(spacing: 0) {
                    PickyHubCalendarWeekGrid(days: days, items: items, now: now, calendar: calendar, selectedItemID: selectedItemID,
                                             scrollHour: $scrollHour, open: openItem, openDay: openDay)
                    if !data.layout.lane.rows.isEmpty {
                        PickyHubCronCalendarLaneView(lane: data.layout.lane, days: days, now: now, calendar: calendar,
                                                     isExpanded: laneExpanded, open: openCell, openJob: openJob)
                    }
                }
            case .month:
                monthGrid(dayItems)
            }
        }
    }

    private var laneExpanded: Binding<Bool> {
        Binding(get: { laneChoice ?? (data.layout.lane.failureCount > 0) }, set: { laneChoice = $0 })
    }

    @ViewBuilder private func selectionContent(inPanel: Bool) -> some View {
        if let item = selectedItem {
            PickyHubCalendarItemDetail(item: item, now: now, actions: itemActions,
                                       linkCandidates: PickyCalendarTimeline.linkCandidates(for: item, in: items, now: now),
                                       width: inPanel ? nil : 360)
        } else if let selection {
            PickyHubCronOccurrenceDetail(occurrence: currentSelection(selection, events: data.layout.events), prompt: prompt.result,
                                         isHistoricalPrompt: prompt.isHistorical, recovery: popoverRecovery,
                                         width: inPanel ? nil : 560, promptHeight: inPanel ? nil : 320)
        } else if let selectedDay {
            dayList(selectedDay, inPanel: inPanel)
        }
    }

    // MARK: Panel

    private var panel: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer(minLength: 0)
                Button(action: closeSelection) {
                    Image(systemName: "xmark").pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .frame(width: 24 * fontScale, height: 24 * fontScale)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(L10n.t("common.close"))
                .accessibilityLabel(Text("common.close"))
            }
            .padding(.horizontal, PickyHubTheme.Spacing.related)
            .padding(.top, PickyHubTheme.Spacing.related)
            ScrollView {
                selectionContent(inPanel: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, -PickyHubTheme.Spacing.field)
            }
            .defaultScrollAnchor(.top)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            HStack(spacing: DS.Spacing.space1) {
                if canStep {
                    keyCap("↑"); keyCap("↓")
                    Text("hub.calendar.panel.navigate")
                }
                Spacer(minLength: 0)
                keyCap("esc")
                Text("common.close")
            }
            .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .padding(.horizontal, PickyHubTheme.Spacing.field)
            .frame(minHeight: 36 * fontScale)
            .accessibilityHidden(true)
        }
        .background(PickyHubTheme.Colors.surface)
        .overlay(alignment: .leading) { Rectangle().fill(PickyHubTheme.Colors.border).frame(width: 1) }
        // Keys reach the panel without taking keyboard focus: a focusable panel that grabbed focus made the whole Hub show
        // its focus rings at once.
        .background(PickyCalendarPanelKeys(isSuspended: keyboardSuspended) { key in
            switch key {
            case .up: return step(-1)
            case .down: return step(1)
            case .escape: closeSelection(); return true
            }
        })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-detail-panel")
    }

    private func keyCap(_ key: String) -> some View {
        Text(verbatim: key)
            .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, 4)
            .frame(minWidth: 18 * fontScale, minHeight: 18 * fontScale)
            .background(RoundedRectangle(cornerRadius: 4).fill(PickyHubTheme.Colors.navHighlight))
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(PickyHubTheme.Colors.border, lineWidth: 1))
    }

    /// The meetings and events of the period in time order, which ↑ and ↓ step through.
    private var steppableItems: [PickyCalendarItem] {
        items.filter { PickyCalendarItems.contains(visibleInterval, $0) }.sorted { $0.start == $1.start ? $0.id < $1.id : $0.start < $1.start }
    }

    /// The runs of the selected job in the period, which ↑ and ↓ step through.
    private func steppableRuns(of job: PickyCronJobPresentation) -> [PickyCronCalendarOccurrence] {
        data.layout.events.filter { $0.job.id == job.id }.sorted { $0.date < $1.date }
    }

    private var canStep: Bool {
        if selectedItem != nil { return steppableItems.count > 1 }
        if let selection { return steppableRuns(of: selection.job).count > 1 }
        return false
    }

    private func step(_ delta: Int) -> Bool {
        if let item = selectedItem {
            let list = steppableItems
            guard let index = list.firstIndex(where: { $0.id == item.id }), list.indices.contains(index + delta) else { return false }
            openItem(list[index + delta])
            return true
        }
        if let selection {
            let runs = steppableRuns(of: selection.job)
            guard let index = runs.firstIndex(where: { $0.id == selection.id }), runs.indices.contains(index + delta) else { return false }
            select(runs[index + delta])
            return true
        }
        return false
    }

    private func closeSelection() {
        selection = nil
        selectedDay = nil
        selectedEventIDs = nil
        selectedItemID = nil
        selectedItemRef = nil
    }

    // MARK: Toolbar

    private var toolbar: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                periodTitle
                periodControls
                Spacer(minLength: PickyHubTheme.Spacing.related)
                upNext
                connectButton
                modePicker
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    periodTitle
                    periodControls
                    Spacer(minLength: 0)
                    modePicker
                }
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    upNext
                    Spacer(minLength: 0)
                    connectButton
                }
            }
        }
        .padding(PickyHubTheme.Spacing.field)
    }

    private var periodTitle: some View {
        let locale = LocaleManager.nonisolatedEffectiveLocale
        let text: String
        switch mode {
        case .day: text = anchor.formatted(.dateTime.month().day().weekday(.wide).locale(locale))
        case .week:
            let week = calendar.dateInterval(of: .weekOfYear, for: anchor)!
            text = week.start.formatted(.dateTime.month().day().locale(locale)) + " – "
                + week.end.addingTimeInterval(-1).formatted(.dateTime.month().day().locale(locale))
        case .month: text = anchor.formatted(.dateTime.year().month(.wide).locale(locale))
        }
        return Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
            .fixedSize()
    }

    private var periodControls: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Button { move(-1) } label: { Image(systemName: "chevron.left") }.accessibilityLabel(Text("hub.calendar.previous"))
            Button { move(1) } label: { Image(systemName: "chevron.right") }.accessibilityLabel(Text("hub.calendar.next"))
            Button("hub.calendar.today") { anchor = now; focusSchedule() }
        }
        .buttonStyle(.borderless)
        .controlSize(.regular)
    }

    private var modePicker: some View {
        Picker("hub.calendar.view", selection: $mode) {
            Text("hub.calendar.day").tag(PickyCronCalendarMode.day)
            Text("hub.calendar.week").tag(PickyCronCalendarMode.week)
            Text("hub.calendar.month").tag(PickyCronCalendarMode.month)
        }.pickerStyle(.segmented).labelsHidden().fixedSize()
    }

    /// The next meeting or event, or why Google events could not be read. Jobs are left out: one that checks every few minutes would
    /// always be next. Not being connected to Google does not take this place; `connectButton` carries that.
    @ViewBuilder private var upNext: some View {
        TimelineView(.everyMinute) { context in
            switch PickyCalendarToolbar.headline(status: googleStatus, items: items, after: max(now, context.date)) {
            case .failed:
                HStack(spacing: DS.Spacing.space2) {
                    Text("hub.calendar.google.failed").foregroundColor(PickyHubTheme.Colors.textSecondary).lineLimit(1)
                    Button("hub.calendar.google.retry", action: retryGoogle).buttonStyle(.borderless).fixedSize()
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            case .loading:
                ProgressView().controlSize(.mini)
            case .next(let next):
                let locale = LocaleManager.nonisolatedEffectiveLocale
                let when = calendar.isDate(next.start, inSameDayAs: max(now, context.date))
                    ? PickyCalendarItems.clock(next.start)
                    : next.start.formatted(.dateTime.month().day().weekday(.abbreviated).locale(locale)) + " " + PickyCalendarItems.clock(next.start)
                Button { openItem(next) } label: {
                    HStack(spacing: DS.Spacing.space1) {
                        Text("hub.calendar.upNext").fontWeight(.semibold).foregroundColor(PickyHubTheme.Colors.textTertiary).fixedSize()
                        Text(verbatim: when).monospacedDigit().foregroundColor(PickyHubTheme.Colors.textSecondary).lineLimit(1).fixedSize()
                        Text(verbatim: next.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : next.title)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .lineLimit(1).truncationMode(.tail)
                    }
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(next.title)
            case .none:
                EmptyView()
            }
        }
    }

    /// The quiet way to connect Google Calendar, beside the view switch for as long as it is not connected.
    @ViewBuilder private var connectButton: some View {
        if PickyCalendarToolbar.offersConnect(status: googleStatus) {
            Button(action: connectGoogle) {
                HStack(spacing: DS.Spacing.space1) {
                    Image(systemName: "link").accessibilityHidden(true)
                    Text("hub.calendar.google.connect")
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .fixedSize()
        }
    }

    /// With Google not connected and nothing else in the period, one sentence in place of the empty grid's silence.
    @ViewBuilder private var connectSentence: some View {
        if PickyCalendarToolbar.showsConnectSentence(status: googleStatus, hasItems: !items.isEmpty, hasJobRuns: !data.layout.events.isEmpty) {
            Text("hub.calendar.google.connectHint")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, PickyHubTheme.Spacing.field)
                .padding(.vertical, PickyHubTheme.Spacing.related)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
        }
    }

    private func move(_ value: Int) {
        let component: Calendar.Component = switch mode {
        case .day: .day
        case .week: .weekOfYear
        case .month: .month
        }
        anchor = calendar.date(byAdding: component, value: value, to: anchor) ?? anchor
    }

    private func focusSchedule() {
        let visible = items.filter { visibleInterval.contains($0.start) }
        scrollHour = Self.scrollHour(items: visible, now: now, calendar: calendar)
    }

    /// The hour the week opens at: the next meeting or event today, else today's last one, else the period's first one, else 8:00.
    static func scrollHour(items: [PickyCalendarItem], now: Date, calendar: Calendar) -> Int {
        let timed = items.filter { !$0.allDay }.sorted { $0.start < $1.start }
        let today = timed.filter { calendar.isDate($0.start, inSameDayAs: now) }
        guard let target = today.first(where: { $0.displayEnd(now: now) >= now }) ?? today.last ?? timed.first else { return 8 }
        return max(0, calendar.component(.hour, from: target.start) - 1)
    }

    // MARK: Selection

    private var selectedItem: PickyCalendarItem? {
        guard let selectedItemID else { return nil }
        if let item = items.first(where: { $0.id == selectedItemID }) { return item }
        guard let ref = selectedItemRef else { return nil }
        return items.first { $0.googleEvent?.ref == ref || $0.meeting?.event?.ref == ref }
    }

    private func openItem(_ item: PickyCalendarItem) {
        selection = nil
        selectedDay = nil
        selectedItemRef = item.googleEvent?.ref ?? item.meeting?.event?.ref
        selectedItemID = item.id
    }

    private func openEvents(_ day: Date, _ events: [PickyCronCalendarOccurrence]) {
        if events.count == 1, let event = events.first {
            select(event)
        } else {
            selectedItemID = nil
            selection = nil
            selectedEventIDs = Set(events.map(\.id))
            selectedDay = day
        }
    }

    private func openCell(_ row: PickyCronLaneRow, _ day: Date, _ cell: PickyCronLaneCell) {
        if cell.occurrences.isEmpty, let job = row.job {
            openJob(job)
        } else {
            openEvents(day, cell.occurrences)
        }
    }

    private func currentSelection(_ selected: PickyCronCalendarOccurrence, events: [PickyCronCalendarOccurrence]) -> PickyCronCalendarOccurrence {
        if let event = events.first(where: { $0.id == selected.id }) { return event }
        // A job opened from its lane row may have no occurrence in the shown period.
        guard let job = jobs.first(where: { $0.id == selected.job.id }) else { return selected }
        return PickyCronCalendarOccurrence(job: job, date: selected.date, kind: selected.kind, execution: selected.execution)
    }

    /// A job's detail, opened from its lane row or from a day of its failure streak that has no run of its own.
    private func openJob(_ job: PickyCronJobPresentation) {
        if let latest = steppableRuns(of: job).last(where: { $0.kind == .actual && $0.date <= now }) ?? steppableRuns(of: job).first {
            select(latest)
        } else {
            select(PickyCronCalendarOccurrence(job: job, date: job.nextRunAt ?? now, kind: .next))
        }
    }

    /// Every action closes the detail first: the confirmation dialog or the conversation replaces it.
    private var popoverRecovery: PickyCronJobRecoveryActions? {
        recovery.map { actions in
            PickyCronJobRecoveryActions(
                agentName: actions.agentName, states: actions.states,
                ask: { job in selection = nil; actions.ask(job) },
                createFolder: { job in selection = nil; actions.createFolder(job) },
                delete: { job in selection = nil; actions.delete(job) }
            )
        }
    }

    private func select(_ event: PickyCronCalendarOccurrence) {
        selectedItemID = nil
        selectedItemRef = nil
        selectedDay = nil
        prompt = readPrompt(event)
        selection = event
    }

    private func openDay(_ day: Date) {
        selection = nil
        selectedItemID = nil
        selectedEventIDs = nil
        selectedDay = day
    }

    // MARK: Month

    private var monthRowHeight: CGFloat { 100 * fontScale }

    private func monthGrid(_ dayItems: PickyCalendarDayItems) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                ForEach(Array(days.prefix(7)), id: \.self) { day in
                    Text(day, format: .dateTime.weekday(.abbreviated))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, DS.Spacing.space3)
                }
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .frame(height: 32)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
                ForEach(days, id: \.self) { day in monthCell(day, items: dayItems.byDay[day] ?? []) }
            }
        }
    }

    /// Meetings and events only, up to three lines a day in a size smaller type; jobs appear only where something failed.
    private func monthCell(_ day: Date, items: [PickyCalendarItem]) -> some View {
        let isToday = calendar.isDate(day, inSameDayAs: now)
        let inMonth = calendar.isDate(day, equalTo: anchor, toGranularity: .month)
        let failures = data.layout.failuresByDay[day] ?? 0
        // Three lines fit the cell: all of them when there are three or fewer, else two and "+N more".
        let shown = items.count > 3 ? 2 : items.count
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: DS.Spacing.space1) {
                Button { openDay(day) } label: {
                    HStack(spacing: DS.Spacing.space1) {
                        Text(verbatim: String(calendar.component(.day, from: day)))
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: isToday ? .bold : .medium)
                            .monospacedDigit()
                            .foregroundColor(isToday ? PickyHubTheme.Colors.textOnAction
                                             : (inMonth ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textTertiary))
                            .frame(minWidth: 22 * fontScale, minHeight: 22 * fontScale)
                            .background { if isToday { Circle().fill(PickyHubTheme.Colors.action) } }
                        if calendar.component(.day, from: day) == 1 {
                            Text(day, format: .dateTime.month(.abbreviated)).foregroundColor(PickyHubTheme.Colors.textTertiary)
                        }
                    }
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(day.formatted(Date.FormatStyle(date: .complete, time: .omitted).locale(LocaleManager.nonisolatedEffectiveLocale)))
                Spacer(minLength: 0)
                if failures > 0 {
                    Button { openFailures(day) } label: {
                        Label(L10n.t("hub.calendar.lane.failures", Int64(failures)), systemImage: "exclamationmark.triangle.fill")
                            .labelStyle(PickyCalendarCompactLabelStyle(showsTitle: cardWidth >= 760 * fontScale))
                            .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.danger)
                            .padding(.horizontal, DS.Spacing.space1)
                            .frame(minHeight: 18 * fontScale)
                            .background(Capsule().fill(PickyHubTheme.Colors.dangerTint))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help(L10n.t("hub.calendar.lane.failures", Int64(failures)))
                    .accessibilityLabel(L10n.t("hub.calendar.lane.failures", Int64(failures)))
                }
            }
            ForEach(items.prefix(shown)) { item in PickyHubCalendarItemLine(item: item, compact: true, day: day) { openItem(item) } }
            if items.count > shown {
                Button(L10n.t("hub.calendar.moreCount", Int64(items.count - shown))) { openDay(day) }
                    .buttonStyle(.borderless)
                    .pickyFont(size: PickyHubTheme.Typography.caption - 1.5, weight: .medium)
                    .padding(.leading, 2)
                    .frame(minHeight: 17 * fontScale)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 3)
        .padding(.vertical, DS.Spacing.space1)
        .frame(maxWidth: .infinity, minHeight: monthRowHeight, maxHeight: monthRowHeight, alignment: .topLeading)
        .clipped()
        .background(failures > 0 ? PickyHubTheme.Colors.dangerTint.opacity(0.6)
                    : (isToday ? PickyHubTheme.Colors.actionTint : (inMonth ? PickyHubTheme.Colors.canvas : PickyHubTheme.Colors.surface)))
        .overlay { Rectangle().stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 0.5) }
    }

    /// The failed runs of a day; a day of a blocked job's failure streak has no run of its own and opens that job.
    private func openFailures(_ day: Date) {
        let failed = (data.layout.eventsByDay[day] ?? []).filter { PickyCronRunOutcome($0) == .failed }
        if !failed.isEmpty { openEvents(day, failed); return }
        if let job = jobs.first(where: { $0.blocker != nil }) { openJob(job) }
    }

    // MARK: Narrow agenda and day list

    private func eventButton(_ group: PickyCronCalendarGroup) -> some View {
        let event = group.event
        let count = group.count
        return Button {
            if count > 1 { openEvents(calendar.startOfDay(for: event.date), group.occurrences) } else { select(event) }
        } label: {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(spacing: DS.Spacing.space1) {
                    Image(systemName: PickyCronCalendarPresentation.symbol(event)).foregroundColor(eventColor(event))
                    Text(verbatim: PickyCalendarItems.clock(event.date)).monospacedDigit().lineLimit(1).fixedSize()
                }.pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
                    Text(verbatim: event.job.displayName).pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium).lineLimit(2)
                    if count > 1 {
                        Text(L10n.t("hub.calendar.runTimes", Int64(count)))
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .fixedSize()
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(DS.Spacing.space1)
        }
        .buttonStyle(PickyCronCalendarEventButtonStyle(isProjected: event.kind == .projected))
        .help(event.job.displayName + " · " + PickyCronCalendarPresentation.status(event))
        .accessibilityLabel(event.job.displayName + ", " + event.date.formatted(Date.FormatStyle(date: .complete, time: .shortened).locale(LocaleManager.nonisolatedEffectiveLocale)) + ", " + PickyCronCalendarPresentation.status(event))
    }

    private func eventColor(_ event: PickyCronCalendarOccurrence) -> Color {
        if event.kind != .actual, event.job.blocker != nil { return PickyHubTheme.Colors.danger }
        switch PickyCronRunOutcome(event) {
        case .succeeded: return PickyHubTheme.Colors.success
        case .failed: return PickyHubTheme.Colors.danger
        case .delivered: return PickyCronLaneMarks.deliveredColor
        case .executed, nil: return event.kind == .next ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary
        }
    }

    private func agenda(_ dayItems: PickyCalendarDayItems) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                Text("hub.calendar.compactAgenda").foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                ForEach(days, id: \.self) { day in
                    let groups = data.layout.dayGroups[day] ?? []
                    let items = dayItems.byDay[day] ?? []
                    if !groups.isEmpty || !items.isEmpty {
                        Text(day, format: .dateTime.month().day().weekday()).pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        // One list in time order: a 10:00 job comes before an 11:00 meeting.
                        ForEach(PickyCalendarDayEntry.merge(items: items, jobs: groups, date: \.event.date)) { entry in
                            switch entry {
                            case .item(let item): PickyHubCalendarItemChip(item: item, showsRange: true) { openItem(item) }
                            case .job(let group): eventButton(group)
                            }
                        }
                    }
                }
                if data.layout.events.isEmpty, dayItems.byDay.isEmpty {
                    Text(googleStatus == nil ? "hub.calendar.noOccurrences" : "hub.calendar.nothingInPeriod")
                }
            }.padding(PickyHubTheme.Spacing.field)
        }
    }

    private func listedEvents(_ day: Date) -> [PickyCronCalendarOccurrence] {
        (data.layout.eventsByDay[day] ?? []).filter { selectedEventIDs?.contains($0.id) ?? true }
    }

    @ViewBuilder private func dayList(_ day: Date, inPanel: Bool) -> some View {
        let list = LazyVStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(day, format: .dateTime.month().day().weekday()).pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
            // A day opened from its number lists its meetings and events too; one opened from a lane cell lists those runs.
            let dayEntries = selectedEventIDs == nil ? (PickyCalendarDayItems(items: items, days: [day], calendar: calendar).byDay[day] ?? []) : []
            ForEach(PickyCalendarDayEntry.merge(items: dayEntries, jobs: listedEvents(day), date: \.date)) { entry in
                switch entry {
                case .item(let item):
                    Button { openItem(item) } label: {
                        HStack {
                            PickyHubCalendarItemMark(item: item)
                            if let time = item.allDay ? L10n.t("hub.calendar.allDay") : PickyCalendarItems.lineTime(item, on: day) {
                                Text(verbatim: time).monospacedDigit().lineLimit(1).fixedSize()
                            }
                            Text(verbatim: item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title).lineLimit(2)
                                .strikethrough(item.response == .declined)
                        }.frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                    }.buttonStyle(.borderless)
                case .job(let event):
                    Button { select(event) } label: {
                        HStack {
                            Image(systemName: PickyCronLaneMarks.symbol(event: event)).foregroundColor(eventColor(event))
                            Text(verbatim: PickyCalendarItems.clock(event.date)).monospacedDigit().lineLimit(1).fixedSize()
                            Text(verbatim: event.job.displayName).lineLimit(2)
                        }.frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                    }.buttonStyle(.borderless)
                    .accessibilityLabel(event.job.displayName + ", " + PickyCronLaneMarks.status(event))
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        if inPanel {
            list
        } else {
            ScrollView { list }.frame(width: 400, height: 440)
        }
    }

    @ViewBuilder private var inactiveJobs: some View {
        let inactive = jobs.filter { !$0.enabled && $0.status != .completed }
        if !inactive.isEmpty {
            DisclosureGroup("hub.calendar.otherJobs") {
                ForEach(inactive) { job in
                    HStack { Text(verbatim: job.displayName); Spacer(); Text("extensions.cron.jobs.status.disabled") }
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                }
            }
        }
    }
}

/// A month cell's failure mark: the count in words when the cell has room, only the icon when it does not.
private struct PickyCalendarCompactLabelStyle: LabelStyle {
    let showsTitle: Bool
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon
            if showsTitle { configuration.title }
        }
    }
}

private struct PickyCronCalendarEventButtonStyle: ButtonStyle {
    let isProjected: Bool
    @State private var isHovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .background(isHovering || configuration.isPressed ? PickyHubTheme.Colors.navHighlight : PickyHubTheme.Colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.compact))
            .overlay {
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact)
                    .stroke(PickyHubTheme.Colors.border, style: StrokeStyle(lineWidth: 1, dash: isProjected ? [3, 2] : []))
                    .allowsHitTesting(false)
            }
            // One hit shape for the chip. The dashed border of a projected run is kept out of hit testing above.
            .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.compact))
            .onHover { isHovering = $0 }
    }
}

/// The shown meetings and events by day, for the grids: timed ones by start hour, all-day ones on every day they cover.
struct PickyCalendarDayItems {
    let timed: [Date: [Int: [PickyCalendarItem]]]
    let allDay: [Date: [PickyCalendarItem]]
    /// Every item of a day, all-day ones first.
    let byDay: [Date: [PickyCalendarItem]]

    init(items: [PickyCalendarItem], days: [Date], calendar: Calendar) {
        var timed: [Date: [Int: [PickyCalendarItem]]] = [:]
        var allDay: [Date: [PickyCalendarItem]] = [:]
        var byDay: [Date: [PickyCalendarItem]] = [:]
        for item in items {
            for day in PickyCalendarItems.days(of: item, in: days, calendar: calendar) {
                if item.allDay {
                    allDay[day, default: []].append(item)
                } else {
                    timed[day, default: [:]][calendar.component(.hour, from: item.start), default: []].append(item)
                }
                byDay[day, default: []].append(item)
            }
        }
        self.timed = timed
        self.allDay = allDay
        self.byDay = byDay.mapValues { $0.filter(\.allDay) + $0.filter { !$0.allDay } }
    }
}

/// A meeting or event and a job in one day list, in time order (all-day items first).
enum PickyCalendarDayEntry<Job: Identifiable>: Identifiable where Job.ID == String {
    case item(PickyCalendarItem)
    case job(Job)

    var id: String {
        switch self {
        case .item(let item): item.id
        case .job(let job): "job:\(job.id)"
        }
    }

    static func merge(items: [PickyCalendarItem], jobs: [Job], date: KeyPath<Job, Date>) -> [PickyCalendarDayEntry<Job>] {
        let dated: [(Date, Bool, PickyCalendarDayEntry<Job>)] = items.map { ($0.start, $0.allDay, .item($0)) } + jobs.map { ($0[keyPath: date], false, .job($0)) }
        return dated.enumerated().sorted { lhs, rhs in
            if lhs.element.1 != rhs.element.1 { return lhs.element.1 }
            if lhs.element.0 != rhs.element.0 { return lhs.element.0 < rhs.element.0 }
            return lhs.offset < rhs.offset
        }.map(\.element.2)
    }
}

/// ↑, ↓ and esc for the side panel, read from the Hub window's key events while the panel is shown. The panel never becomes the
/// first responder, so the Hub's own focus is left alone; keys typed into a text field, with ⌘/⌥/⌃, or into another window pass on.
private struct PickyCalendarPanelKeys: NSViewRepresentable {
    enum Key { case up, down, escape }
    let isSuspended: () -> Bool
    let handle: (Key) -> Bool

    func makeNSView(context: Context) -> Monitor {
        let view = Monitor()
        view.isSuspended = isSuspended
        view.handle = handle
        return view
    }

    func updateNSView(_ view: Monitor, context: Context) {
        view.isSuspended = isSuspended
        view.handle = handle
    }

    static func dismantleNSView(_ view: Monitor, coordinator: ()) { view.stop() }

    final class Monitor: NSView {
        var isSuspended: () -> Bool = { false }
        var handle: (Key) -> Bool = { _ in false }
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            window == nil ? stop() : start()
        }

        private func start() {
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            guard monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard let self, let window = self.window, event.window === window, window.isKeyWindow,
                      !(window.firstResponder is NSText), !self.isSuspended(),
                      event.modifierFlags.intersection([.command, .option, .control]).isEmpty else { return event }
                let key: Key? = switch event.keyCode {
                case 126: .up
                case 125: .down
                case 53: .escape
                default: nil
                }
                guard let key, self.handle(key) else { return event }
                return nil
            }
        }

        func stop() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        }
    }
}

