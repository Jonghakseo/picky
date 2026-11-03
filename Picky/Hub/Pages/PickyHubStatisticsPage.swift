//
//  PickyHubStatisticsPage.swift
//  Picky
//

import SwiftUI

struct PickyHubStatisticsPage: View {
    let dependencies: PickyHubDependencies
    @EnvironmentObject private var statisticsStore: PickyHubStatisticsStore
    @State private var selectedTab: PickyHubStatisticsTab = .rhythm

    /// Not observed here; see `onPickyHubNavigatorChange`.
    private var navigator: PickyHubNavigator { dependencies.navigator }

    var body: some View {
        ScrollViewReader { proxy in
            PickyHubPageScroll(page: .statistics) {
                VStack(alignment: .leading, spacing: 0) {
                    PickyHubPageHeader(title: PickyHubPage.statistics.titleKey, subtitle: "hub.page.statistics.subtitle")
                    tabs
                    content
                }
            }
            .onAppear {
                statisticsStore.refreshIfNeeded()
                consumeNavigation(proxy: proxy)
            }
            .onPickyHubNavigatorChange(of: \.pendingStatisticsTab) { _, _ in
                consumeNavigation(proxy: proxy)
            }
            .onPickyHubNavigatorChange(of: \.pendingStatisticsAnchor) { _, _ in
                consumeNavigation(proxy: proxy)
            }
        }
    }

    private var tabs: some View {
        HStack(spacing: PickyHubTheme.Spacing.field) {
            ForEach(PickyHubStatisticsTab.allCases) { tab in
                statisticsTab(tab)
            }
            Spacer(minLength: 0)
        }
        .overlay(alignment: .bottom) { Divider().overlay(PickyHubTheme.Colors.border) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("hub.stats.tabs.accessibility"))
        .onMoveCommand { direction in
            let all = PickyHubStatisticsTab.allCases
            guard let index = all.firstIndex(of: selectedTab) else { return }
            switch direction {
            case .left where index > all.startIndex: selectedTab = all[all.index(before: index)]
            case .right where index < all.index(before: all.endIndex): selectedTab = all[all.index(after: index)]
            default: break
            }
        }
    }

    private func statisticsTab(_ tab: PickyHubStatisticsTab) -> some View {
        let selected = selectedTab == tab
        return Button { selectedTab = tab } label: {
            Text(tab.titleKey)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                .foregroundColor(selected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textTertiary)
                .lineLimit(1)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight, alignment: .bottom)
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .padding(.bottom, PickyHubTheme.Spacing.related)
                .overlay(alignment: .bottom) {
                    if selected { Rectangle().fill(PickyHubTheme.Colors.action).frame(height: 2) }
                }
        }
        .buttonStyle(.plain)
        .contentShape(Rectangle())
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityLabel(Text(tab.titleKey))
    }

    @ViewBuilder
    private var content: some View {
        VStack(alignment: .leading, spacing: 0) {
            if selectedTab == .usage, let usageLimitsStore = dependencies.usageLimitsStore {
                PickyHubUsageLimitsSection(store: usageLimitsStore)
                    .padding(.top, PickyHubTheme.Spacing.group)
                    .id(PickyHubStatisticsAnchor.planLimits.rawValue)
            }
            switch statisticsStore.state {
            case .idle, .loading:
                PickyHubLoadingRow(message: "hub.stats.loading")
                    .padding(.top, PickyHubTheme.Spacing.group)
            case .failed(let message):
                PickyHubInlineStatus(tone: .error, message: message, actionTitle: "hub.common.retry") {
                    statisticsStore.refresh()
                }
                .padding(.top, PickyHubTheme.Spacing.group)
            case .loaded(let snapshot):
                Group {
                    switch selectedTab {
                    case .rhythm:
                        PickyHubStatisticsRhythmTab(snapshot: snapshot, onGoDashboard: {
                            navigator.select(.dashboard)
                        })
                    case .badges:
                        PickyHubStatisticsBadgesTab(snapshot: snapshot)
                    case .hallOfFame:
                        PickyHubStatisticsHallOfFameTab(
                            snapshot: snapshot,
                            canOpen: canOpenPickle,
                            onOpen: openPickle
                        )
                    case .usage:
                        PickyHubStatisticsUsageTab(snapshot: snapshot)
                    }
                }
                .padding(.top, PickyHubTheme.Spacing.group)
                refreshFooter
            }
        }
    }

    private var refreshFooter: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if let date = statisticsStore.lastRefreshedAt {
                Text(PickyHubStatisticsPresentation.updatedDescription(date))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            PickyHubTextLink(title: "hub.stats.refresh") {
                statisticsStore.refresh()
                if selectedTab == .usage { dependencies.usageLimitsStore?.refresh() }
            }
        }
        .padding(.top, PickyHubTheme.Spacing.group)
    }

    private func canOpenPickle(_ id: String) -> Bool {
        dependencies.pickleOpener.canOpen(id)
    }

    private func openPickle(_ id: String) {
        dependencies.pickleOpener.open(id)
    }

    private func consumeNavigation(proxy: ScrollViewProxy) {
        if let tab = navigator.pendingStatisticsTab {
            selectedTab = tab
            navigator.pendingStatisticsTab = nil
        }
        guard let anchor = navigator.pendingStatisticsAnchor else { return }
        navigator.pendingStatisticsAnchor = nil
        selectedTab = anchor.tab
        DispatchQueue.main.async {
            withAnimation(PickyHubTheme.Motion.page) {
                proxy.scrollTo(anchor.rawValue, anchor: .top)
            }
        }
    }
}

