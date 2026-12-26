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
                PickyHubUsageLimitsSection(
                    store: usageLimitsStore,
                    accountRunner: dependencies.companionManager.makePiOAuthLoginRunner(),
                    onAccountsChanged: { [weak companion = dependencies.companionManager] in companion?.refreshMainAgentModelOptions() }
                )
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
                        PickyHubStatisticsUsageTab(snapshot: snapshot, identity: dependencies.mainAgentIdentity)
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

struct PickyHubStatisticsUsageTab: View {
    let snapshot: PickyHubStatisticsSnapshot
    /// The main agent's usage carries the name the user gave it.
    @ObservedObject var identity: PickyMainAgentIdentityStore
    let now: Date
    /// The page filter belongs to the rhythm tab, so usage keeps its own window.
    @State private var period: PickyHubUsagePeriod
    @State private var scope: PickyHubUsageScope

    init(
        snapshot: PickyHubStatisticsSnapshot,
        identity: PickyMainAgentIdentityStore,
        now: Date = Date(),
        period: PickyHubUsagePeriod = .default,
        scope: PickyHubUsageScope = .all
    ) {
        self.snapshot = snapshot
        self.identity = identity
        self.now = now
        _period = State(initialValue: period)
        _scope = State(initialValue: scope)
    }

    private var granularity: PickyHubUsageGranularity { period.isHourly ? .hour : .day }

    var body: some View {
        let summary = PickyHubStatisticsAggregator.usageSummary(in: snapshot, usagePeriod: period, scope: scope, now: now)
        let split = PickyHubStatisticsAggregator.usageOwnerSplit(in: snapshot, usagePeriod: period, now: now)
        VStack(alignment: .leading, spacing: 0) {
            header(owners: split.segments.map(\.owner))
            if summary.totalTokens == 0 {
                PickyHubEmptyState(
                    systemImage: "chart.line.uptrend.xyaxis",
                    title: "hub.stats.usage.empty.title",
                    message: "hub.stats.usage.empty.message"
                )
            } else {
                PickyHubUsageSummaryCards(summary: summary)
                if scope == .all, !split.segments.isEmpty {
                    PickyHubUsageOwnerSplitCard(split: split, mainAgentName: identity.displayName)
                        .padding(.top, PickyHubTheme.Spacing.field)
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

    /// Section title with the period and owner switches beside it, or below
    /// it when the content column is too narrow.
    private func header(owners: [PickyHubUsageOwner]) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.field) {
                PickyHubSubsectionTitle(title: period.recentTitleKey)
                Spacer(minLength: 0)
                controls(owners: owners)
            }
            VStack(alignment: .leading, spacing: 0) {
                PickyHubSubsectionTitle(title: period.recentTitleKey)
                controls(owners: owners)
                    .padding(.bottom, 12)
            }
        }
    }

    private func controls(owners: [PickyHubUsageOwner]) -> some View {
        // A selected owner stays listed after a shorter window leaves it without usage.
        var choices: [PickyHubUsageScope] = [.all] + owners.map { .owner($0) }
        if !choices.contains(scope) { choices.append(scope) }
        return HStack(spacing: PickyHubTheme.Spacing.field) {
            periodPicker
            if choices.count > 1 { scopePicker(choices) }
        }
    }

    private var periodPicker: some View {
        Picker(L10n.t("hub.stats.usage.period.accessibility"), selection: $period) {
            ForEach(PickyHubUsagePeriod.allCases, id: \.self) { period in
                Text(verbatim: period.title).tag(period)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }

    /// A menu rather than segments: up to six choices, one of them a user-chosen name.
    private func scopePicker(_ choices: [PickyHubUsageScope]) -> some View {
        Picker(L10n.t("hub.stats.usage.scope.accessibility"), selection: $scope) {
            ForEach(choices, id: \.self) { choice in
                Text(verbatim: choice.title(mainAgentName: identity.displayName)).tag(choice)
            }
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .fixedSize()
    }

    private func usageChart(summary: PickyHubUsageSummary) -> some View {
        let days = chartDays(summary.days)
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: period.isHourly ? "hub.stats.usage.chart.title.hour" : "hub.stats.usage.chart.title")
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Circle().fill(PickyHubTheme.Colors.action).frame(width: 8, height: 8)
                    Text("hub.stats.usage.chart.legend")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                PickyHubUsageLineChart(days: days, granularity: granularity)
            }
            .padding(PickyHubTheme.Spacing.cardInset)
            .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.canvas)
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.stats.usage.costNotice"))
                .padding(.top, PickyHubTheme.Spacing.related)
        }
    }

    private func cacheHitChart(summary: PickyHubUsageSummary) -> some View {
        let days: [PickyHubCacheHitDay]
        if let start = period.startDate(now: now, calendar: .current) {
            days = PickyHubStatisticsAggregator.continuousCacheHitDays(summary.cacheHitDays, start: start, now: now)
        } else {
            days = PickyHubStatisticsAggregator.continuousCacheHitHours(summary.cacheHitDays, now: now)
        }
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: period.isHourly ? "hub.stats.usage.cacheHitChart.title.hour" : "hub.stats.usage.cacheHitChart.title")
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Circle().fill(PickyHubTheme.Colors.action).frame(width: 8, height: 8)
                    Text("hub.stats.usage.cacheHitRate")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                }
                PickyHubCacheHitRateChart(days: days, granularity: granularity)
            }
            .padding(PickyHubTheme.Spacing.cardInset)
            .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.canvas)
        }
    }

    private func chartDays(_ days: [PickyHubUsageDay]) -> [PickyHubUsageDay] {
        if let start = period.startDate(now: now, calendar: .current) {
            return PickyHubStatisticsAggregator.continuousDays(days, start: start, now: now)
        }
        return PickyHubStatisticsAggregator.continuousHours(days, now: now)
    }
}

