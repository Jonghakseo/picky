import SwiftUI

/// The jobs lane under the week grid: folded into one line by default, open while something failed. Open, it lists one row per
/// recurring job (and one for the one-time jobs) with what happened each day.
struct PickyHubCronCalendarLaneView: View {
    let lane: PickyCronLane
    let days: [Date]
    let now: Date
    let calendar: Calendar
    @Binding var isExpanded: Bool
    let open: (PickyCronLaneRow, Date, PickyCronLaneCell) -> Void
    let openJob: (PickyCronJobPresentation) -> Void
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        VStack(spacing: 0) {
            header
            if isExpanded {
                GeometryReader { proxy in
                    let nameWidth = min(196 * fontScale, proxy.size.width * 0.3)
                    VStack(spacing: 0) {
                        dayHeader(nameWidth: nameWidth)
                        ForEach(lane.rows) { row in rowView(row, nameWidth: nameWidth) }
                    }
                }
                .frame(height: (22 + CGFloat(lane.rows.count) * 36) * fontScale)
            }
        }
        .background(PickyHubTheme.Colors.surface)
        .overlay(alignment: .top) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-jobs-lane")
    }

    private var header: some View {
        Button { isExpanded.toggle() } label: {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: "repeat").foregroundColor(PickyHubTheme.Colors.textSecondary).accessibilityHidden(true)
                Text(L10n.t("hub.calendar.lane.title", Int64(lane.jobCount)))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(L10n.t("hub.calendar.periodRuns", Int64(lane.runCount)))
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                if lane.failureCount > 0 {
                    Label(L10n.t("hub.calendar.lane.failures", Int64(lane.failureCount)), systemImage: "xmark.octagon.fill")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.danger)
                        .padding(.horizontal, DS.Spacing.space2)
                        .frame(minHeight: 20 * fontScale)
                        .background(Capsule().fill(PickyHubTheme.Colors.dangerTint))
                } else if lane.runCount > 0 {
                    Text("hub.calendar.lane.noFailures").foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if isExpanded { legend }
                HStack(spacing: DS.Spacing.space1) {
                    Text(isExpanded ? "hub.calendar.lane.collapse" : "hub.calendar.lane.expand")
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down").pickyFont(size: 9, weight: .semibold)
                }
                .foregroundColor(PickyHubTheme.Colors.action)
                .fixedSize()
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .lineLimit(1)
            .padding(.horizontal, PickyHubTheme.Spacing.field)
            .frame(minHeight: 40 * fontScale)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue(Text(isExpanded ? "hub.calendar.lane.collapse" : "hub.calendar.lane.expand"))
    }

    private var legend: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                legendItem(PickyCronLaneMarks.symbol(.succeeded), PickyHubTheme.Colors.success, L10n.t("hub.calendar.succeeded"))
                legendItem(PickyCronLaneMarks.symbol(.delivered), PickyCronLaneMarks.deliveredColor, L10n.t("hub.calendar.lane.delivered"))
                legendItem(PickyCronLaneMarks.symbol(.failed), PickyHubTheme.Colors.danger, L10n.t("hub.calendar.failed"))
                legendItem("circle", PickyHubTheme.Colors.textTertiary, L10n.t("hub.calendar.scheduled"))
            }
            EmptyView()
        }
    }

    private func legendItem(_ symbol: String, _ color: Color, _ title: String) -> some View {
        HStack(spacing: 3) {
            Image(systemName: symbol).pickyFont(size: 10, weight: .semibold).foregroundColor(color).accessibilityHidden(true)
            Text(verbatim: title).foregroundColor(PickyHubTheme.Colors.textTertiary)
        }
        .fixedSize()
    }

    private func dayHeader(nameWidth: CGFloat) -> some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: nameWidth)
            ForEach(days, id: \.self) { day in
                let isToday = calendar.isDate(day, inSameDayAs: now)
                Text(day, format: .dateTime.weekday(.abbreviated).day())
                    .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .medium)
                    .foregroundColor(isToday ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                    .frame(maxWidth: .infinity)
            }
        }
        .frame(height: 22 * fontScale)
        .overlay(alignment: .bottom) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
        .accessibilityHidden(true)
    }

    private func rowView(_ row: PickyCronLaneRow, nameWidth: CGFloat) -> some View {
        let failed = row.hasFailure
        return HStack(spacing: 0) {
            Button { if let job = row.job { openJob(job) } } label: {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 4) {
                        if row.job?.blocker != nil {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundColor(PickyHubTheme.Colors.danger).accessibilityHidden(true)
                        }
                        Text(verbatim: PickyCronLaneMarks.title(row))
                            .foregroundColor(failed ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.textPrimary)
                            .lineLimit(1).truncationMode(.tail)
                    }
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                    Text(verbatim: PickyCronLaneMarks.subtitle(row))
                        .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .regular)
                        .foregroundColor(row.job?.blocker == nil ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.danger)
                        .lineLimit(1)
                }
                .padding(.leading, PickyHubTheme.Spacing.field)
                .padding(.trailing, DS.Spacing.space2)
                .frame(width: nameWidth, alignment: .leading)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(row.job == nil)
            .help(PickyCronLaneMarks.title(row))
            ForEach(days, id: \.self) { day in
                let key = calendar.startOfDay(for: day)
                let cell = row.cells[key]
                Group {
                    if let cell {
                        Button { open(row, key, cell) } label: {
                            PickyCronLaneCellMarks(cell: cell)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help(PickyCronLaneMarks.description(cell))
                        .accessibilityLabel(PickyCronLaneMarks.title(row) + ", "
                            + day.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted).locale(LocaleManager.nonisolatedEffectiveLocale))
                            + ", " + PickyCronLaneMarks.description(cell))
                    } else {
                        Circle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 3, height: 3)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .accessibilityHidden(true)
                    }
                }
                .background(calendar.isDate(day, inSameDayAs: now) ? PickyHubTheme.Colors.actionTint.opacity(0.7) : Color.clear)
            }
        }
        .frame(height: 36 * fontScale)
        .background(failed ? PickyHubTheme.Colors.dangerTint : Color.clear)
        .overlay(alignment: .bottom) { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 0.5) }
    }
}