extension PickyHubStatisticsTab {
    var titleKey: LocalizedStringKey {
        switch self {
        case .rhythm: "hub.stats.tab.rhythm"
        case .badges: "hub.stats.tab.badges"
        case .hallOfFame: "hub.stats.tab.hallOfFame"
        case .usage: "hub.stats.tab.usage"
        }
    }
}

private struct PickyHubStatisticsUsageTab: View {
    /// The page filter belongs to the rhythm tab, so usage keeps one fixed window.
    static let dayCount = 30

    let snapshot: PickyHubStatisticsSnapshot
    var now = Date()
    @State private var scope: PickyHubUsageScope = .all

    private var start: Date {
        let calendar = Calendar.current
        return calendar.date(byAdding: .day, value: -(Self.dayCount - 1), to: calendar.startOfDay(for: now)) ?? now
    }

    var body: some View {
        let summary = PickyHubStatisticsAggregator.usageSummary(in: snapshot, start: start, scope: scope, now: now)
        VStack(alignment: .leading, spacing: 0) {
            header
            if summary.totalTokens == 0 {
                PickyHubEmptyState(
                    systemImage: "chart.line.uptrend.xyaxis",
                    title: "hub.stats.usage.empty.title",
                    message: "hub.stats.usage.empty.message"
                )
            } else {
                PickyHubUsageSummaryCards(summary: summary)
                if scope == .all {
                    let split = PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, start: start, now: now)
                    if split.totalTokens > 0 {
                        PickyHubUsageOwnerSplitCard(split: split)
                            .padding(.top, PickyHubTheme.Spacing.field)
                    }
                }
                if summary.excludesUnsplitCache {
                    PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.stats.usage.cacheHitRate.unsplitNotice"))
                        .padding(.top, PickyHubTheme.Spacing.related)
                }
                usageChart(summary: summary)
                    .padding(.top, PickyHubTheme.Spacing.group)
                if summary.cacheHitRate != nil {
                    cacheHitChart(summary: summary)
                        .padding(.top, PickyHubTheme.Spacing.group)
                }
                PickyHubModelUsageTable(models: summary.models)
                    .padding(.top, PickyHubTheme.Spacing.group)
            }
        }
    }

    /// Section title with the 전체 / 메인 에이전트 / 피클 switch beside it,
    /// or below it when the content column is too narrow.
    private var header: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.field) {
                PickyHubSubsectionTitle(title: "hub.stats.usage.recent.title")
                Spacer(minLength: 0)
                scopePicker
            }
            VStack(alignment: .leading, spacing: 0) {
                PickyHubSubsectionTitle(title: "hub.stats.usage.recent.title")
                scopePicker
                    .padding(.bottom, 12)
            }
        }
    }

    private var scopePicker: some View {
        Picker(L10n.t("hub.stats.usage.scope.accessibility"), selection: $scope) {
            ForEach(PickyHubUsageScope.allCases, id: \.self) { scope in
                Text(verbatim: scope.title).tag(scope)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }

    private func usageChart(summary: PickyHubUsageSummary) -> some View {
        let days = PickyHubStatisticsAggregator.continuousDays(summary.days, start: start, now: now)
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "hub.stats.usage.chart.title")
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Circle().fill(PickyHubTheme.Colors.action).frame(width: 8, height: 8)
                    Text("hub.stats.usage.chart.legend")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                PickyHubUsageLineChart(days: days)
            }
            .padding(PickyHubTheme.Spacing.cardInset)
            .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.canvas)
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.stats.usage.costNotice"))
                .padding(.top, PickyHubTheme.Spacing.related)
        }
    }

    private func cacheHitChart(summary: PickyHubUsageSummary) -> some View {
        let days = PickyHubStatisticsAggregator.continuousCacheHitDays(summary.cacheHitDays, start: start, now: now)
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "hub.stats.usage.cacheHitChart.title")
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Circle().fill(PickyHubTheme.Colors.action).frame(width: 8, height: 8)
                    Text("hub.stats.usage.cacheHitRate")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                PickyHubCacheHitRateChart(days: days)
            }
            .padding(PickyHubTheme.Spacing.cardInset)
            .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.canvas)
        }
    }
}

