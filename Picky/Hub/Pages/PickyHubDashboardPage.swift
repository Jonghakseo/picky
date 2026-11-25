//
//  PickyHubDashboardPage.swift
//  Picky
//

import AppKit
import SwiftUI

struct PickyHubDashboardPage: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var permissions: PickyPermissionMonitor
    @ObservedObject private var mainConversation: PickyMainAgentConversationStore
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    /// Only called, never observed, so a hidden dashboard does not re-render on page switches.
    private var navigator: PickyHubNavigator { dependencies.navigator }
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @EnvironmentObject private var statisticsStore: PickyHubStatisticsStore
    @EnvironmentObject private var quickStartLauncher: PickyHubQuickStartLauncher
    @EnvironmentObject private var pluginCatalog: PickyHubPluginCatalogViewModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shellCommandStatus: ShellCommandInstaller.InstallStatus = .notInstalled
    @State private var guides = PickyHubGuideCatalog.load()
    @State private var guideFrames: [Int: CGRect] = [:]
    @State private var guideViewportWidth: CGFloat = 0
    @State private var shareFeedback: String?
    @StateObject private var summary: PickyHubDashboardSummaryStore
    @FocusState private var focusedDashboardControl: String?

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _permissions = ObservedObject(wrappedValue: dependencies.permissions)
        _mainConversation = ObservedObject(wrappedValue: dependencies.companionManager.mainConversation)
        _identity = ObservedObject(wrappedValue: dependencies.mainAgentIdentity)
        _summary = StateObject(wrappedValue: PickyHubDashboardSummaryStore(dependencies: dependencies))
    }

    private var needsPrerequisitesCard: Bool {
        if case .installedStale = shellCommandStatus { return true }
        return !permissions.allGranted || mainConversation.hasNoUsableModels
    }

    var body: some View {
        PickyHubPageScroll(page: .dashboard) {
            VStack(alignment: .leading, spacing: 0) {
                greetingCard

                // Independent of permissions and accounts. It stays until a name
                // (or the default) is saved; closing the Hub does not complete it.
                if identity.needsNameSetup {
                    mainAgentNameCard
                        .padding(.top, PickyHubTheme.Spacing.field)
                }

                if let daemonHealthStore = dependencies.daemonHealthStore {
                    PickyHubDaemonHealthSection(store: daemonHealthStore)
                }

                PickyHubDashboardUpdateCard(updaterController: dependencies.updaterController)
                .padding(.top, PickyHubTheme.Spacing.field)

                if needsPrerequisitesCard {
                    prerequisitesCard
                        .padding(.top, PickyHubTheme.Layout.sectionSpacing)
                }

                if let loginItemController = dependencies.loginItemController {
                    PickyHubLoginItemFirstRunCard(controller: loginItemController, permissionsGranted: permissions.allGranted)
                }

                if !summary.attention.isEmpty {
                    PickyHubDashboardAttentionCard(
                        items: summary.attention,
                        mainAgentName: identity.displayName,
                        onAction: openAttention
                    )
                    .padding(.top, PickyHubTheme.Spacing.field)
                }

                activityHabitSection
                    .padding(.top, PickyHubTheme.Layout.sectionSpacing)
                PickyHubDashboardUpcomingCard(
                    upcoming: summary.upcoming,
                    now: Date(),
                    onShowCalendar: { navigator.select(.calendar) }
                )
                .padding(.top, PickyHubTheme.Spacing.field)
                guidesSection
                    .padding(.top, PickyHubTheme.Layout.sectionSpacing)

                if let remoteAccess = dependencies.remoteAccess {
                    PickyHubDashboardRemoteRow(controller: remoteAccess) {
                        navigator.select(.remote)
                    }
                }

                quickStartSection
                    .padding(.top, PickyHubTheme.Layout.sectionSpacing)
                pluginsSection
                    .padding(.top, PickyHubTheme.Layout.sectionSpacing)
                shareRow
                    .padding(.top, PickyHubTheme.Spacing.group)
            }
        }
        .pickyHubTaskWhileActive(.dashboard) {
            await summary.refreshWhileActive()
        }
        .onAppear {
            statisticsStore.refreshIfNeeded()
            pluginCatalog.refresh()
            refreshShellCommandStatus()
            guides = PickyHubGuideCatalog.load()
            // Ask only until a non-empty list arrived: an account connected in
            // Settings clears the setup row the next time the Dashboard opens.
            if !mainConversation.hasLoadedModelOptions || mainConversation.modelOptions.isEmpty {
                dependencies.companionManager.refreshMainAgentModelOptions()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .pickyShellCommandStatusDidChange)) { _ in
            refreshShellCommandStatus()
        }
    }

    private var greetingCard: some View {
        let now = Date()
        let locale = LocaleManager.shared.effectiveLocale
        let base = PickyHubDashboardPresentation.greeting(
            date: PickyHubDashboardPresentation.greetingClock(),
            locale: locale
        )
        let todayCount = statisticsStore.state.snapshot.map {
            PickyHubDashboardSummaryPolicy.todayCount(records: $0.records, now: now)
        } ?? 0
        let subtitle = PickyHubDashboardSummaryPolicy.greetingSummary(
            todayCount: todayCount,
            attentionCount: summary.attention.count,
            nextRun: summary.upcoming.first,
            nextRunTime: { PickyHubDashboardSummaryPolicy.runTime($0, now: now, locale: locale) }
        )
        let greeting = PickyHubDashboardPresentation.Greeting(title: base.title, subtitle: subtitle ?? base.subtitle)
        return HStack(spacing: PickyHubTheme.Spacing.field) {
            PickyThemeGlyph(slot: .hubSymbol, tint: PickyHubTheme.Colors.brand)
                .frame(width: 48, height: 48)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(greeting.title)
                    .pickyFont(size: PickyHubTheme.Typography.greetingTitle, weight: .semibold)
                    .tracking(-0.5)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text(greeting.subtitle)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .pickyHubSelectableText()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.canvas)
        .accessibilityElement(children: .combine)
    }

    private var mainAgentNameCard: some View {
        PickyMainAgentNameEditor(identity: identity, style: .onboarding)
            .padding(PickyHubTheme.Spacing.cardInset)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.card)
            .accessibilityElement(children: .contain)
    }

    private var prerequisitesCard: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.group) {
            if case .installedStale = shellCommandStatus {
                ViewThatFits(in: .horizontal) {
                    staleShellCommandRow
                    VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                        staleShellCommandDetails
                        PickyHubButton(title: "status.shellCommand.stale.reinstall", role: .secondary) {
                            ShellCommandMenuController.shared.showInstallerAlert()
                        }
                    }
                }
                .padding(PickyHubTheme.Spacing.rowVertical)
                .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                .pickyHubCard(fill: PickyHubTheme.Colors.surface, border: PickyHubTheme.Colors.warning)
            }
            if mainConversation.hasNoUsableModels {
                CompanionPanelAIAccountPrerequisiteRow {
                    PickyDeepLinkDispatcher.shared.handle(PickyDeepLink.connectedAccountsURL)
                }
            }
            if !permissions.allGranted {
                CompanionPanelPrerequisitesCopyView()
                CompanionPanelPrerequisitesView(permissions: permissions)
                // First-run choice: on by default for a new install, switchable before setup ends.
                if let loginItemController = dependencies.loginItemController {
                    PickyLoginItemSettingRow(controller: loginItemController, style: .hubChecklist)
                        .onDisappear { loginItemController.acknowledgeFirstRunChoice() }
                }
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
        .accessibilityElement(children: .contain)
    }

    private var staleShellCommandRow: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
            staleShellCommandDetails
            Spacer(minLength: PickyHubTheme.Spacing.related)
            PickyHubButton(title: "status.shellCommand.stale.reinstall", role: .secondary) {
                ShellCommandMenuController.shared.showInstallerAlert()
            }
        }
    }

    private var staleShellCommandDetails: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "exclamationmark.triangle.fill")
                .pickyFont(size: 13, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.warning)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text("status.shellCommand.stale.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .pickyHubSelectableText()
                Text("status.shellCommand.stale.subtitle")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .pickyHubSelectableText()
            }
        }
    }

    private var activityHabitSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSectionHeading(
                systemImage: "calendar",
                title: "hub.dashboard.habit.title",
                linkTitle: "hub.dashboard.habit.showStatistics"
            ) {
                navigator.showStatistics(tab: .rhythm)
            }
            switch statisticsStore.state {
            case .idle, .loading:
                PickyHubLoadingRow(message: "hub.stats.loading")
            case .failed(let message):
                PickyHubInlineStatus(tone: .error, message: message, actionTitle: "hub.common.retry") {
                    statisticsStore.refresh()
                }
                .padding(PickyHubTheme.Spacing.cardInset)
                .pickyHubCard()
            case .loaded(let snapshot):
                if snapshot.records.isEmpty {
                    dashboardEmptyWorkCard
                } else {
                    VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                        PickyHubActivityHabitView(records: snapshot.records)
                        PickyHubDashboardBadgeStrip(board: statisticsStore.badgeBoard) {
                            navigator.showStatistics(tab: .badges)
                        }
                    }
                }
            }
        }
    }

    private var dashboardEmptyWorkCard: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.dashboard.work.empty.all")
                .pickyFont(size: PickyHubTheme.Typography.greetingTitle, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .pickyHubSelectableText()
            Text("hub.dashboard.work.empty.message")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .pickyHubSelectableText()
            PickyHubTextLink(title: "hub.dashboard.work.empty.action") {
                navigator.select(.quickStart)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }

    private func openAttention(_ item: PickyHubDashboardAttention) {
        switch item {
        case .questions(_, let latest):
            switch latest.owner {
            case .pickle(let id, _):
                let opener = dependencies.pickleOpener
                if opener.canOpen(id) { opener.open(id) } else { navigator.showConversation() }
            case .mainAgent:
                navigator.showConversation()
            }
        case .blockedJobs:
            navigator.select(.calendar)
        case .memoryReview:
            navigator.select(.memory)
        case .connectorNeedsSignIn:
            navigator.select(.integrations)
        }
    }

    private var guidesSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSectionHeading(
                systemImage: "book.closed",
                title: "hub.dashboard.guides.title",
                linkTitle: "hub.dashboard.guides.showAll"
            ) {
                navigator.select(.guides)
            }
            if guides.isEmpty {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.dashboard.guides.empty"))
                    .padding(PickyHubTheme.Spacing.cardInset)
                    .pickyHubCard()
            } else {
                guideCarousel
            }
        }
    }

    /// Cards report their frames in the scroll viewport, so the arrows follow
    /// what is actually on screen: Previous while the first card is cut off,
    /// Next while the last one is. `onAppear` cannot do this; several cards
    /// appear at once and the last one to appear wins.
    private var guideCarousel: some View {
        ScrollViewReader { proxy in
            ZStack(alignment: .center) {
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: PickyHubTheme.Layout.cardGap) {
                        ForEach(Array(guides.enumerated()), id: \.element.id) { index, entry in
                            PickyHubDashboardGuideCard(
                                entry: entry,
                                focusedControl: $focusedDashboardControl
                            ) {
                                modalHost.present(
                                    width: 720,
                                    accessibilityLabel: entry.title.resolved(for: LocaleManager.shared.effectiveLocale),
                                    onDismiss: { focusedDashboardControl = "guide.\(entry.id)" }
                                ) {
                                    PickyHubGuideViewerDialog(entry: entry)
                                }
                            }
                            .id(index)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.guideCarouselSpace)) } action: { frame in
                                guideFrames[index] = frame
                            }
                            .onDisappear { guideFrames[index] = nil }
                        }
                    }
                    .scrollTargetLayout()
                    .padding(.horizontal, 2)
                }
                .scrollTargetBehavior(.viewAligned)
                .coordinateSpace(name: Self.guideCarouselSpace)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { guideViewportWidth = $0 }
                // Cards take focus themselves; the scroll view only handles arrow keys
                // for its focused card, so it draws no focus ring of its own.
                .onMoveCommand { direction in
                    switch direction {
                    case .left: moveGuide(by: -1, proxy: proxy)
                    case .right: moveGuide(by: 1, proxy: proxy)
                    default: break
                    }
                }

                if guideCarouselPage.canGoBack {
                    carouselButton(systemImage: "chevron.left", label: "hub.dashboard.guides.previous") {
                        moveGuide(by: -1, proxy: proxy)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .offset(x: 8)
                }
                if guideCarouselPage.canGoForward {
                    carouselButton(systemImage: "chevron.right", label: "hub.dashboard.guides.next") {
                        moveGuide(by: 1, proxy: proxy)
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .offset(x: -8)
                }
            }
        }
    }

    private static let guideCarouselSpace = "hub.dashboard.guideCarousel"

    private var guideCarouselPage: PickyHubGuideCarouselPage {
        PickyHubGuideCarouselPage(frames: guideFrames, viewportWidth: guideViewportWidth, count: guides.count)
    }

    private func carouselButton(systemImage: String, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        PickyHubIconCircleButton(
            systemImage: systemImage,
            accessibilityLabel: label,
            fill: PickyHubTheme.Colors.canvas,
            foreground: PickyHubTheme.Colors.action,
            size: 36,
            action: action
        )
    }

    private func moveGuide(by offset: Int, proxy: ScrollViewProxy) {
        guard let target = guideCarouselPage.target(movingBy: offset) else { return }
        withAnimation(reduceMotion ? nil : PickyHubTheme.Motion.page) {
            proxy.scrollTo(target, anchor: .leading)
        }
        if focusedDashboardControl?.hasPrefix("guide.") == true {
            focusedDashboardControl = "guide.\(guides[target].id)"
        }
    }

    private var quickStartSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSectionHeading(
                systemImage: "bolt.fill",
                title: "hub.dashboard.quickStart.title",
                linkTitle: "hub.dashboard.quickStart.showAll"
            ) {
                navigator.select(.quickStart)
            }
            PickyHubDashboardQuickStartGrid(workflows: PickyHubQuickStartWorkflow.all) { workflow in
                Task { await quickStartLauncher.start(workflow) }
            }
            quickStartStatus
        }
    }

    @ViewBuilder
    private var quickStartStatus: some View {
        switch quickStartLauncher.phase {
        case .idle, .starting:
            EmptyView()
        case .failed(_, let message):
            PickyHubInlineStatus(tone: .error, message: message,
                                 actionTitle: quickStartLauncher.retryWillOpenExistingSession ? "hub.quickStart.recover" : "hub.common.retry") {
                Task { await quickStartLauncher.retry() }
            }
            .padding(.top, PickyHubTheme.Spacing.field)
        case .started:
            PickyHubInlineStatus(tone: .success, message: L10n.t("hub.dashboard.quickStart.started"))
                .padding(.top, PickyHubTheme.Spacing.field)
        }
    }

    private var pluginsSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSectionHeading(
                systemImage: "puzzlepiece.extension",
                title: "hub.dashboard.plugins.title",
                linkTitle: "hub.dashboard.plugins.showAll"
            ) {
                navigator.select(.plugins)
            }
            if pluginCatalog.recommended.isEmpty {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.dashboard.plugins.empty"))
                    .padding(PickyHubTheme.Spacing.cardInset)
                    .pickyHubCard()
            } else {
                VStack(spacing: 0) {
                    ForEach(pluginCatalog.recommended) { item in
                        PickyHubDashboardPluginRow(
                            item: item,
                            focusedControl: $focusedDashboardControl,
                            onDetail: {
                                modalHost.present(
                                    width: 540,
                                    accessibilityLabel: item.title,
                                    onDismiss: { focusedDashboardControl = "\(item.id).detail" }
                                ) {
                                    PickyHubPluginDetailDialog(
                                        item: item,
                                        onInstall: { pluginCatalog.install(item) },
                                        onRemove: { pluginCatalog.remove(item) }
                                    )
                                }
                            }, onInstall: {
                            pluginCatalog.install(item)
                            }, onRemove: {
                                modalHost.present(
                                    width: 390,
                                    accessibilityLabel: L10n.t("hub.dashboard.plugins.remove.title"),
                                    onDismiss: { focusedDashboardControl = "\(item.id).action" }
                                ) {
                                    PickyHubConfirmDialog(
                                    title: L10n.t("hub.dashboard.plugins.remove.title"),
                                    message: L10n.t("hub.dashboard.plugins.remove.message", item.title),
                                    confirmTitle: "hub.dashboard.plugins.remove.confirm",
                                    isBusy: item.isBusy,
                                    onCancel: { modalHost.dismiss() },
                                    onConfirm: {
                                        pluginCatalog.remove(item)
                                        modalHost.dismiss()
                                    }
                                    )
                                }
                            }
                        )
                        if item.id != pluginCatalog.recommended.last?.id { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
                    }
                }
                .pickyHubCard()
            }
            // A row that failed shows its own error; the line below is for a failure no row carries.
            if let error = pluginCatalog.lastError, !pluginCatalog.recommended.contains(where: { $0.errorMessage == error }) {
                PickyHubInlineStatus(tone: .error, message: error)
                    .padding(.top, PickyHubTheme.Spacing.related)
            } else if let feedback = pluginCatalog.feedback {
                PickyHubInlineStatus(tone: .success, message: feedback)
                    .padding(.top, PickyHubTheme.Spacing.related)
            }
        }
    }

    private var shareRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "square.and.arrow.up")
                .pickyFont(size: 12, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            Text("hub.dashboard.share.message")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            if let shareFeedback {
                PickyHubInlineStatus(tone: .success, message: shareFeedback)
                    .fixedSize()
            } else {
                PickyHubTextLink(title: "hub.dashboard.share.copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(PickyHubShareLinks.homepage.absoluteString, forType: .string)
                    shareFeedback = L10n.t("hub.dashboard.share.copied")
                    Task {
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        shareFeedback = nil
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }

    private func refreshShellCommandStatus() {
        shellCommandStatus = ShellCommandInstaller.currentStatus()
    }
}

struct PickyHubDashboardGuideCard: View {
    let entry: PickyHubGuideEntry
    let focusedControl: FocusState<String?>.Binding
    let action: () -> Void
    @Environment(\.locale) private var locale
    // Initial hover state can be supplied by deterministic offscreen scenes.
    @State var isHovering = false

    private var focusID: String { "guide.\(entry.id)" }
    private var isFocused: Bool { focusedControl.wrappedValue == focusID }

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubGuideCoverImage(mediaName: entry.coverMediaName(for: locale))
                .frame(height: 138)
                .clipped()
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text(entry.title.resolved(for: locale))
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(PickyHubTheme.Spacing.cardInset)
            }
            .frame(width: 246, alignment: .leading)
            .background(PickyHubTheme.Colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous))
            // Keep the entire outline inside the carousel's tight vertical viewport.
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous).strokeBorder(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .focused(focusedControl, equals: focusID)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.cardCompact)
        .onHover { isHovering = $0 }
        .accessibilityLabel(entry.title.resolved(for: locale))
    }
}