extension PickyHubUsagePeriod {
    var title: String {
        switch self {
        case .day: L10n.t("hub.stats.usage.period.day")
        case .week: L10n.t("hub.stats.usage.period.week")
        case .month: L10n.t("hub.stats.usage.period.month")
        }
    }

    var recentTitleKey: LocalizedStringKey {
        switch self {
        case .day: "hub.stats.usage.recent.title.day"
        case .week: "hub.stats.usage.recent.title.week"
        case .month: "hub.stats.usage.recent.title"
        }
    }
}

extension PickyHubUsageOwner {
    /// `mainAgentName` is the name the user gave the main agent.
    func title(mainAgentName: String) -> String {
        switch self {
        case .main: mainAgentName
        case .pickle: L10n.t("hub.stats.usage.scope.pickles")
        case .task: L10n.t("hub.stats.usage.scope.task")
        case .cron: L10n.t("hub.stats.usage.scope.cron")
        case .memoryCleanup: L10n.t("hub.stats.usage.scope.memoryCleanup")
        }
    }

    /// Steps of Action Blue, then the neutral `muted`: none of the status
    /// colors, since an owner is not a state. The legend names each one.
    var color: Color {
        switch self {
        case .main: PickyHubTheme.Colors.action.opacity(0.4)
        case .pickle: PickyHubTheme.Colors.action
        case .task: PickyHubTheme.Colors.action.opacity(0.7)
        case .cron: PickyHubTheme.Colors.action.opacity(0.25)
        case .memoryCleanup: PickyHubTheme.Colors.muted
        }
    }
}

extension PickyHubUsageScope {
    func title(mainAgentName: String) -> String {
        switch self {
        case .all: L10n.t("hub.stats.usage.scope.all")
        case .owner(let owner): owner.title(mainAgentName: mainAgentName)
        }
    }
}

/// 전체 only: how the window's tokens divide between owners.
private struct PickyHubUsageOwnerSplitCard: View {
    let split: PickyHubUsageOwnerSplit
    let mainAgentName: String

    private static let segmentSpacing: CGFloat = 2

    var body: some View {
        let segments = split.segments
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            GeometryReader { proxy in
                let widths = Self.widths(for: segments, in: proxy.size.width)
                HStack(spacing: Self.segmentSpacing) {
                    ForEach(Array(segments.enumerated()), id: \.element.id) { index, segment in
                        Rectangle().fill(segment.owner.color)
                            .frame(width: widths[index])
                    }
                }
                .clipShape(Capsule())
            }
            .frame(height: 10)
            .accessibilityHidden(true)
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 140), spacing: PickyHubTheme.Spacing.group, alignment: .topLeading)],
                alignment: .leading,
                spacing: PickyHubTheme.Spacing.field
            ) {
                ForEach(segments) { segment in
                    legend(segment, shareText: shareText(segment.share, segmentCount: segments.count))
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard()
    }

    /// Proportional widths that fill `width`. A segment with any tokens stays
    /// visible even when its share rounds to nothing; the others give up the room.
    static func widths(for segments: [PickyHubUsageOwnerSplit.Segment], in width: CGFloat) -> [CGFloat] {
        guard !segments.isEmpty else { return [] }
        let minimum: CGFloat = 4
        let available = max(0, width - segmentSpacing * CGFloat(segments.count - 1))
        let raw = segments.map { CGFloat($0.share) * available }
        let small = raw.filter { $0 < minimum }.count
        let largeTotal = raw.filter { $0 >= minimum }.reduce(0, +)
        guard small > 0, largeTotal > 0 else { return raw.map { max($0, minimum) } }
        let scale = max(0, available - CGFloat(small) * minimum) / largeTotal
        return raw.map { $0 < minimum ? minimum : $0 * scale }
    }

    /// No owner reads as 0% or 100% while another has usage.
    private func shareText(_ share: Double, segmentCount: Int) -> String {
        if segmentCount > 1, share < 0.005 { return "<1%" }
        if segmentCount > 1, share >= 0.995 { return ">99%" }
        return PickyHubStatisticsPresentation.percent(share)
    }

    private func legend(_ segment: PickyHubUsageOwnerSplit.Segment, shareText: String) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Circle().fill(segment.owner.color).frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                Text(verbatim: segment.owner.title(mainAgentName: mainAgentName))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .lineLimit(1)
            }
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: PickyHubTokenFormatter.string(segment.tokens))
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: shareText)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            .pickyHubSelectableText()
            if let costUsd = segment.costUsd {
                Text(verbatim: L10n.t("hub.stats.usage.cost.approx", PickyHubCostFormatter.string(costUsd)))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .pickyHubSelectableText()
            }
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
            card(
                "hub.stats.usage.total",
                PickyHubTokenFormatter.string(summary.totalTokens),
                detail: summary.costUsd.map { L10n.t("hub.stats.usage.cost.detail", PickyHubCostFormatter.string($0)) }
            )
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
    @State private var contentSize = CGSize(width: 0, height: PickyHubTheme.Layout.tableViewportMaxHeight)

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
                .onGeometryChange(for: CGSize.self) { proxy in
                    CGSize(width: proxy.size.width, height: min(proxy.size.height, PickyHubTheme.Layout.tableViewportMaxHeight))
                } action: { contentSize = $0 }
            })
            .pickyHubTableViewport(contentSize: contentSize)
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