extension PickyHubUsageScope {
    var title: String {
        switch self {
        case .all: L10n.t("hub.stats.usage.scope.all")
        case .main: L10n.t("hub.stats.usage.scope.main")
        case .pickles: L10n.t("hub.stats.usage.scope.pickles")
        }
    }
}

/// 전체 only: how the window's tokens divide between the main agent and Pickles.
private struct PickyHubUsageOwnerSplitCard: View {
    let split: PickyHubUsageOwnerSplit

    private static let mainColor = PickyHubTheme.Colors.action.opacity(0.4)
    private static let pickleColor = PickyHubTheme.Colors.action

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            GeometryReader { proxy in
                HStack(spacing: split.mainTokens > 0 && split.pickleTokens > 0 ? 2 : 0) {
                    Rectangle().fill(Self.mainColor)
                        .frame(width: mainWidth(in: proxy.size.width))
                    Rectangle().fill(Self.pickleColor)
                }
                .clipShape(Capsule())
            }
            .frame(height: 10)
            .accessibilityHidden(true)
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.group) {
                legend(color: Self.mainColor, title: PickyHubUsageScope.main.title, tokens: split.mainTokens, share: split.mainShare)
                legend(color: Self.pickleColor, title: PickyHubUsageScope.pickles.title, tokens: split.pickleTokens, share: split.pickleShare)
                Spacer(minLength: 0)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard()
    }

    /// A side with any tokens stays visible even when its share rounds to nothing.
    private func mainWidth(in width: CGFloat) -> CGFloat {
        let minimum: CGFloat = 4
        let proportional = width * split.mainShare
        guard split.mainTokens > 0 else { return 0 }
        guard split.pickleTokens > 0 else { return width }
        return min(max(proportional, minimum), width - minimum)
    }

    /// Neither side reads as 0% or 100% while both have usage.
    private func shareText(_ share: Double, tokens: Int) -> String {
        let bothUsed = split.mainTokens > 0 && split.pickleTokens > 0
        if bothUsed, share < 0.005 { return "<1%" }
        if bothUsed, share >= 0.995 { return ">99%" }
        return PickyHubStatisticsPresentation.percent(share)
    }

    private func legend(color: Color, title: String, tokens: Int, share: Double) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Circle().fill(color).frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: PickyHubTokenFormatter.string(tokens))
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: shareText(share, tokens: tokens))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            .pickyHubSelectableText()
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PickyHubUsageSummaryCards: View {
    let summary: PickyHubUsageSummary
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: PickyHubTheme.Spacing.field), count: PickyHubGridPolicy.columnCount(
            for: contentWidth / fontScale,
            maximum: 4,
            spacing: PickyHubTheme.Spacing.field,
            itemCount: 4
        ))
        LazyVGrid(columns: columns, spacing: PickyHubTheme.Spacing.field) {
            card("hub.stats.usage.total", PickyHubTokenFormatter.string(summary.totalTokens))
            card("hub.stats.usage.input", PickyHubTokenFormatter.string(summary.inputTokens))
            card("hub.stats.usage.output", PickyHubTokenFormatter.string(summary.outputTokens))
            card(
                "hub.stats.usage.cacheHitRate",
                PickyHubStatisticsPresentation.percent(summary.cacheHitRate),
                detail: summary.cacheHitRate == nil ? nil : L10n.t(
                    "hub.stats.usage.cacheHitRate.detail",
                    PickyHubTokenFormatter.string(summary.cache.readTokens),
                    PickyHubTokenFormatter.string(summary.cache.writeTokens)
                )
            )
        }
    }

    private func card(_ label: LocalizedStringKey, _ value: String, detail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(label)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickyHubSelectableText()
            Text(value)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                .tracking(-1)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .pickyHubSelectableText()
            if let detail {
                Text(detail)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .pickyHubSelectableText()
            }
        }
        .frame(maxWidth: .infinity, minHeight: 96, alignment: .leading)
        .padding(PickyHubTheme.Spacing.cardInset)
        .pickyHubCard()
    }
}

