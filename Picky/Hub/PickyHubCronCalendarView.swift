import SwiftUI

/// Calendar presentations. The job matrix and month grid share the month period.
enum PickyCronCalendarMode: Hashable, CaseIterable {
    case jobs, month, week
    var showsMonthPeriod: Bool { self != .week }
}

/// Where the calendar's Google events stand, for the line above the grid.
enum PickyCalendarGoogleStatus: Equatable {
    case loading
    case listed
    case notConnected
    case failed
}

/// The Hub calendar: meetings, calendar events, and scheduled jobs. Jobs keep their own projection and filters; meetings and events
/// come in as `items`.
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
    @StateObject private var data: PickyCronCalendarData
    @State private var anchor: Date
    @State private var mode: PickyCronCalendarMode
    @State private var showsRepeating = true
    @State private var showsOnce = true
    @State private var showsHistory = true
    @State private var showsFinished = false
    /// The hour the week timeline was last asked to show. A new request scrolls even to the same hour ("Today" after scrolling away).
    @State private var scrollRequest: PickyCalendarScrollRequest
    @State private var needsEventFocus = false
    @State private var selection: PickyCronCalendarOccurrence?
    @State private var selectedDay: Date?
    @State private var selectedEventIDs: Set<String>?
    @State private var prompt = PickyCronInstructions(result: .missing)
    @State private var selectedItemID: String?
    /// The Google event the selected item shows: a planned meeting made from an event replaces it under a new id.
    @State private var selectedItemRef: String?
    @State private var showsMeetings = true
    @State private var showsEvents = true
    @State private var showsJobs = true
    @Environment(\.pickyAppFontScale) private var fontScale

    init(jobs: [PickyCronJobPresentation], now: Date = Date(), mode: PickyCronCalendarMode = .jobs,
         items: [PickyCalendarItem] = [],
         itemActions: PickyCalendarItemActions = .init(),
         googleStatus: PickyCalendarGoogleStatus? = nil,
         connectGoogle: @escaping () -> Void = {},
         retryGoogle: @escaping () -> Void = {},
         readPrompt: @escaping (PickyCronCalendarOccurrence) -> PickyCronInstructions = { _ in .init(result: .missing) },
         loadedHistoryInterval: DateInterval? = nil,
         onVisibleIntervalChange: @escaping (DateInterval) -> Void = { _ in },
         recovery: PickyCronJobRecoveryActions? = nil) {
        self.recovery = recovery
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
        let showsMonth = mode.showsMonthPeriod
        var calendar = Calendar.current
        calendar.firstWeekday = 2
        let period = calendar.dateInterval(of: showsMonth ? .month : .weekOfYear, for: now)!
        let first = calendar.dateInterval(of: .weekOfYear, for: period.start)!.start
        let end = calendar.dateInterval(of: .weekOfYear, for: period.end.addingTimeInterval(-1))!.end
        let initialInterval = DateInterval(start: first, end: end)
        let initialData = PickyCronCalendarData(.init(
            jobs: jobs, interval: initialInterval, now: now, showsFinished: false, calendar: calendar
        ))
        _data = StateObject(wrappedValue: initialData)
        // The target must exist before the timeline first appears; it scrolls there on appear.
        let initialEvents = initialData.layout.result.occurrences
        _scrollRequest = State(initialValue: .init(hour: Self.scrollHour(occurrences: initialEvents, items: items, now: now, calendar: calendar)))
    }

    private var calendar: Calendar {
        var value = Calendar.current
        value.firstWeekday = 2
        return value
    }
    private var showsMonth: Bool { mode.showsMonthPeriod }
    private var interval: DateInterval { calendar.dateInterval(of: showsMonth ? .month : .weekOfYear, for: anchor)! }
    private var days: [Date] {
        let first = showsMonth ? calendar.dateInterval(of: .weekOfYear, for: interval.start)!.start : interval.start
        let end = showsMonth ? calendar.dateInterval(of: .weekOfYear, for: interval.end.addingTimeInterval(-1))!.end : interval.end
        return (0..<(calendar.dateComponents([.day], from: first, to: end).day ?? 7))
            .compactMap { calendar.date(byAdding: .day, value: $0, to: first) }
    }
    private var visibleInterval: DateInterval {
        .init(start: days.first!, end: calendar.date(byAdding: .day, value: 1, to: days.last!)!)
    }
    private var input: PickyCronCalendarInput {
        .init(jobs: showsJobs ? jobs : [], interval: visibleInterval, now: now, showsRepeating: showsRepeating,
              showsOnce: showsOnce, showsHistory: showsHistory, showsFinished: showsFinished, calendar: calendar)
    }

    var body: some View {
        let result = data.layout.result
        let events = data.layout.events
        let dayItems = PickyCalendarDayItems(items: shownItems, days: days, calendar: calendar)
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if showsJobs, !blockedJobs.isEmpty {
                PickyHubCronAttentionCard(jobs: blockedJobs, recovery: recovery, open: openJob)
            }
            VStack(spacing: 0) {
                toolbar(events)
                summary(events)
                GeometryReader { viewport in
                    if viewport.size.width < 660 * fontScale {
                        agenda(events, dayItems)
                    } else {
                        switch mode {
                        case .jobs:
                            PickyHubCronCalendarJobsView(rows: data.layout.jobRows, days: days, month: anchor,
                                                         now: now, calendar: calendar, open: openEvents, openJob: openJob)
                        case .month: monthGrid(dayItems)
                        case .week: weekGrid(dayItems)
                        }
                    }
                }
                .frame(height: gridHeight(dayItems))
                legend
            }
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            if showsJobs {
                if jobs.contains(where: \.historyTruncated) {
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.historyTruncated"))
                }
                if result.truncated {
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.truncated"))
                }
                if !result.unsupportedJobIDs.isEmpty {
                    PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.calendar.unsupportedRules"))
                }
                inactiveJobs
            }
        }
        .onChange(of: input) { _, value in data.update(value) }
        .onChange(of: visibleInterval, initial: true) { _, range in
            data.update(input)
            needsEventFocus = data.layout.events.isEmpty && shownItems.isEmpty
            onVisibleIntervalChange(range)
            focusSchedule(data.layout.events)
        }
        .pickyInstantPopover(isPresented: Binding(
            get: { selection != nil || selectedDay != nil || selectedItemID != nil },
            set: { if !$0 { selection = nil; selectedDay = nil; selectedItemID = nil; selectedItemRef = nil } }
        ), presentationIdentity: {
            if let selectedItemID { return AnyHashable(selectedItemRef ?? selectedItemID) }
            if let selection { return AnyHashable(selection.id) }
            return selectedDay.map(AnyHashable.init)
        }, pointsAtClick: true) {
            if let item = selectedItem {
                PickyHubCalendarItemDetail(item: item, now: now, actions: itemActions)
            } else if let selection {
                PickyHubCronOccurrenceDetail(occurrence: currentSelection(selection, events: events), prompt: prompt.result,
                                             isHistoricalPrompt: prompt.isHistorical, recovery: popoverRecovery)
            } else if let selectedDay {
                dayList(selectedDay)
            }
        }
        .onChange(of: items) { _, _ in
            if selectedItemID != nil, selectedItem == nil { selectedItemID = nil; selectedItemRef = nil }
            if needsEventFocus, !shownItems.isEmpty {
                focusSchedule(data.layout.events)
                needsEventFocus = false
            }
        }
        .onChange(of: loadedHistoryInterval) { _, _ in
            data.update(input)
            focusSchedule(data.layout.events)
            needsEventFocus = false
        }
        .onChange(of: jobs) { _, _ in
            data.update(input)
            if needsEventFocus, !data.layout.events.isEmpty {
                focusSchedule(data.layout.events)
                needsEventFocus = false
            }
            if let day = selectedDay, listedEvents(day).isEmpty,
               selectedEventIDs != nil || (PickyCalendarDayItems(items: shownItems, days: [day], calendar: calendar).byDay[day] ?? []).isEmpty {
                selectedDay = nil
                selectedEventIDs = nil
            }
            if let selected = selection {
                if data.layout.events.contains(where: { $0.id == selected.id })
                    || jobs.contains(where: { $0.id == selected.job.id && $0.blocker != nil }) {
                    prompt = readPrompt(currentSelection(selected, events: data.layout.events))
                } else {
                    selection = nil
                    prompt = .init(result: .missing)
                }
            }
        }
    }

    private func gridHeight(_ dayItems: PickyCalendarDayItems) -> CGFloat {
        switch mode {
        case .jobs: PickyHubCronCalendarJobsView.height(rows: data.layout.jobRows, fontScale: fontScale)
        case .month: CGFloat(days.count / 7) * monthRowHeight + 32
        case .week: 425 + weekAllDayHeight(dayItems)
        }
    }

    // MARK: Meetings and events

    /// The items the filter chips let through.
    private var shownItems: [PickyCalendarItem] {
        items.filter { $0.isMeeting ? showsMeetings : showsEvents }
    }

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

    /// The hour the week opens at: the next thing today (a job run or an item), else the first in the week.
    static func scrollHour(occurrences: [PickyCronCalendarOccurrence], items: [PickyCalendarItem], now: Date, calendar: Calendar) -> Int {
        let jobsHour = PickyCronCalendarPresentation.initialHour(occurrences: occurrences, now: now, calendar: calendar)
        let timed = items.filter { !$0.allDay }
        let today = timed.filter { calendar.isDate($0.start, inSameDayAs: now) }
        guard let target = today.first(where: { ($0.end ?? $0.start) >= now }) ?? today.last ?? timed.first else { return jobsHour }
        let itemHour = max(0, calendar.component(.hour, from: target.start) - 1)
        return occurrences.isEmpty ? itemHour : min(jobsHour, itemHour)
    }

    private func weekAllDayHeight(_ dayItems: PickyCalendarDayItems) -> CGFloat {
        dayItems.allDay.values.contains(where: { !$0.isEmpty }) ? 26 * fontScale : 0
    }

    private func filterChip(_ title: LocalizedStringKey, isOn: Binding<Bool>) -> some View {
        Button { isOn.wrappedValue.toggle() } label: {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: isOn.wrappedValue ? "checkmark" : "plus")
                    .pickyFont(size: PickyHubTheme.Typography.caption - 3, weight: .bold)
                Text(title).lineLimit(1)
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(isOn.wrappedValue ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(minHeight: 24 * fontScale)
            .background(Capsule().fill(isOn.wrappedValue ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.navHighlight))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityAddTraits(isOn.wrappedValue ? .isSelected : [])
    }

    private var filterChips: some View {
        HStack(spacing: DS.Spacing.space1) {
            filterChip("hub.calendar.filter.meetings", isOn: $showsMeetings)
            filterChip("hub.calendar.filter.events", isOn: $showsEvents)
            filterChip("hub.calendar.filter.jobs", isOn: $showsJobs)
        }
    }

    private func openEvents(_ day: Date, _ events: [PickyCronCalendarOccurrence]) {
        if events.count == 1, let event = events.first {
            select(event)
        } else {
            selectedEventIDs = Set(events.map(\.id))
            selectedDay = day
        }
    }

    /// The next meeting, event, or job run, the Google calendar's state, and (jobs only) the number of recorded runs in the period.
    private func summary(_ events: [PickyCronCalendarOccurrence]) -> some View {
        let runs = events.filter { $0.kind == .actual && interval.contains($0.date) }.count
        return TimelineView(.everyMinute) { context in
            let clock = max(now, context.date)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: googleStatus == nil ? "clock" : "calendar").foregroundColor(PickyHubTheme.Colors.action)
                    .accessibilityHidden(true)
                Text(googleStatus == nil ? "hub.calendar.nextRun" : "hub.calendar.upNext")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                if let next = nextUp(after: clock) {
                    let locale = LocaleManager.nonisolatedEffectiveLocale
                    let when = calendar.isDate(next.date, inSameDayAs: clock)
                        ? next.date.formatted(.dateTime.hour().minute().locale(locale))
                        : next.date.formatted(.dateTime.month().day().hour().minute().locale(locale))
                    Text(when + " · " + next.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .lineLimit(1).truncationMode(.middle)
                    Text(next.date.formatted(Date.RelativeFormatStyle(presentation: .named, locale: locale)))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1).fixedSize()
                } else {
                    Text(googleStatus == nil ? "hub.calendar.noUpcoming" : "hub.calendar.nothingUpcoming")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if showsJobs, !blockedJobs.isEmpty {
                    Label(L10n.t("hub.calendar.blocked.count", Int64(blockedJobs.count)), systemImage: "exclamationmark.triangle.fill")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.danger)
                        .lineLimit(1).fixedSize()
                }
                if let googleStatus {
                    googleStatusView(googleStatus)
                } else {
                    Text(L10n.t("hub.calendar.periodRuns", Int64(runs)))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1).fixedSize()
                }
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .padding(.horizontal, PickyHubTheme.Spacing.field)
            .frame(minHeight: 40 * fontScale)
            .background(PickyHubTheme.Colors.surface)
            .overlay(alignment: .top) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
            .overlay(alignment: .bottom) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
        }
    }

    /// The next meeting or event. A job that runs every half hour would otherwise always be "next" and hide the next meeting, so a
    /// job run is named only when no meeting or event is coming (or on the jobs-only calendar).
    private func nextUp(after clock: Date) -> (date: Date, title: String)? {
        if let item = PickyCalendarItems.next(shownItems, after: clock) {
            return (date: item.start, title: item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title)
        }
        guard showsJobs, let run = PickyCronCalendarPresentation.nextRun(jobs: jobs, now: clock) else { return nil }
        return (date: run.date, title: run.job.name)
    }

    @ViewBuilder private func googleStatusView(_ status: PickyCalendarGoogleStatus) -> some View {
        switch status {
        case .loading:
            ProgressView().controlSize(.mini)
        case .listed:
            EmptyView()
        case .notConnected:
            HStack(spacing: DS.Spacing.space2) {
                Text("hub.calendar.google.connectHint").foregroundColor(PickyHubTheme.Colors.textSecondary).lineLimit(1)
                Button("hub.calendar.google.connect", action: connectGoogle).buttonStyle(.borderless).fixedSize()
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
        case .failed:
            HStack(spacing: DS.Spacing.space2) {
                Text("hub.calendar.google.failed").foregroundColor(PickyHubTheme.Colors.textSecondary).lineLimit(1)
                Button("hub.calendar.google.retry", action: retryGoogle).buttonStyle(.borderless).fixedSize()
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
        }
    }

    private func currentSelection(_ selected: PickyCronCalendarOccurrence, events: [PickyCronCalendarOccurrence]) -> PickyCronCalendarOccurrence {
        if let event = events.first(where: { $0.id == selected.id }) { return event }
        // A blocked job opened from the attention card may have no occurrence in the shown period.
        guard let job = jobs.first(where: { $0.id == selected.job.id }) else { return selected }
        return PickyCronCalendarOccurrence(job: job, date: selected.date, kind: selected.kind, execution: selected.execution)
    }

    private var blockedJobs: [PickyCronJobPresentation] { jobs.filter { $0.blocker != nil } }

    /// A blocked job's detail, opened from the attention card or from a failed day with no run of its own.
    private func openJob(_ job: PickyCronJobPresentation) {
        selectedDay = nil
        select(PickyCronCalendarOccurrence(job: job, date: job.nextRunAt ?? now, kind: .next))
    }

    /// Every action closes the popover first: the confirmation dialog or the conversation replaces it.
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
        prompt = readPrompt(event)
        selection = event
    }

    /// Differs from the default, which hides jobs with no upcoming run.
    private var hasActiveFilters: Bool { !showsRepeating || !showsOnce || !showsHistory || showsFinished }
    private var showsEverything: Bool { showsRepeating && showsOnce && showsHistory && showsFinished }

    private var filterMenu: some View {
        Menu {
            Toggle("hub.calendar.repeating", isOn: $showsRepeating)
            Toggle("hub.calendar.once", isOn: $showsOnce)
            Toggle("hub.calendar.history", isOn: $showsHistory)
            Toggle("hub.calendar.finished", isOn: $showsFinished)
            Divider()
            Button("hub.calendar.showAll") {
                showsRepeating = true
                showsOnce = true
                showsHistory = true
                showsFinished = true
            }
            .disabled(showsEverything)
        } label: {
            Image(systemName: hasActiveFilters ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                .foregroundStyle(hasActiveFilters ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
                .frame(width: PickyHubTheme.Control.minimumHeight * fontScale,
                       height: PickyHubTheme.Control.minimumHeight * fontScale)
                .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(Text("hub.calendar.filters"))
        .accessibilityLabel(Text("hub.calendar.filters"))
        .accessibilityValue(Text(hasActiveFilters ? "hub.calendar.filtersActive" : ""))
    }

    private func toolbar(_ events: [PickyCronCalendarOccurrence]) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                periodTitle
                periodControls(events)
                Spacer(minLength: 0)
                if googleStatus != nil { filterChips }
                filterMenu
                modePicker
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                periodTitle
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    periodControls(events)
                    Spacer(minLength: 0)
                    if googleStatus != nil { filterChips }
                    filterMenu
                    modePicker
                }
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    periodTitle
                    periodControls(events)
                }
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    if googleStatus != nil { filterChips }
                    Spacer(minLength: 0)
                    filterMenu
                    modePicker
                }
            }
        }
        .padding(PickyHubTheme.Spacing.field)
    }
    private var periodTitle: some View {
        Group {
            if showsMonth { Text(anchor, format: .dateTime.year().month(.wide)) }
            else { Text(interval.start.formatted(.dateTime.month().day().locale(LocaleManager.nonisolatedEffectiveLocale)) + " – " + interval.end.addingTimeInterval(-1).formatted(.dateTime.month().day().locale(LocaleManager.nonisolatedEffectiveLocale))) }
        }
        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
        .fixedSize()
    }
    private func periodControls(_ events: [PickyCronCalendarOccurrence]) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Button { move(-1) } label: { Image(systemName: "chevron.left") }.accessibilityLabel(Text("hub.calendar.previous"))
            Button { move(1) } label: { Image(systemName: "chevron.right") }.accessibilityLabel(Text("hub.calendar.next"))
            Button("hub.calendar.today") { anchor = now; focusSchedule(events) }
        }
        .buttonStyle(.borderless)
        .controlSize(.regular)
    }
    private var modePicker: some View {
        Picker("hub.calendar.view", selection: $mode) {
            Text("hub.calendar.jobs").tag(PickyCronCalendarMode.jobs)
            Text("hub.calendar.month").tag(PickyCronCalendarMode.month)
            Text("hub.calendar.week").tag(PickyCronCalendarMode.week)
        }.pickerStyle(.segmented).labelsHidden().fixedSize()
    }
    private func move(_ value: Int) { anchor = calendar.date(byAdding: showsMonth ? .month : .weekOfYear, value: value, to: anchor) ?? anchor }
    private func focusSchedule(_ events: [PickyCronCalendarOccurrence]) {
        let visible = shownItems.filter { visibleInterval.contains($0.start) }
        scrollRequest = scrollRequest.next(hour: Self.scrollHour(occurrences: events, items: visible, now: now, calendar: calendar))
    }

    private func weekGrid(_ dayItems: PickyCalendarDayItems) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Color.clear.frame(width: 48)
                ForEach(days, id: \.self) { dayHeading($0).frame(maxWidth: .infinity) }
            }.frame(height: 64)
            if weekAllDayHeight(dayItems) > 0 {
                HStack(spacing: 0) {
                    Text("hub.calendar.allDay")
                        .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .frame(width: 48)
                    ForEach(days, id: \.self) { day in allDayStrip(day, items: dayItems.allDay[day] ?? []) }
                }
                .frame(height: weekAllDayHeight(dayItems))
            }
            Divider()
            // A plain VStack, not a lazy one: a lazy stack built each hour row (seven cells of chips) as it scrolled
            // into view and dropped it again, 40-60 ms a row with a real week of jobs and meetings. All 24 rows cost
            // about as much to build once and then scroll in about 1 ms a frame.
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    VStack(spacing: 0) {
                        ForEach(0..<24, id: \.self) { hour in
                            VStack(spacing: 0) {
                                hourRow(hour, dayItems)
                                Divider()
                            }.id(hour)
                        }
                    }
                }
                .onAppear { proxy.scrollTo(scrollRequest.hour, anchor: .top) }
                .onChange(of: scrollRequest) { _, request in proxy.scrollTo(request.hour, anchor: .top) }
            }
            .frame(height: 360)
            .accessibilityIdentifier("cron-week-timeline")
        }
    }

    /// An all-day event's title on its day, with the count of the others.
    private func allDayStrip(_ day: Date, items: [PickyCalendarItem]) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            if let first = items.first {
                PickyHubCalendarItemLine(item: first) { openItem(first) }
                if items.count > 1 {
                    Button(L10n.t("hub.calendar.moreShort", Int64(items.count - 1))) { openDay(day) }
                        .buttonStyle(.borderless)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .fixedSize()
                }
            }
        }
        .padding(.horizontal, DS.Spacing.space1)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .overlay(alignment: .leading) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1) }
    }

    private func hourRow(_ hour: Int, _ dayItems: PickyCalendarDayItems) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Text(String(format: "%02d:00", hour))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 48).padding(.top, DS.Spacing.space2)
            ForEach(days, id: \.self) { day in
                let groups = data.layout.hourGroups[day]?[hour] ?? []
                let cellItems = dayItems.timed[day]?[hour] ?? []
                let visibleItems = Array(cellItems.prefix(3))
                let shownGroups = Array(groups.prefix(max(0, 3 - visibleItems.count)))
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    ForEach(visibleItems) { item in
                        PickyHubCalendarItemChip(item: item) { openItem(item) }
                    }
                    ForEach(shownGroups, id: \.id) { group in
                        eventButton(group)
                    }
                    let hidden = cellItems.count + groups.count - visibleItems.count - shownGroups.count
                    if hidden > 0 { moreButton(day, count: hidden) }
                }
                .padding(DS.Spacing.space1)
                .frame(maxWidth: .infinity, minHeight: 72 * fontScale, alignment: .topLeading)
                .frame(maxHeight: .infinity, alignment: .top)
                .background(calendar.isDate(day, inSameDayAs: now) ? PickyHubTheme.Colors.actionTint : Color.clear)
                .overlay(alignment: .leading) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1) }
            }
        }.fixedSize(horizontal: false, vertical: true)
    }

    private var monthRowHeight: CGFloat { 148 * fontScale }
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

    /// One-time jobs are listed; recurring jobs fold into one line so they do not crowd the month.
    private func monthCell(_ day: Date, items: [PickyCalendarItem]) -> some View {
        let groups = data.layout.oneTimeDayGroups[day] ?? []
        let repeating = data.layout.repeatingByDay[day] ?? []
        let isToday = calendar.isDate(day, inSameDayAs: now)
        let inMonth = calendar.isDate(day, equalTo: anchor, toGranularity: .month)
        return VStack(alignment: .leading, spacing: DS.Spacing.space1) {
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
                        Text(day, format: .dateTime.month(.abbreviated))
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    }
                    if isToday {
                        Text("hub.calendar.today").fontWeight(.semibold).foregroundColor(PickyHubTheme.Colors.action)
                    }
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(day.formatted(Date.FormatStyle(date: .complete, time: .omitted).locale(LocaleManager.nonisolatedEffectiveLocale)))
            // A job chip is two lines tall, an item line one: three item lines or two job chips fit, as before.
            let visibleItems = Array(items.prefix(3))
            let shownGroups = Array(groups.prefix(max(0, 2 - visibleItems.count)))
            ForEach(visibleItems) { item in PickyHubCalendarItemLine(item: item) { openItem(item) } }
            ForEach(shownGroups, id: \.id) { group in eventButton(group, nameLines: 1) }
            let hidden = items.count + groups.count - visibleItems.count - shownGroups.count
            if hidden > 0 { moreButton(day, count: hidden) }
            if !repeating.isEmpty { repeatingLine(day, events: repeating) }
            Spacer(minLength: 0)
        }
        .padding(DS.Spacing.space1)
        .frame(maxWidth: .infinity, minHeight: monthRowHeight, maxHeight: monthRowHeight, alignment: .topLeading)
        .background(isToday ? PickyHubTheme.Colors.actionTint : (inMonth ? PickyHubTheme.Colors.canvas : PickyHubTheme.Colors.surface))
        .overlay { Rectangle().stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 0.5) }
    }

    private func repeatingLine(_ day: Date, events: [PickyCronCalendarOccurrence]) -> some View {
        let jobCount = Set(events.map(\.job.id)).count
        let status = PickyCronCalendarPresentation.foldedStatus(events) ?? .projected
        let title = L10n.t("hub.calendar.repeatingCount", Int64(jobCount))
        return Button { openEvents(day, events) } label: {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: PickyCronCalendarPresentation.symbol(status)).foregroundColor(statusColor(status))
                Text(title).lineLimit(1)
                Spacer(minLength: 0)
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .padding(.horizontal, DS.Spacing.space1)
            .frame(minHeight: 20 * fontScale)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .help(Set(events.map(\.job.name)).sorted().joined(separator: "\n"))
        .accessibilityLabel(title + ", " + PickyCronCalendarPresentation.status(status))
    }

    private func statusColor(_ status: PickyCronCalendarDayStatus) -> Color {
        switch status {
        case .succeeded: PickyHubTheme.Colors.success
        case .failed: DS.Colors.destructiveText
        case .mixed: DS.Colors.cautionText
        case .scheduled: PickyHubTheme.Colors.action
        case .executed, .projected: PickyHubTheme.Colors.textTertiary
        case .blocked: PickyHubTheme.Colors.danger
        }
    }

    private func eventButton(_ group: PickyCronCalendarGroup, nameLines: Int = 2) -> some View {
        let event = group.event
        let count = group.count
        return Button {
            if count > 1 {
                selectedEventIDs = Set(group.occurrences.map(\.id))
                selectedDay = calendar.startOfDay(for: event.date)
            } else { select(event) }
        } label: {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(spacing: DS.Spacing.space1) {
                    Image(systemName: PickyCronCalendarPresentation.symbol(event)).foregroundColor(eventColor(event))
                    Text(event.date, format: .dateTime.hour().minute()).lineLimit(1)
                }.pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
                    Text(event.job.name).pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium).lineLimit(nameLines)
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
        .help(event.job.name + " · " + PickyCronCalendarPresentation.status(event))
        .accessibilityLabel(event.job.name + ", " + event.date.formatted(Date.FormatStyle(date: .complete, time: .shortened).locale(LocaleManager.nonisolatedEffectiveLocale)) + ", " + PickyCronCalendarPresentation.status(event))
    }
    private func eventColor(_ event: PickyCronCalendarOccurrence) -> Color {
        if event.kind != .actual, event.job.blocker != nil { return PickyHubTheme.Colors.danger }
        if event.kind == .next { return PickyHubTheme.Colors.action }
        guard event.kind == .actual, let code = event.execution?.exitCode else { return PickyHubTheme.Colors.textSecondary }
        return code == 0 ? PickyHubTheme.Colors.success : DS.Colors.destructiveText
    }
    private func openDay(_ day: Date) {
        selectedEventIDs = nil
        selectedDay = day
    }
    private func moreButton(_ day: Date, count: Int) -> some View {
        Button(L10n.t("hub.calendar.more", Int64(count))) { openDay(day) }
            .buttonStyle(.borderless).pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
    }
    private func dayHeading(_ day: Date) -> some View {
        VStack(spacing: DS.Spacing.space1) {
            Text(day, format: .dateTime.weekday(.abbreviated)).pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            Text(day, format: .dateTime.day()).pickyFont(size: PickyHubTheme.Typography.sectionTitle, weight: .medium)
        }.foregroundColor(calendar.isDate(day, inSameDayAs: now) ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
    }
    private func agenda(_ events: [PickyCronCalendarOccurrence], _ dayItems: PickyCalendarDayItems) -> some View {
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
                if events.isEmpty, dayItems.byDay.isEmpty { Text(googleStatus == nil ? "hub.calendar.noOccurrences" : "hub.calendar.nothingInPeriod") }
            }.padding(PickyHubTheme.Spacing.field)
        }
    }
    private func listedEvents(_ day: Date) -> [PickyCronCalendarOccurrence] {
        (data.layout.eventsByDay[day] ?? []).filter { selectedEventIDs?.contains($0.id) ?? true }
    }
    private func dayList(_ day: Date) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                Text(day, format: .dateTime.month().day().weekday()).pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                // A day opened from its number lists its meetings and events too; one opened from a job line lists those jobs.
                let items = selectedEventIDs == nil ? (PickyCalendarDayItems(items: shownItems, days: [day], calendar: calendar).byDay[day] ?? []) : []
                ForEach(PickyCalendarDayEntry.merge(items: items, jobs: listedEvents(day), date: \.date)) { entry in
                    switch entry {
                    case .item(let item):
                        Button { openItem(item) } label: {
                            HStack {
                                PickyHubCalendarItemMark(item: item)
                                Text(verbatim: PickyCalendarItems.timeText(item, range: false, allDay: L10n.t("hub.calendar.allDay"))).monospacedDigit()
                                Text(verbatim: item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title).lineLimit(2)
                            }.frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        }.buttonStyle(.borderless)
                    case .job(let event):
                        Button { selectedDay = nil; select(event) } label: {
                            HStack {
                                Image(systemName: PickyCronCalendarPresentation.symbol(event)).foregroundColor(eventColor(event))
                                Text(event.date, format: .dateTime.hour().minute()).monospacedDigit()
                                Text(event.job.name).lineLimit(2)
                            }.frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        }.buttonStyle(.borderless)
                    }
                }
            }.padding(PickyHubTheme.Spacing.cardInset)
        }.frame(width: 400, height: 440)
    }
    private static let legendStatuses: [PickyCronCalendarDayStatus] = [.succeeded, .failed, .mixed, .executed, .scheduled, .projected]
    /// The blocked mark joins the legend only while some job is blocked.
    private var shownLegendStatuses: [PickyCronCalendarDayStatus] { Self.legendStatuses + (blockedJobs.isEmpty ? [] : [.blocked]) }
    /// The meeting and event marks lead the legend on the general calendar.
    @ViewBuilder private var itemLegend: some View {
        if googleStatus != nil, mode != .jobs {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                legendMark("calendar", PickyHubTheme.Colors.action, "hub.calendar.legend.upcoming")
                legendMark("waveform", PickyHubTheme.Colors.action, "hub.calendar.legend.recorded")
                legendMark("circle.fill", PickyHubTheme.Colors.textTertiary, "hub.calendar.legend.event", size: 6)
            }
        }
    }

    private func legendMark(_ symbol: String, _ color: Color, _ title: LocalizedStringKey, size: CGFloat? = nil) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: symbol).pickyFont(size: size ?? PickyHubTheme.Typography.caption - 1, weight: .medium).foregroundColor(color)
            Text(title)
        }
        .fixedSize()
    }

    private func legendRow(_ statuses: ArraySlice<PickyCronCalendarDayStatus>) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.field) {
            ForEach(statuses, id: \.self) { status in
                HStack(spacing: DS.Spacing.space1) {
                    if mode == .jobs {
                        PickyCronCalendarStatusMark(status: status)
                    } else {
                        Image(systemName: PickyCronCalendarPresentation.symbol(status)).foregroundColor(statusColor(status))
                    }
                    Text(status == .projected && mode != .jobs ? L10n.t("hub.calendar.estimatedLegend")
                         : PickyCronCalendarPresentation.status(status))
                }
                .fixedSize()
            }
        }
    }
    @ViewBuilder private var legendHint: some View {
        switch mode {
        case .jobs: Text("hub.calendar.cellHint").lineLimit(1)
        case .month: Text("hub.calendar.repeatingHint").lineLimit(1)
        case .week: EmptyView()
        }
    }
    /// Drops the hint, then wraps the statuses into two rows, so a narrow pane never clips a label. With jobs hidden only the
    /// meeting and event marks stay.
    private var legend: some View {
        let all = showsJobs ? shownLegendStatuses[...] : []
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                itemLegend
                legendRow(all)
                Spacer(minLength: 0)
                if showsJobs { legendHint }
            }
            HStack(spacing: PickyHubTheme.Spacing.field) {
                itemLegend
                legendRow(all)
                Spacer(minLength: 0)
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                itemLegend
                legendRow(all.prefix(3))
                legendRow(all.dropFirst(3))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
        .padding(.horizontal, PickyHubTheme.Spacing.field)
        .padding(.vertical, PickyHubTheme.Spacing.related)
        .overlay(alignment: .top) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
    }
    @ViewBuilder private var inactiveJobs: some View {
        let inactive = jobs.filter { !$0.enabled && $0.status != .completed }
        if !inactive.isEmpty {
            DisclosureGroup("hub.calendar.otherJobs") {
                ForEach(inactive) { job in
                    HStack { Text(job.name); Spacer(); Text("extensions.cron.jobs.status.disabled") }
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                }
            }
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
            }
            .onHover { isHovering = $0 }
    }
}

/// A request to show an hour at the top of the week timeline. `serial` makes a repeat of the same hour a new request.
struct PickyCalendarScrollRequest: Equatable {
    var hour: Int
    var serial = 0

    func next(hour: Int) -> Self { .init(hour: hour, serial: serial + 1) }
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