/// What a lane cell shows: a mark and a count per kind of result, failures first.
struct PickyCronLaneCellMarks: View {
    let cell: PickyCronLaneCell

    var body: some View {
        HStack(spacing: 5) {
            if cell.blocked, cell.failed == 0 {
                mark(PickyCronLaneMarks.symbol(.failed), PickyHubTheme.Colors.danger, nil)
            }
            ForEach(PickyCronLaneMarks.counts(cell), id: \.outcome) { entry in
                mark(PickyCronLaneMarks.symbol(entry.outcome), PickyCronLaneMarks.color(entry.outcome), entry.shown)
            }
            if cell.planned > 0 {
                HStack(spacing: 2) {
                    Image(systemName: "circle").pickyFont(size: 10, weight: .semibold)
                    if let shown = PickyCronLaneMarks.plannedCount(cell) { Text(verbatim: "\(shown)") }
                }
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            if cell.offSchedule {
                Text("hub.calendar.lane.offSchedule").foregroundColor(DS.Colors.cautionText)
            } else if cell.checkedOnly, cell.runs == 0, cell.planned == 0 {
                Text("hub.calendar.lane.checkedOnly").foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
        .pickyFont(size: PickyHubTheme.Typography.caption - 2, weight: .semibold)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }

    private func mark(_ symbol: String, _ color: Color, _ count: Int?) -> some View {
        HStack(spacing: 2) {
            Image(systemName: symbol).pickyFont(size: 11, weight: .semibold)
            if let count { Text(verbatim: "\(count)") }
        }
        .foregroundColor(color)
    }
}

enum PickyCronLaneMarks {
    /// A run handed to a session reads as information, not as a success: what came of it is in that conversation.
    static let deliveredColor = DS.Colors.info

    struct Count: Equatable {
        let outcome: PickyCronRunOutcome
        let count: Int
        /// The number next to the mark; a lone run shows the mark only.
        let shown: Int?
    }

    /// Failed, then completed, sent, and unknown runs. With one kind of result a single run shows no number; with several kinds
    /// every mark has its number, so `✓1 ↳2` is never read as one run.
    static func counts(_ cell: PickyCronLaneCell) -> [Count] {
        let raw: [(PickyCronRunOutcome, Int)] = [(.failed, cell.failed), (.succeeded, cell.succeeded), (.delivered, cell.delivered), (.executed, cell.executed)]
        let present = raw.filter { $0.1 > 0 }
        let several = present.count > 1 || cell.planned > 0
        return present.map { Count(outcome: $0.0, count: $0.1, shown: several || $0.1 > 1 ? $0.1 : nil) }
    }

    /// Planned runs of a job that checks every few minutes number in the dozens and say nothing; only a few are counted.
    static func plannedCount(_ cell: PickyCronLaneCell) -> Int? {
        (2...9).contains(cell.planned) ? cell.planned : nil
    }

    static func symbol(_ outcome: PickyCronRunOutcome) -> String {
        switch outcome {
        case .succeeded: "checkmark.circle.fill"
        case .failed: "xmark.octagon.fill"
        case .delivered: "arrow.turn.down.right"
        case .executed: "clock.arrow.circlepath"
        }
    }

    static func color(_ outcome: PickyCronRunOutcome) -> Color {
        switch outcome {
        case .succeeded: PickyHubTheme.Colors.success
        case .failed: PickyHubTheme.Colors.danger
        case .delivered: deliveredColor
        case .executed: PickyHubTheme.Colors.textTertiary
        }
    }

    static func label(_ outcome: PickyCronRunOutcome) -> String {
        switch outcome {
        case .succeeded: L10n.t("hub.calendar.succeeded")
        case .failed: L10n.t("hub.calendar.failed")
        case .delivered: L10n.t("hub.calendar.lane.delivered")
        case .executed: L10n.t("hub.calendar.executed")
        }
    }

    static func symbol(event: PickyCronCalendarOccurrence) -> String {
        if let outcome = PickyCronRunOutcome(event) { return symbol(outcome) }
        return event.job.blocker == nil ? "circle" : "exclamationmark.triangle"
    }

    static func status(_ event: PickyCronCalendarOccurrence) -> String {
        if let outcome = PickyCronRunOutcome(event) { return label(outcome) }
        return L10n.t(event.job.blocker == nil ? "hub.calendar.scheduled" : "hub.calendar.blocked")
    }

    static func title(_ row: PickyCronLaneRow) -> String {
        switch row.kind {
        case .job(let job): job.displayName
        case .oneTime(let count): L10n.t("hub.calendar.lane.oneTime", Int64(count))
        }
    }

    static func subtitle(_ row: PickyCronLaneRow) -> String {
        switch row.kind {
        case .job(let job): job.blocker.map(PickyCronBlockerPresentation.short) ?? PickyCronCalendarPresentation.schedule(job)
        case .oneTime: L10n.t("hub.calendar.once")
        }
    }

    /// The cell in words, for the tooltip and VoiceOver: `Completed 2, Scheduled 1`.
    static func description(_ cell: PickyCronLaneCell) -> String {
        var parts = counts(cell).map { label($0.outcome) + " " + String($0.count) }
        if cell.blocked { parts.insert(L10n.t("hub.calendar.blocked"), at: 0) }
        if cell.planned > 0 { parts.append(L10n.t("hub.calendar.scheduled") + " " + String(cell.planned)) }
        if cell.offSchedule { parts.append(L10n.t("hub.calendar.lane.offSchedule.help")) }
        if cell.checkedOnly, cell.runs == 0 { parts.append(L10n.t("hub.calendar.lane.checkedOnly.help")) }
        return parts.joined(separator: ", ")
    }

    /// A job's day in one line for the day view: each time when there are a few, otherwise the span and the counts.
    static func daySummary(_ cell: PickyCronLaneCell) -> String {
        let clock: (Date) -> String = { PickyCalendarItems.clock($0) }
        let sorted = cell.occurrences.sorted { $0.date < $1.date }
        if !sorted.isEmpty, sorted.count <= 3 {
            var parts = sorted.map { occurrence -> String in
                let word = PickyCronRunOutcome(occurrence).map(label) ?? L10n.t(occurrence.job.blocker == nil ? "hub.calendar.scheduled" : "hub.calendar.blocked")
                return clock(occurrence.date) + " " + word
            }
            if cell.offSchedule { parts.append(L10n.t("hub.calendar.lane.offSchedule")) }
            return parts.joined(separator: " · ")
        }
        var parts: [String] = []
        let runs = sorted.filter { $0.kind == .actual }
        if let first = runs.first, let last = runs.last {
            parts.append(first.date == last.date ? clock(first.date) : clock(first.date) + "–" + clock(last.date))
        }
        parts += counts(cell).map { label($0.outcome) + " " + String($0.count) }
        if cell.planned > 0 { parts.append(L10n.t("hub.calendar.scheduled") + " " + String(cell.planned)) }
        if parts.isEmpty, cell.checkedOnly { parts.append(L10n.t("hub.calendar.lane.checkedOnly.help")) }
        if parts.isEmpty, cell.blocked { parts.append(L10n.t("hub.calendar.blocked")) }
        return parts.joined(separator: " · ")
    }
}
