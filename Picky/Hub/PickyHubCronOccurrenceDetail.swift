import AppKit
import SwiftUI

/// The calendar explains when; the detail explains what the job is instructed to do.
struct PickyHubCronOccurrenceDetail: View {
    let occurrence: PickyCronCalendarOccurrence
    var prompt: PickyCronPromptReadResult = .missing
    var isHistoricalPrompt = false
    /// Offered when the job cannot run (`job.blocker`). Absent where nothing can act.
    var recovery: PickyCronJobRecoveryActions? = nil
    /// `nil` fills the side panel; the popover keeps a fixed width.
    var width: CGFloat? = 560
    /// The instructions scroll inside this height; `nil` lets them run in the panel's own scroll.
    var promptHeight: CGFloat? = 320
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                if let outcome = PickyCronRunOutcome(occurrence) {
                    Label(PickyCronLaneMarks.label(outcome), systemImage: PickyCronLaneMarks.symbol(outcome))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(PickyCronLaneMarks.color(outcome))
                }
                Text(verbatim: occurrence.job.displayName)
                    .textSelection(.enabled)
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .fixedSize(horizontal: false, vertical: true)
                if occurrence.job.displayName != occurrence.job.name {
                    Text(verbatim: occurrence.job.name)
                        .textSelection(.enabled)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Label {
                    Text(verbatim: occurrence.date.formatted(.dateTime.month().day().weekday().locale(LocaleManager.nonisolatedEffectiveLocale))
                         + " " + PickyCalendarItems.clock(occurrence.date))
                } icon: { Image(systemName: "calendar") }
                Label(PickyCronCalendarPresentation.schedule(occurrence.job), systemImage: "repeat")
            }
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            if let blocker = occurrence.job.blocker {
                PickyHubCronBlockerDetail(job: occurrence.job, blocker: blocker, recovery: recovery)
            }
            Divider()
            HStack {
                Text(isHistoricalPrompt ? "hub.calendar.historicalInstructions" : "hub.calendar.instructions")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                Spacer()
                if case .loaded(let text) = prompt {
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(text, forType: .string)
                    } label: { Image(systemName: "doc.on.doc") }
                    .buttonStyle(.borderless)
                    .help(L10n.t("hub.calendar.copyInstructions"))
                    .accessibilityLabel(Text("hub.calendar.copyInstructions"))
                }
            }
            promptContent
            if let rule = occurrence.job.schedule {
                DisclosureGroup("hub.calendar.rawRule") {
                    Text(rule).monospaced().textSelection(.enabled)
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(width: width)
        .frame(maxWidth: width ?? .infinity, alignment: .leading)
    }

    @ViewBuilder private var promptContent: some View {
        switch prompt {
        case .loaded(let text):
            let body = Text(text)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let promptHeight {
                ScrollView { body }
                    .defaultScrollAnchor(.top)
                    .frame(height: promptHeight * min(fontScale, 1.2))
                    .id(occurrence.id)
            } else {
                body
            }
        case .missing:
            promptError("hub.calendar.promptMissing")
        case .tooLarge:
            promptError("hub.calendar.promptTooLarge")
        case .unsafePath:
            promptError("hub.calendar.promptUnsafe")
        case .unreadable:
            promptError("hub.calendar.promptUnreadable")
        }
    }

    private func promptError(_ key: LocalizedStringKey) -> some View {
        Label(key, systemImage: "exclamationmark.triangle")
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