private struct PickyHubDashboardQuickStartGrid: View {
    let workflows: [PickyHubQuickStartWorkflow]
    let start: (PickyHubQuickStartWorkflow) -> Void
    @EnvironmentObject private var launcher: PickyHubQuickStartLauncher
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: PickyHubTheme.Layout.quickGap), count: PickyHubGridPolicy.columnCount(
            for: contentWidth, maximum: 2,
            minimumCardWidth: PickyHubTheme.Layout.cardMinWidth * fontScale,
            spacing: PickyHubTheme.Layout.quickGap
        ))
        LazyVGrid(columns: columns, spacing: PickyHubTheme.Layout.quickGap) {
            ForEach(workflows) { workflow in
                HStack(spacing: PickyHubTheme.Spacing.field) {
                    PickyHubPlaceholderVisual(systemImage: workflow.systemImage)
                        .frame(width: 112)
                        .frame(maxHeight: .infinity)
                    VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                        Text(workflow.titleKey)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(workflow.descriptionKey)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                        Spacer(minLength: 4)
                        PickyHubPillButton(
                            title: "hub.dashboard.quickStart.start",
                            systemImage: "play.fill",
                            isBusy: isStarting(workflow)
                        ) {
                            start(workflow)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(minHeight: 150)
                .padding(PickyHubTheme.Spacing.cardInset)
                .pickyHubCard(radius: PickyHubTheme.Radius.card)
            }
        }
    }

    private func isStarting(_ workflow: PickyHubQuickStartWorkflow) -> Bool {
        if case .starting(let workflowID) = launcher.phase { return workflowID == workflow.id }
        return false
    }
}

