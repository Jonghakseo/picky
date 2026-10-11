//
//  PickyHubGuidesPage.swift
//  Picky
//

import SwiftUI

struct PickyHubGuidesPage: View {
    let dependencies: PickyHubDependencies
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale
    @FocusState private var focusedGuideID: String?
    @State private var entries: [PickyHubGuideEntry] = []

    var body: some View {
        PickyHubPageScroll(page: .guides) {
            PickyHubPageHeader(title: PickyHubPage.guides.titleKey, subtitle: "hub.page.guides.subtitle")

            if entries.isEmpty {
                PickyHubEmptyState(
                    systemImage: "book.closed",
                    title: "hub.guides.empty.title",
                    message: "hub.guides.empty.message"
                )
            } else {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.group) {
                    ForEach(sections, id: \.id) { section in
                        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                            if let titleKey = section.titleKey {
                                Text(LocalizedStringKey(titleKey))
                                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                                    .accessibilityAddTraits(.isHeader)
                            }
                            grid(section.entries)
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(Text("hub.guides.feed.accessibilityLabel"))
            }
        }
        .onAppear {
            if entries.isEmpty { entries = PickyHubGuideCatalog.load() }
        }
    }

    private struct Section {
        let id: String
        let titleKey: String?
        let entries: [PickyHubGuideEntry]
    }

    /// Updates first, then one section per guide level, in catalog order.
    /// Sections follow `kind`; a guide without a level gets an untitled
    /// section at the end instead of passing for an update.
    private var sections: [Section] {
        var result: [Section] = []
        let updates = entries.filter { $0.kind == .update }
        if !updates.isEmpty {
            result.append(Section(id: "updates", titleKey: "hub.guides.section.updates", entries: updates))
        }
        for level in PickyHubGuideEntry.Level.allCases {
            let items = entries.filter { $0.kind == .guide && $0.level == level }
            if !items.isEmpty { result.append(Section(id: level.rawValue, titleKey: level.titleKey, entries: items)) }
        }
        let unleveled = entries.filter { $0.kind == .guide && $0.level == nil }
        if !unleveled.isEmpty { result.append(Section(id: "guides", titleKey: nil, entries: unleveled)) }
        return result
    }

    private func grid(_ items: [PickyHubGuideEntry]) -> some View {
        LazyVGrid(columns: columns, spacing: PickyHubTheme.Spacing.field) {
            ForEach(items) { entry in
                PickyHubGuideCardView(
                    entry: entry,
                    isFocused: focusedGuideID == entry.id,
                    action: { present(entry) }
                )
                .focused($focusedGuideID, equals: entry.id)
            }
        }
    }

    private var columns: [GridItem] {
        Array(
            repeating: GridItem(.flexible(minimum: PickyHubTheme.Layout.cardMinWidth * fontScale), spacing: PickyHubTheme.Spacing.field),
            count: PickyHubGridPolicy.columnCount(
                for: contentWidth,
                maximum: 2,
                minimumCardWidth: PickyHubTheme.Layout.cardMinWidth * fontScale,
                spacing: PickyHubTheme.Spacing.field
            )
        )
    }

    private func present(_ entry: PickyHubGuideEntry) {
        focusedGuideID = entry.id
        modalHost.present(width: 720, accessibilityLabel: entry.title.resolved(for: LocaleManager.shared.effectiveLocale), onDismiss: {
            focusedGuideID = entry.id
        }) {
            PickyHubGuideViewerDialog(entry: entry)
        }
    }
}
