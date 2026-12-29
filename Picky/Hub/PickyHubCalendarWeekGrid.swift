import SwiftUI

/// The week's meetings and events on a time grid, placed and sized by their time. Scheduled jobs stay off the grid (they sit in the
/// jobs lane below it), so the grid only answers when the user is busy.
struct PickyHubCalendarWeekGrid: View {
    let days: [Date]
    let items: [PickyCalendarItem]
    let now: Date
    let calendar: Calendar
    var selectedItemID: String?
    @Binding var scrollHour: Int?
    let open: (PickyCalendarItem) -> Void
    let openDay: (Date) -> Void
    @Environment(\.pickyAppFontScale) private var fontScale

    static let gutter: CGFloat = 48
    static let visibleHours: CGFloat = 10
    static func hourHeight(fontScale: CGFloat) -> CGFloat { 38 * fontScale }

    private var hourHeight: CGFloat { Self.hourHeight(fontScale: fontScale) }

    var body: some View {
        let dayItems = PickyCalendarDayItems(items: items, days: days, calendar: calendar)
        let titles = PickyCalendarTimeline.distinguishedTitles(items, now: now, calendar: calendar)
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Color.clear.frame(width: Self.gutter)
                ForEach(days, id: \.self) { dayHeading($0).frame(maxWidth: .infinity) }
            }
            .frame(height: 44 * fontScale)
            if !dayItems.allDay.isEmpty {
                HStack(spacing: 0) {
                    Text("hub.calendar.allDay")
                        .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .frame(width: Self.gutter)
                    ForEach(days, id: \.self) { day in allDayStrip(day, items: dayItems.allDay[day] ?? []) }
                }
                .frame(height: 28 * fontScale)
            }
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    VStack(spacing: 0) {
                        ForEach(0..<24, id: \.self) { hour in hourRow(hour).id(hour) }
                    }
                    .overlay(alignment: .topLeading) {
                        GeometryReader { geometry in
                            let column = (geometry.size.width - Self.gutter) / CGFloat(max(days.count, 1))
                            ZStack(alignment: .topLeading) {
                                ForEach(Array(days.enumerated()), id: \.offset) { index, day in
                                    dayColumn(day, x: Self.gutter + column * CGFloat(index), width: column,
                                              items: dayItems.byDay[day]?.filter { !$0.allDay } ?? [], titles: titles)
                                }
                            }
                        }
                    }
                }
                .frame(height: Self.visibleHours * hourHeight)
                // The scroll view sets its own first position after appearing; scroll once more on the next turn so the
                // requested hour wins.
                .onAppear {
                    scroll(proxy)
                    DispatchQueue.main.async { scroll(proxy) }
                }
                .onChange(of: scrollHour) { _, _ in scroll(proxy) }
            }
            .accessibilityIdentifier("calendar-week-timeline")
        }
    }

    private func scroll(_ proxy: ScrollViewProxy) {
        guard let scrollHour else { return }
        proxy.scrollTo(min(max(0, scrollHour), 24 - Int(Self.visibleHours)), anchor: .top)
    }

    private func hourRow(_ hour: Int) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Text(verbatim: String(format: "%02d:00", hour))
                .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: Self.gutter - 6, alignment: .trailing)
                .padding(.trailing, 6)
                .padding(.top, 3)
            ForEach(days, id: \.self) { day in
                Rectangle().fill(calendar.isDate(day, inSameDayAs: now) ? PickyHubTheme.Colors.actionTint : Color.clear)
                    .overlay(alignment: .leading) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1) }
                    .overlay(alignment: .top) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
            }
        }
        .frame(height: hourHeight)
    }

    @ViewBuilder private func dayColumn(_ day: Date, x: CGFloat, width: CGFloat, items: [PickyCalendarItem], titles: [String: String]) -> some View {
        let columns = PickyCalendarTimeline.columns(items, now: now)
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: day) ?? day
        ForEach(items) { item in
            let slot = columns[item.id] ?? (0, 1)
            let start = max(item.start, day)
            let end = min(item.displayEnd(now: now), dayEnd)
            let top = CGFloat(start.timeIntervalSince(day) / 3600) * hourHeight
            let height = max(18 * fontScale, CGFloat(end.timeIntervalSince(start) / 3600) * hourHeight - 2)
            let slotWidth = (width - 6) / CGFloat(slot.count)
            PickyHubCalendarTimeBlock(item: item, title: titles[item.id], now: now, height: height,
                                      isSelected: item.id == selectedItemID) { open(item) }
                .frame(width: max(8, slotWidth - 2), height: height)
                .offset(x: x + 3 + slotWidth * CGFloat(slot.column), y: top + 1)
        }
        if calendar.isDate(day, inSameDayAs: now) {
            let y = CGFloat(now.timeIntervalSince(day) / 3600) * hourHeight
            HStack(spacing: 0) {
                Circle().fill(PickyHubTheme.Colors.danger).frame(width: 7, height: 7)
                Rectangle().fill(PickyHubTheme.Colors.danger).frame(width: max(0, width - 4), height: 1.5)
            }
            .offset(x: x - 3, y: y - 3.5)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    private func dayHeading(_ day: Date) -> some View {
        let isToday = calendar.isDate(day, inSameDayAs: now)
        return HStack(spacing: DS.Spacing.space1) {
            Text(day, format: .dateTime.weekday(.abbreviated))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(isToday ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
            Text(verbatim: String(calendar.component(.day, from: day)))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: isToday ? .bold : .semibold)
                .monospacedDigit()
                .foregroundColor(isToday ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textSecondary)
                .frame(minWidth: 22 * fontScale, minHeight: 22 * fontScale)
                .background { if isToday { Circle().fill(PickyHubTheme.Colors.action) } }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(day.formatted(Date.FormatStyle(date: .complete, time: .omitted).locale(LocaleManager.nonisolatedEffectiveLocale)))
    }

    /// An all-day event's title on its day, with the count of the others.
    private func allDayStrip(_ day: Date, items: [PickyCalendarItem]) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            if let first = items.first {
                PickyHubCalendarItemLine(item: first) { open(first) }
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
}

/// A meeting or an event on the time grid. An event kept in Picky is filled with a gray bar, a Google one is only outlined. Declined events are struck through and faded, unanswered ones get a dashed edge, and
/// past ones are quieter than what is still ahead.
struct PickyHubCalendarTimeBlock: View {
    let item: PickyCalendarItem
    /// The shortened title of a back-to-back series, when it has one.
    var title: String?
    let now: Date
    let height: CGFloat
    var isSelected = false
    let open: () -> Void
    @Environment(\.pickyAppFontScale) private var fontScale
    @State private var isHovering = false

    var body: some View {
        let response = item.response
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.compact)
        Button(action: open) {
            HStack(spacing: 0) {
                if let bar { Rectangle().fill(bar).frame(width: 3) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: displayTitle)
                        .pickyFont(size: PickyHubTheme.Typography.caption - 1, weight: .semibold)
                        .strikethrough(response == .declined)
                        .foregroundColor(item.isMeeting || item.isLocal ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                        .lineLimit(height > 40 * fontScale ? 2 : 1)
                    if height > 32 * fontScale, let meta {
                        Text(verbatim: meta)
                            .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .lineLimit(1)
                    }
                }
                .padding(.horizontal, 5)
                .padding(.top, height > 24 * fontScale ? 3 : 1)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            .background(isHovering ? (item.isLocal ? PickyHubTheme.Colors.surface : PickyHubTheme.Colors.navHighlight) : fill)
            .clipShape(shape)
            .overlay {
                if isSelected {
                    shape.stroke(PickyHubTheme.Colors.action, lineWidth: 1.5)
                } else if response?.isUndecided == true {
                    shape.strokeBorder(PickyHubTheme.Colors.textTertiary, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
                        .allowsHitTesting(false)
                } else if case .event = item.kind {
                    shape.strokeBorder(PickyHubTheme.Colors.border, lineWidth: 1)
                }
            }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .opacity(response == .declined ? 0.45 : (item.displayEnd(now: now) <= now ? 0.6 : 1))
        .onHover { isHovering = $0 }
        .help(item.title)
        .accessibilityLabel(PickyHubCalendarItemChip.accessibilityText(item))
    }

    private var displayTitle: String {
        if let title { return title }
        return item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title
    }

    private var meta: String? { PickyCalendarItems.chipMeta(item) }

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
        case .plannedMeeting: PickyHubTheme.Colors.surface
        case .event: PickyHubTheme.Colors.canvas
        case .localEvent: PickyHubTheme.Colors.navHighlight
        }
    }
}

enum PickyCalendarResponseText {
    static func short(_ response: PickyCalendarResponse) -> String {
        switch response {
        case .accepted: L10n.t("hub.calendar.response.accepted")
        case .declined: L10n.t("hub.calendar.response.declined")
        case .tentative: L10n.t("hub.calendar.response.tentative")
        case .needsAction: L10n.t("hub.calendar.response.needsAction")
        }
    }
}