private struct PickyHubDashboardPluginRow: View {
    let item: PickyHubPluginItem
    let focusedControl: FocusState<String?>.Binding
    let onDetail: () -> Void
    let onInstall: () -> Void
    let onRemove: () -> Void
    @State private var isHoveringInstalled = false

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
          HStack(spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Text(item.title)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Button(action: onDetail) {
                    Image(systemName: "info.circle")
                        .pickyFont(size: 14, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
                .buttonStyle(.plain)
                .focused(focusedControl, equals: "\(item.id).detail")
                .help(Text("hub.dashboard.plugins.detail"))
                .accessibilityLabel(Text("hub.dashboard.plugins.detail"))
            }
            .frame(minWidth: 112, alignment: .leading)
            Text(item.summary)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Spacer(minLength: 0)
            if item.isInstalled {
                Button(action: onRemove) {
                    Text(isHoveringInstalled ? "hub.dashboard.plugins.remove" : "hub.dashboard.plugins.installed")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(isHoveringInstalled ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.badgeText)
                        .frame(minWidth: 52, minHeight: 33)
                        .background(isHoveringInstalled ? PickyHubTheme.Colors.dangerTint : PickyHubTheme.Colors.canvas)
                        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).stroke(isHoveringInstalled ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.border, lineWidth: 1))
                }
                .buttonStyle(PickyHubPressStyle())
                .disabled(item.isBusy)
                .focused(focusedControl, equals: "\(item.id).action")
                .onHover { isHoveringInstalled = $0 }
                .accessibilityLabel(Text("hub.dashboard.plugins.remove"))
            } else {
                PickyHubButton(title: "hub.dashboard.plugins.install", isBusy: item.isBusy, action: onInstall)
                    .focused(focusedControl, equals: "\(item.id).action")
            }
        }
          if let error = item.errorMessage {
              PickyHubInlineStatus(tone: .error, message: error)
          }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
    }
}

