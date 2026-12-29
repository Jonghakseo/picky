import SwiftUI

/// One day: its meetings and events on a horizontal strip, then two lists, the day's events and the day's scheduled jobs. The strip
/// shows how full the day is at a glance; jobs stay in their own list so a job that checks every few minutes does not fill it.
struct PickyHubCalendarDayView: View {
    let day: Date
    let items: [PickyCalendarItem]
    let jobRows: [PickyCronLaneRow]
    let now: Date
    let calendar: Calendar
    var selectedItemID: String?
    let open: (PickyCalendarItem) -> Void
    let openCell: (PickyCronLaneRow, Date, PickyCronLaneCell) -> Void
    @Environment(\.pickyAppFontScale) private var fontScale

    private var timed: [PickyCalendarItem] { items.filter { !$0.allDay }.sorted { $0.start < $1.start } }
    private var allDay: [PickyCalendarItem] { items.filter(\.allDay) }
    private var dayKey: Date { calendar.startOfDay(for: day) }

    /// 08:00 to 21:00, widened to whole hours that hold the day's items.
    private var hours: ClosedRange<Int> {
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayKey) ?? dayKey
        let first = timed.map { calendar.component(.hour, from: max($0.start, dayKey)) }.min() ?? 8
        let last = timed.map { item -> Int in
            let end = min(item.displayEnd(now: now), dayEnd)
            let hour = end >= dayEnd ? 24 : calendar.component(.hour, from: end) + (calendar.component(.minute, from: end) > 0 ? 1 : 0)
            return hour
        }.max() ?? 21
        return min(8, first)...max(21, min(24, last))
    }

    var body: some View {
        VStack(spacing: 0) {
            if !allDay.isEmpty {
                HStack(spacing: DS.Spacing.space2) {
                    Text("hub.calendar.allDay")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    ForEach(allDay) { item in PickyHubCalendarItemLine(item: item) { open(item) }.fixedSize() }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, PickyHubTheme.Spacing.field)
                .padding(.top, PickyHubTheme.Spacing.related)
            }
            band
                .padding(.horizontal, PickyHubTheme.Spacing.field)
                .padding(.top, 28 * fontScale)
                .padding(.bottom, PickyHubTheme.Spacing.related)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            HStack(alignment: .top, spacing: 0) {
                eventList.frame(maxWidth: .infinity, alignment: .topLeading)
                Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1)
                jobList.frame(maxWidth: .infinity, alignment: .topLeading)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Strip

    private var band: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            let range = hours
            let span = Double(range.upperBound - range.lowerBound)
            let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayKey) ?? dayKey
            let origin = calendar.date(byAdding: .hour, value: range.lowerBound, to: dayKey) ?? dayKey
            let x: (Date) -> CGFloat = { CGFloat($0.timeIntervalSince(origin) / 3600 / span) * width }
            let labels = labelRows(width: width, x: x)
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact).fill(PickyHubTheme.Colors.surface)
                    .frame(width: width, height: 44 * fontScale)
                if calendar.isDate(day, inSameDayAs: now) {
                    Rectangle().fill(PickyHubTheme.Colors.navHighlight)
                        .frame(width: max(0, min(width, x(now))), height: 44 * fontScale)
                        .clipShape(UnevenRoundedRectangle(topLeadingRadius: DS.CornerRadius.compact, bottomLeadingRadius: DS.CornerRadius.compact))
                }
                ForEach(timed) { item in
                    let start = x(max(item.start, origin))
                    let end = x(min(item.displayEnd(now: now), dayEnd))
                    Button { open(item) } label: {
                        RoundedRectangle(cornerRadius: 3)
                            .fill(item.isMeeting ? PickyHubTheme.Colors.action.opacity(0.55) : PickyHubTheme.Colors.muted)
                            .overlay {
                                if item.id == selectedItemID {
                                    RoundedRectangle(cornerRadius: 3).stroke(PickyHubTheme.Colors.action, lineWidth: 1.5)
                                }
                            }
                    }
                    .buttonStyle(.plain)
                    .frame(width: max(4, end - start), height: 30 * fontScale)
                    .opacity(item.response == .declined ? 0.4 : 1)
                    .offset(x: start, y: 7 * fontScale)
                    .help(item.title)
                    .accessibilityLabel(PickyHubCalendarItemChip.accessibilityText(item))
                }
                if calendar.isDate(day, inSameDayAs: now), x(now) >= 0, x(now) <= width {
                    Rectangle().fill(PickyHubTheme.Colors.danger).frame(width: 2, height: 54 * fontScale)
                        .offset(x: x(now) - 1, y: -5 * fontScale)
                    Text(verbatim: PickyCalendarItems.clock(now))
                        .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .bold).monospacedDigit()
                        .foregroundColor(.white)
                        .padding(.horizontal, 4)
                        .background(Capsule().fill(PickyHubTheme.Colors.danger))
                        .fixedSize()
                        .offset(x: x(now) - 18 * fontScale, y: -22 * fontScale)
                        .accessibilityHidden(true)
                }
                ForEach(labels, id: \.item.id) { label in
                    VStack(alignment: .leading, spacing: 1) {
                        Rectangle().fill(PickyHubTheme.Colors.border).frame(width: 1, height: 5)
                        Text(verbatim: label.item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : label.item.title)
                            .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .lineLimit(1)
                            .frame(maxWidth: label.width, alignment: .leading)
                    }
                    .offset(x: label.x, y: (48 + CGFloat(label.row) * 16) * fontScale)
                    .accessibilityHidden(true)
                }
                ForEach(Array(stride(from: range.lowerBound, through: range.upperBound, by: 2)), id: \.self) { hour in
                    Text(verbatim: String(format: "%02d", hour))
                        .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .regular).monospacedDigit()
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .offset(x: CGFloat(Double(hour - range.lowerBound) / span) * width - 6,
                                y: (52 + CGFloat(labelRowCount) * 16) * fontScale)
                        .accessibilityHidden(true)
                }
            }
        }
        .frame(height: (68 + CGFloat(labelRowCount) * 16) * fontScale)
    }

    private struct BandLabel { let item: PickyCalendarItem; let x: CGFloat; let width: CGFloat; let row: Int }

    /// Titles under the strip, in up to two rows: a title moves to the second row when the first has no room, and is cut where the
    /// next title in its row begins.
    private func labelRows(width: CGFloat, x: (Date) -> CGFloat) -> [BandLabel] {
        let minimum = 56 * fontScale
        var rowEnds: [CGFloat] = [-.infinity, -.infinity]
        var placed: [(item: PickyCalendarItem, x: CGFloat, row: Int)] = []
        for item in timed {
            let start = max(0, x(item.start))
            guard let row = rowEnds.firstIndex(where: { start >= $0 + 6 }) else { continue }
            placed.append((item, start, row))
            rowEnds[row] = start + minimum
        }
        return placed.enumerated().map { index, entry in
            let next = placed[(index + 1)...].first { $0.row == entry.row }?.x ?? width
            return BandLabel(item: entry.item, x: entry.x, width: max(minimum, next - entry.x - 6), row: entry.row)
        }
    }

    /// Measured on the item count alone, so the strip keeps its height while the width settles.
    private var labelRowCount: Int { timed.count > 1 ? 2 : 1 }

    // MARK: Lists

    // The two lists share one height (the taller one's). Each row keeps its own: a row's colored bar would otherwise grow to fill the
    // room the shorter list has left over, and a spacer at the end alone does not stop that.
    private var eventList: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(L10n.t("hub.calendar.day.events", Int64(items.count)))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .bold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            if items.isEmpty {
                Text("hub.calendar.day.noEvents")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            ForEach(allDay + timed) { item in
                row(title: item.title.isEmpty ? L10n.t("hub.calendar.event.untitled") : item.title,
                    time: PickyCalendarItems.listTime(item, on: day, allDay: L10n.t("hub.calendar.allDay"), calendar: calendar), detail: detail(item), bar: item.isMeeting ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.muted,
                    declined: item.response == .declined, selected: item.id == selectedItemID) { open(item) }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(PickyHubCalendarItemChip.accessibilityText(item))
            }
            Spacer(minLength: 0)
        }
        .padding(PickyHubTheme.Spacing.field)
    }

    private var jobList: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.calendar.day.jobs")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .bold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            let rows = jobRows.compactMap { row in row.cells[dayKey].map { (row, $0) } }
            if rows.isEmpty {
                Text("hub.calendar.day.noJobs")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            ForEach(rows, id: \.0.id) { row, cell in
                self.row(title: PickyCronLaneMarks.title(row), detail: PickyCronLaneMarks.daySummary(cell),
                         bar: cell.hasFailure ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.textTertiary,
                         failed: cell.hasFailure) { openCell(row, dayKey, cell) }
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(PickyHubTheme.Spacing.field)
    }

    private func detail(_ item: PickyCalendarItem) -> String {
        [item.isLocal ? L10n.t("hub.calendar.legend.localEvent") : nil, PickyCalendarItems.chipMeta(item)].compactMap { $0 }.joined(separator: " · ")
    }

    private func row(title: String, time: String? = nil, detail: String, bar: Color, declined: Bool = false, failed: Bool = false,
                     selected: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space2) {
                RoundedRectangle(cornerRadius: 1.5).fill(bar).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .strikethrough(declined)
                        .foregroundColor(failed ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                    // The time keeps its full width; what follows it wraps to a second line instead of cutting a time short.
                    HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
                        if let time {
                            Text(verbatim: time).monospacedDigit().lineLimit(1).fixedSize()
                            if !detail.isEmpty { Text(verbatim: "·") }
                        }
                        if !detail.isEmpty { Text(verbatim: detail).lineLimit(2).fixedSize(horizontal: false, vertical: true) }
                    }
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 2)
            .padding(.horizontal, DS.Spacing.space1)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.compact).fill(selected ? PickyHubTheme.Colors.actionTint : Color.clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(title)
    }
}