private struct PickyHubModelUsageTable: View {
    let models: [PickyHubModelUsage]
    @State private var viewportHeight = PickyHubTheme.Layout.tableViewportMaxHeight

    private enum Width {
        static let model: CGFloat = 170
        static let provider: CGFloat = 116
        static let input: CGFloat = 80
        static let output: CGFloat = 92
        static let cache: CGFloat = 132
        static let hitRate: CGFloat = 70
        static let total = model + provider + input + output + cache + hitRate + DS.Spacing.space4 * 5
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "hub.stats.usage.models.title")
            // Its own hosting view: otherwise each page scroll frame re-runs
            // the lazy table's layout from the enclosing page scroll view.
            PickyHubIsolatedHost(content: ScrollView([.horizontal, .vertical], showsIndicators: true) {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                    Section {
                        ForEach(models) { model in
                            VStack(spacing: 0) {
                                HStack(spacing: DS.Spacing.space4) {
                                    cell(model.model, width: Width.model, primary: true)
                                    cell(model.provider, width: Width.provider)
                                    cell(PickyHubTokenFormatter.string(model.inputTokens), width: Width.input, number: true)
                                    cell(PickyHubTokenFormatter.string(model.outputTokens), width: Width.output, number: true)
                                    cell(cacheReadWrite(model.cache), width: Width.cache, number: true)
                                    cell(
                                        PickyHubStatisticsPresentation.percent(model.cache.hitRate),
                                        width: Width.hitRate,
                                        number: true,
                                        emphasized: model.cache.hitRate != nil
                                    )
                                }
                                if model.id != models.last?.id { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
                            }
                        }
                    } header: {
                        VStack(spacing: 0) {
                            HStack(spacing: DS.Spacing.space4) {
                                heading("hub.stats.usage.models.model", width: Width.model)
                                heading("hub.stats.usage.models.provider", width: Width.provider)
                                heading("hub.stats.usage.models.input", width: Width.input, number: true)
                                heading("hub.stats.usage.models.output", width: Width.output, number: true)
                                heading("hub.stats.usage.models.cacheReadWrite", width: Width.cache, number: true)
                                heading("hub.stats.usage.models.hitRate", width: Width.hitRate, number: true)
                            }
                            Divider().overlay(PickyHubTheme.Colors.borderSoft)
                        }
                        .background(PickyHubTheme.Colors.surface)
                    }
                }
                .frame(width: Width.total)
                .padding(.horizontal, PickyHubTheme.Spacing.cardInset)
                // Clamp before observing: lazy height estimates may change as
                // rows mount, but a full viewport must not invalidate on scroll.
                .onGeometryChange(for: CGFloat.self) { proxy in
                    min(proxy.size.height, PickyHubTheme.Layout.tableViewportMaxHeight)
                } action: { viewportHeight = $0 }
            })
            .frame(height: viewportHeight)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(radius: PickyHubTheme.Radius.card)
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.stats.usage.cacheHitRate.footnote"))
                .padding(.top, PickyHubTheme.Spacing.related)
        }
    }

    private func cacheReadWrite(_ cache: PickyHubCacheUsage) -> String {
        guard cache.hitRate != nil else { return PickyHubStatisticsPresentation.percent(nil) }
        return "\(PickyHubTokenFormatter.string(cache.readTokens)) / \(PickyHubTokenFormatter.string(cache.writeTokens))"
    }

    private func heading(_ title: LocalizedStringKey, width: CGFloat, number: Bool = false) -> some View {
        Text(title)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .frame(width: width, height: 36, alignment: number ? .trailing : .leading)
            .pickyHubSelectableText()
    }

    private func cell(_ value: String, width: CGFloat, primary: Bool = false, number: Bool = false, emphasized: Bool = false) -> some View {
        Text(value)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: primary || emphasized ? .medium : .regular)
            .foregroundColor(primary || emphasized ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
            .monospacedDigit()
            .lineLimit(primary ? nil : 1)
            .fixedSize(horizontal: false, vertical: primary)
            .frame(width: width, alignment: number ? .trailing : .leading)
            .frame(minHeight: 42)
            .pickyHubSelectableText(primary)
            .help(value)
    }
}