enum PickyHubDashboardPresentation {
    struct Greeting: Equatable {
        let title: String
        let subtitle: String
    }

    /// The macOS account name the greeting uses. Offscreen renderers that
    /// produce shipped images (tools/hub-guides) replace it so the local
    /// user's name never lands in an asset.
    static var userName: () -> String = { NSFullUserName() }

    /// The time the greeting reads its hour from. Offscreen renderers that
    /// produce shipped images replace it, so an image greets by the hour its
    /// staged menu bar shows instead of the hour it was rendered at.
    static var greetingClock: () -> Date = { Date() }

    static func greeting(date: Date, locale: Locale, name: String = userName(), calendar: Calendar = .current) -> Greeting {
        let hour = calendar.component(.hour, from: date)
        let isKorean = locale.language.languageCode?.identifier == "ko"
        let firstName = name.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        let part: String
        let title: String
        switch hour {
        case 5..<12:
            part = isKorean ? "아침" : "morning"
        case 12..<18:
            part = isKorean ? "오후" : "afternoon"
        default:
            part = isKorean ? "저녁" : "evening"
        }
        if firstName.isEmpty {
            title = isKorean ? "좋은 \(part)입니다" : "Good \(part)"
        } else {
            title = isKorean ? "좋은 \(part)입니다, \(firstName)님" : "Good \(part), \(firstName)"
        }
        let options = isKorean
            ? ["잠깐 스트레칭하고 다음 작업을 시작해볼까요?", "지난 작업을 돌아보고 다음 아이디어를 찾아보세요.", "Picky와 새 작업을 시작해볼까요?"]
            : ["Take a short stretch, then start your next task.", "Look back at recent work and find your next idea.", "Ready to start something new with Picky?"]
        let day = calendar.ordinality(of: .day, in: .year, for: date) ?? 0
        return Greeting(title: title, subtitle: options[day % options.count])
    }
}

enum PickyHubShareLinks {
    static let homepage = URL(string: "https://picky.day")!
}

/// Which guide cards are fully on screen, from their frames in the carousel
/// viewport, and where Previous / Next should scroll.
struct PickyHubGuideCarouselPage: Equatable {
    let frames: [Int: CGRect]
    let viewportWidth: CGFloat
    let count: Int

    private static let tolerance: CGFloat = 1

    private func isFullyVisible(_ index: Int) -> Bool {
        guard let frame = frames[index] else { return false }
        return frame.minX >= -Self.tolerance && frame.maxX <= viewportWidth + Self.tolerance
    }

    private var fullyVisible: [Int] { frames.keys.filter(isFullyVisible).sorted() }

    /// Until cards report where they are, nothing is known to be cut off:
    /// show no arrows rather than ones that cannot move anywhere.
    private var isMeasured: Bool { count > 0 && viewportWidth > 0 && !frames.isEmpty }

    var canGoBack: Bool { isMeasured && !isFullyVisible(0) }
    var canGoForward: Bool { isMeasured && !isFullyVisible(count - 1) }

    /// The card to align to the leading edge: one before the first fully
    /// visible card, or one after it. nil at either end.
    func target(movingBy offset: Int) -> Int? {
        guard offset != 0, let first = fullyVisible.first ?? frames.keys.min() else { return nil }
        if offset < 0 { return canGoBack ? max(first + offset, 0) : nil }
        return canGoForward ? min(first + offset, count - 1) : nil
    }
}

/// First-run "open at login" choice for a fresh install whose permissions are
/// already granted, so the setup checklist (which hosts the same switch while a
/// permission is missing) never appears. It goes away once the user has seen or
/// changed the switch.
private struct PickyHubLoginItemFirstRunCard: View {
    @ObservedObject var controller: PickyLoginItemController
    let permissionsGranted: Bool
    /// Keeps the card on screen while the user flips the switch; it goes away the
    /// next time the dashboard is shown.
    @State private var shownThisVisit = false

    private var isPending: Bool {
        PickyLoginItemChoicePlacement.resolve(
            permissionsGranted: permissionsGranted,
            firstRunReviewPending: controller.needsFirstRunReview
        ) == .standalone
    }

    var body: some View {
        if isPending || shownThisVisit {
            PickyLoginItemSettingRow(controller: controller, style: .hubChecklist)
                .onAppear { shownThisVisit = true }
                .onDisappear { controller.acknowledgeFirstRunChoice() }
                .padding(PickyHubTheme.Spacing.cardInset)
                .pickyHubCard(radius: PickyHubTheme.Radius.card)
                .accessibilityElement(children: .contain)
                .padding(.top, PickyHubTheme.Layout.sectionSpacing)
        }
    }
}
