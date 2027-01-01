//
//  PickyHubSettingsPage.swift
//  Picky
//

import AppKit
import SwiftUI

struct PickyHubSettingsPage: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var settingsViewModel: PickySettingsViewModel
    @ObservedObject private var permissions: PickyPermissionMonitor
    /// The restart notice also follows this run's background Host state, not only the settings.
    @ObservedObject private var backgroundHost: PickyBackgroundHostController
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @State private var statisticsResetState: PickyHubStatisticsResetState = .idle
    @State private var settingsNavigationState = PickyHubSettingsNavigationState()
    @State private var pendingDisclosureScrollTarget: String?
    @State private var activeSettingsGroup: PickyHubSettingsGroup = .general
    @State private var pendingGroupScrollTarget: String?
    @State private var scrollCoordinator = PickyHubSettingsScrollCoordinator()
    @FocusState private var focusedSettingsControl: String?

    private static let scrollCoordinateSpace = "PickyHubSettingsScroll"

    /// Read and called imperatively; navigator changes reach this page through
    /// `onPickyHubNavigatorChange`, so a hidden Settings page does not re-render.
    private var navigator: PickyHubNavigator { dependencies.navigator }

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _settingsViewModel = ObservedObject(wrappedValue: dependencies.settingsViewModel)
        _permissions = ObservedObject(wrappedValue: dependencies.permissions)
        _backgroundHost = ObservedObject(wrappedValue: dependencies.backgroundHost)
    }

    var body: some View {
        GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                        // Keep the page's initial top inset with the scrolling title,
                        // not the lazy container. A container inset becomes a gap above
                        // the pinned header in the Hub's full-size titlebar window.
                        PickyHubPageHeader(title: PickyHubPage.settings.titleKey, subtitle: "hub.page.settings.subtitle")
                            .padding(.top, PickyHubTheme.Layout.contentTopPadding)
                        Section {
                            // Keep all targets instantiated so settings deep links can scroll
                            // to a group or expanded leaf before it enters the viewport.
                            VStack(alignment: .leading, spacing: 0) {
                                if restartRequired {
                                    PickyHubInlineStatus(
                                        tone: .warning,
                                        message: L10n.t("hub.settings.restart.message"),
                                        actionTitle: "hub.settings.restart.action",
                                        action: { PickyQuitCommands(backgroundHost: dependencies.backgroundHost).perform(.restart) }
                                    )
                                    .padding(.bottom, PickyHubTheme.Spacing.field)
                                }
                                ForEach(PickyHubSettingsGroup.allCases) { group in
                                    PickyHubSettingsGroupSection(group: group) {
                                        groupContent(group, scrollProxy: proxy)
                                    }
                                    .id(group.id)
                                    .background {
                                        GeometryReader { geometry in
                                            Color.clear.preference(
                                                key: PickyHubSettingsGroupOffsetPreference.self,
                                                value: [
                                                    group.id: geometry.frame(
                                                        in: .named(Self.scrollCoordinateSpace)
                                                    ).minY,
                                                ]
                                            )
                                        }
                                    }
                                }
                            }
                        } header: {
                            VStack(alignment: .leading, spacing: 0) {
                                groupLinks(proxy)
                                    .padding(.vertical, DS.Spacing.space3)
                                Divider().overlay(PickyHubTheme.Colors.borderSoft)
                                Color.clear.frame(height: PickyHubTheme.Spacing.field)
                            }
                            .background {
                                PickyHubTheme.Colors.canvas
                                    .padding(
                                        .horizontal,
                                        -PickyHubTheme.Layout.contentHorizontalPadding
                                    )
                            }
                            .background {
                                GeometryReader { geometry in
                                    Color.clear.preference(
                                        key: PickyHubSettingsNavigationHeightPreference.self,
                                        value: geometry.size.height
                                    )
                                }
                            }
                            .zIndex(1)
                        }
                    }
                    .background {
                        PickyHubEnclosingScrollViewResolver { scrollView in
                            scrollCoordinator.attach(to: scrollView)
                        }
                    }
                    .frame(maxWidth: PickyHubTheme.Layout.contentMaxWidth, alignment: .leading)
                    .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
                    .padding(.bottom, PickyHubTheme.Layout.contentBottomPadding)
                    .frame(maxWidth: .infinity)
                }
                .coordinateSpace(name: Self.scrollCoordinateSpace)
                .environment(\.pickyUsesSubtleMenuChrome, true)
                .environment(\.pickySubtleMenuPalette, .hub)
                .onAppear { consumePendingSettingsNavigation(with: proxy) }
                .onPickyHubNavigatorChange(of: \.pendingSettingsNavigation) { _, _ in
                    consumePendingSettingsNavigation(with: proxy)
                }
                .onPickyHubNavigatorChange(of: \.pageScrollResetRequest, initial: true) { _, request in
                    resetScrollIfRequested(request)
                }
                .onPreferenceChange(PickyHubSettingsGroupOffsetPreference.self) { offsets in
                    scrollCoordinator.groupOffsets = offsets
                    updateActiveSettingsGroup()
                    applyPendingGroupScrollAdjustment(using: offsets)
                }
                .onPreferenceChange(PickyHubSettingsNavigationHeightPreference.self) { height in
                    scrollCoordinator.pinnedNavigationHeight = height
                    updateActiveSettingsGroup()
                    applyPendingGroupScrollAdjustment(using: scrollCoordinator.groupOffsets)
                }
            }
            // The full-size transparent titlebar lets scroll content underlap its
            // safe area. This sibling mask stays outside the pinned Section's
            // clipping boundary and keeps that strip visually quiet.
            .overlay(alignment: .top) {
                PickyHubTheme.Colors.canvas
                    .frame(height: viewport.safeAreaInsets.top)
                    .offset(y: -viewport.safeAreaInsets.top)
                    .allowsHitTesting(false)
            }
        }
    }

    private var restartRequired: Bool {
        PickyRestartSettingsSnapshotStore.requirement(for: settingsViewModel.settings).isRequired
    }

    private func groupLinks(_ proxy: ScrollViewProxy) -> some View {
        PickyHubSettingsBadgeLayout(
            spacing: PickyHubTheme.Spacing.related,
            maximumItemsPerRow: PickyHubSettingsLayout.maximumBadgesPerRow
        ) {
            ForEach(PickyHubSettingsGroup.allCases) { group in
                PickyHubSettingsGroupBadge(
                    group: group,
                    isSelected: activeSettingsGroup == group
                ) {
                    scrollTo(group.id, with: proxy)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(l10n: "hub.settings.groupLinks"))
    }

    @ViewBuilder
    private func groupContent(_ group: PickyHubSettingsGroup, scrollProxy: ScrollViewProxy) -> some View {
        switch group {
        case .general:
            PickyHubGeneralControls(
                settingsViewModel: settingsViewModel,
                appearanceStore: dependencies.appearanceStore,
                fontScaleStore: dependencies.fontScaleStore,
                updaterController: dependencies.updaterController,
                loginItemController: dependencies.loginItemController,
                backgroundHost: dependencies.backgroundHost,
                settingsStore: dependencies.settingsStore
            )
        case .agents:
            embedded(.oauth)
            embedded(.mainAgent)
                .id(PickyHubSettingsLeaf.mainAgentName.scrollTargetID)
        case .voice:
            embedded(.voice)
            embedded(.shortcuts)
            embedded(.dispatch)
        case .overlay:
            embedded(.screenCapture)
            embedded(.overlayAndNotifications, presentation: .embeddedOverlayControls)
                .id(PickyHubSettingsLeaf.cursorBubbles.scrollTargetID)
        case .workspace:
            PickyHubSettingsCard("hub.settings.folders.title") {
                embedded(.pickle)
                PickyHubPickleFolderControls(
                    dockState: dependencies.sessionListViewModel.dockState,
                    unpin: dependencies.sessionListViewModel.unpinPickleFolder,
                    removeRecent: dependencies.sessionListViewModel.removeRecentPickleFolder
                )
            }
            PickyHubArchiveControls(
                settingsViewModel: settingsViewModel,
                archiveMembership: dependencies.sessionListViewModel.sessionRegistry,
                archiveCommands: dependencies.sessionListViewModel
            )
        case .privacy:
            PickyHubNotificationControls(settingsViewModel: settingsViewModel)
                .id(PickyHubSettingsLeaf.notifications.scrollTargetID)
            PickyHubPermissionRows(permissions: permissions)
            PickyHubSettingsCard("hub.settings.data.title") {
                PickyHubClassificationSettingsView(statisticsStore: dependencies.statisticsStore)
                PickyHubSettingsCardNote(text: "hub.settings.privacy.notice")
            }
        case .advanced:
            PickyHubSettingsCard("hub.settings.runtime.title", summary: "settings.mainAgent.summary.runtime") {
                embedded(.piRuntime)
                PickyHubSettingsDisclosureRow(
                    title: Text(L10n.t(
                        "hub.settings.builtinTools.disclosure",
                        PickyBuiltinTool.allCases.count - settingsViewModel.settings.disabledBuiltinTools.count,
                        PickyBuiltinTool.allCases.count
                    )),
                    isExpanded: Binding(
                        get: { settingsNavigationState.isExpanded(.builtinTools) },
                        set: { isExpanded in
                            settingsNavigationState.setExpanded(.builtinTools, to: isExpanded)
                        }
                    ),
                    showsDivider: true,
                    onExpandedContentAppear: {
                        scrollToPendingDisclosureTarget(
                            PickyHubSettingsLeaf.builtinTools.scrollTargetID,
                            with: scrollProxy
                        )
                    },
                    content: {
                        embedded(.builtinTools)
                            .id(PickyHubSettingsLeaf.builtinTools.scrollTargetID)
                    }
                )
                PickyHubSettingsDetails(details: [
                    "settings.field.piBinaryPath.note",
                    "settings.field.piCodingAgentDir.note"
                ])
            }
            PickyHubDeviceControlSettingsCard(settingsViewModel: settingsViewModel)
            PickyHubAdvancedControls(
                settingsViewModel: settingsViewModel,
                focusedControl: $focusedSettingsControl,
                resetStatistics: presentStatisticsResetConfirmation,
                resetState: statisticsResetState
            )
        }
    }

    private func embedded(
        _ route: CompanionPanelSettingsRoute,
        presentation: CompanionPanelSettingsPresentation = .embedded
    ) -> some View {
        CompanionPanelSettingsView(
            viewModel: settingsViewModel,
            companionManager: dependencies.companionManager,
            mainConversation: dependencies.companionManager.mainConversation,
            route: .constant(route),
            presentation: presentation,
            meetings: dependencies.meetings,
            usageLimits: dependencies.usageLimitsStore
        )
    }

    private func consumePendingSettingsNavigation(with proxy: ScrollViewProxy) {
        guard let request = navigator.consumePendingSettingsNavigation() else { return }
        pendingDisclosureScrollTarget = nil
        let disclosureWasExpanded = request.leaf
            .flatMap(\.disclosure)
            .map(settingsNavigationState.isExpanded) ?? true
        let target = settingsNavigationState.apply(request)
        guard disclosureWasExpanded else {
            pendingDisclosureScrollTarget = target
            return
        }
        scrollTo(target, with: proxy)
    }

    private func scrollToPendingDisclosureTarget(_ target: String, with proxy: ScrollViewProxy) {
        guard pendingDisclosureScrollTarget == target else { return }
        pendingDisclosureScrollTarget = nil
        scrollTo(target, with: proxy)
    }

    private func scrollTo(_ target: String, with proxy: ScrollViewProxy) {
        pendingGroupScrollTarget = PickyHubSettingsGroup.allCases.contains { $0.id == target }
            ? target
            : nil
        proxy.scrollTo(target, anchor: .top)
    }

    private func resetScrollIfRequested(_ request: PickyHubPageScrollResetRequest?) {
        guard let request, request.page == .settings, navigator.selectedPage == .settings else { return }
        pendingGroupScrollTarget = nil
        scrollCoordinator.scrollToTop()
    }

    private func applyPendingGroupScrollAdjustment(using offsets: [String: CGFloat]) {
        guard let target = pendingGroupScrollTarget,
              let targetOffset = offsets[target],
              scrollCoordinator.pinnedNavigationHeight > 0
        else { return }

        let clearance = scrollCoordinator.pinnedNavigationHeight + PickyHubTheme.Spacing.field
        if targetOffset >= clearance - 0.5 {
            pendingGroupScrollTarget = nil
            return
        }
        guard scrollCoordinator.align(targetOffset: targetOffset, below: clearance) else { return }
        pendingGroupScrollTarget = nil
    }

    private func updateActiveSettingsGroup() {
        guard !scrollCoordinator.groupOffsets.isEmpty else { return }
        let activationLine = scrollCoordinator.pinnedNavigationHeight + PickyHubTheme.Spacing.field
        let orderedOffsets = PickyHubSettingsGroup.allCases.compactMap { group in
            scrollCoordinator.groupOffsets[group.id].map { (group: group, offset: $0) }
        }
        let nextGroup = orderedOffsets
            .filter { $0.offset <= activationLine }
            .max { $0.offset < $1.offset }?.group
            ?? orderedOffsets.min { $0.offset < $1.offset }?.group
        if let nextGroup, nextGroup != activeSettingsGroup {
            activeSettingsGroup = nextGroup
        }
    }

    private func presentStatisticsResetConfirmation() {
        modalHost.present(
            width: 430,
            accessibilityLabel: L10n.t("hub.settings.statisticsReset.dialog.title"),
            onDismiss: { focusedSettingsControl = "statisticsReset" }
        ) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.settings.statisticsReset.dialog.title"),
                message: L10n.t("hub.settings.statisticsReset.dialog.message"),
                confirmTitle: "hub.settings.statisticsReset.dialog.confirm",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    startStatisticsReset()
                    modalHost.dismiss()
                }
            )
        }
    }

    private func startStatisticsReset() {
        guard statisticsResetState != .pending else { return }
        statisticsResetState = .pending
        Task {
            await dependencies.statisticsStore.resetClassifications()
            guard !Task.isCancelled else { return }
            statisticsResetState = PickyHubStatisticsResetState.completed(with: dependencies.statisticsStore.state)
        }
    }
}

enum PickyHubStatisticsResetState: Equatable {
    case idle
    case pending
    case success
    case failed(String)

    static func completed(with state: PickyHubStatisticsStore.State) -> Self {
        switch state {
        case .loaded:
            .success
        case .failed(let message):
            .failed(message)
        case .idle, .loading:
            .failed(L10n.t("hub.stats.error.generic"))
        }
    }
}

private struct PickyHubSettingsGroupSection<Content: View>: View {
    let group: PickyHubSettingsGroup
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(l10n: group.titleKey)
                    .pickyFont(size: PickyHubTheme.Typography.greetingTitle, weight: .semibold)
                    .tracking(-0.5)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text(l10n: group.subtitleKey)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
            content()
        }
        .padding(.top, PickyHubTheme.Layout.sectionSpacing)
        .scrollTargetLayout()
    }
}

enum PickyHubFontScaleTarget {
    case report
    case terminal
}

enum PickyHubSettingsControlMutation {
    static func setFontScale(_ target: PickyHubFontScaleTarget, to value: Double, in settings: inout PickySettings) {
        switch target {
        case .report:
            settings.fontScales.markdownReport = PickyFontScales.clamped(value)
        case .terminal:
            settings.fontScales.terminal = PickyFontScales.clamped(value)
        }
    }
}

private struct PickyHubSettingsBadgeLayout: Layout {
    let spacing: CGFloat
    let maximumItemsPerRow: Int

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let maximumWidth = proposal.width ?? .greatestFiniteMagnitude
        var lineWidth: CGFloat = 0
        var maximumLineWidth: CGFloat = 0
        var lineHeight: CGFloat = 0
        var totalHeight: CGFloat = 0
        var itemsOnLine = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            let itemWidth = lineWidth == 0 ? size.width : size.width + spacing
            let reachedItemLimit = itemsOnLine == maximumItemsPerRow
            if lineWidth > 0, reachedItemLimit || lineWidth + itemWidth > maximumWidth {
                maximumLineWidth = max(maximumLineWidth, lineWidth)
                totalHeight += lineHeight + spacing
                lineWidth = size.width
                lineHeight = size.height
                itemsOnLine = 1
            } else {
                lineWidth += itemWidth
                lineHeight = max(lineHeight, size.height)
                itemsOnLine += 1
            }
        }

        maximumLineWidth = max(maximumLineWidth, lineWidth)
        return CGSize(width: proposal.width ?? maximumLineWidth, height: totalHeight + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
        var origin = bounds.origin
        var lineHeight: CGFloat = 0
        var itemsOnLine = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            let reachedItemLimit = itemsOnLine == maximumItemsPerRow
            if origin.x > bounds.minX, reachedItemLimit || origin.x + size.width > bounds.maxX {
                origin.x = bounds.minX
                origin.y += lineHeight + spacing
                lineHeight = 0
                itemsOnLine = 0
            }
            subview.place(at: origin, proposal: ProposedViewSize(size))
            origin.x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
            itemsOnLine += 1
        }
    }
}

private struct PickyHubSettingsGroupBadge: View {
    let group: PickyHubSettingsGroup
    let isSelected: Bool
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    private var badgeShape: RoundedRectangle {
        RoundedRectangle(
            cornerRadius: PickyHubTheme.Control.minimumHeight / 2,
            style: .circular
        )
    }

    var body: some View {
        Button(action: action) {
            Text(l10n: group.titleKey)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .fixedSize(horizontal: true, vertical: false)
                .foregroundColor(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .background(
                    badgeShape
                        .fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
                )
                .overlay(
                    badgeShape
                        .strokeBorder(
                            isSelected || isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.borderSoft,
                            lineWidth: 1
                        )
                )
                .contentShape(badgeShape)
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.pill)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityLabel(Text(l10n: group.titleKey))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

@MainActor
final class PickyHubSettingsScrollCoordinator {
    // Geometry is input to navigation, not rendered state. Keep each scroll
    // tick out of SwiftUI; only a changed active group invalidates the badges.
    var groupOffsets: [String: CGFloat] = [:]
    var pinnedNavigationHeight: CGFloat = 0
    private weak var scrollView: NSScrollView?

    func attach(to scrollView: NSScrollView) {
        self.scrollView = scrollView
    }

    func scrollToTop() {
        guard let scrollView else { return }
        let clipView = scrollView.contentView
        clipView.scroll(to: CGPoint(x: clipView.bounds.origin.x, y: -scrollView.contentInsets.top))
        scrollView.reflectScrolledClipView(clipView)
    }

    func align(targetOffset: CGFloat, below clearance: CGFloat) -> Bool {
        guard targetOffset < clearance - 0.5, let scrollView else { return false }
        let clipView = scrollView.contentView
        let currentOrigin = clipView.bounds.origin
        let minimumY = -scrollView.contentInsets.top
        let adjustedY = max(minimumY, currentOrigin.y - (clearance - targetOffset))
        clipView.scroll(to: CGPoint(x: currentOrigin.x, y: adjustedY))
        scrollView.reflectScrolledClipView(clipView)
        return true
    }
}

private struct PickyHubSettingsGroupOffsetPreference: PreferenceKey {
    static var defaultValue: [String: CGFloat] = [:]

    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { _, next in next })
    }
}

private struct PickyHubSettingsNavigationHeightPreference: PreferenceKey {
    static var defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

private extension View {
    func pickyHubSettingsNativeMenuWidth() -> some View {
        pickyHubSettingsMenuWidth()
    }
}

private struct PickyHubGeneralControls: View {
    @ObservedObject private var localeManager = LocaleManager.shared
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @ObservedObject var appearanceStore: PickyAppearanceStore
    @ObservedObject var fontScaleStore: PickyAppFontScaleStore
    @ObservedObject var updaterController: PickyUpdaterController
    let loginItemController: PickyLoginItemController?
    let backgroundHost: PickyBackgroundHostController
    let settingsStore: PickySettingsStore

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubSettingsCard {
                PickyHubSettingsRow(title: "settings.general.language.label", detail: "settings.general.language.note") {
                    PickyHubMenuPicker(
                        title: menuTitle("settings.general.language.label"),
                        selection: Binding(
                            get: { settingsViewModel.settings.appLanguage },
                            set: { language in
                                settingsViewModel.settings.appLanguage = language
                                // Apply locally so this menu retranslates without the disk
                                // round trip; the settings observer applies it as well.
                                LocaleManager.shared.apply(language)
                                settingsViewModel.save()
                            }
                        ),
                        options: PickyLanguage.allCases.map { .init(value: $0, title: menuTitle($0.displayKey)) }
                    )
                    .pickyHubSettingsNativeMenuWidth()
                }
                if let loginItemController {
                    PickyHubLoginItemRow(controller: loginItemController)
                }
                PickyHubBackgroundHostRow(controller: backgroundHost)
                PickyHubSettingsRow(title: "hub.settings.appearance") {
                    PickyHubMenuPicker(
                        title: menuTitle("hub.settings.appearance"),
                        selection: Binding(get: { appearanceStore.mode }, set: appearanceStore.setMode),
                        options: PickyAppearanceMode.allCases.map { mode in
                            .init(value: mode, title: mode == .light ? menuTitle("hub.settings.appearance.light") : menuTitle("hub.settings.appearance.dark"))
                        }
                    )
                    .pickyHubSettingsNativeMenuWidth()
                }
                PickyHubThemeRow(settingsStore: settingsStore)
                PickyHubSettingsRow(title: "hub.settings.fontScale", detail: "hub.settings.fontScale.detail") {
                    PickyHubMenuPicker(
                        title: menuTitle("hub.settings.fontScale"),
                        selection: Binding(get: { fontScaleStore.scale }, set: fontScaleStore.setScale),
                        options: [0.9, 1.0, 1.1, 1.2, 1.3].map { .init(value: $0, title: "\(Int($0 * 100))%") }
                    )
                    .pickyHubSettingsNativeMenuWidth()
                }
                fontScaleRow(title: "hub.settings.reportFontScale", detail: "hub.settings.reportFontScale.detail", target: .report)
                fontScaleRow(title: "hub.settings.terminalFontScale", detail: "hub.settings.terminalFontScale.detail", target: .terminal, showsDivider: false)
            }
            PickyHubSettingsCard("hub.settings.updates.title") {
                PickyHubSettingsRow(title: "hub.settings.updateChannel", detail: "hub.settings.updateChannel.detail") {
                    PickyHubMenuPicker(
                        title: menuTitle("hub.settings.updateChannel"),
                        selection: $settingsViewModel.settings.updateChannel,
                        options: PickyUpdateChannel.allCases.map { .init(value: $0, title: $0.displayName) }
                    )
                    .pickyHubSettingsNativeMenuWidth()
                    .onChange(of: settingsViewModel.settings.updateChannel) { _, _ in settingsViewModel.save() }
                }
                PickyHubSettingsRow(title: "hub.settings.autoUpdates") {
                    Toggle(L10n.t("hub.settings.autoUpdates"), isOn: Binding(
                        get: { settingsViewModel.settings.updatesAutomaticChecksEnabled },
                        set: { enabled in
                            settingsViewModel.settings.updatesAutomaticChecksEnabled = enabled
                            updaterController.updateAutomaticChecksPreference(enabled)
                            settingsViewModel.save()
                        }
                    ))
                    .labelsHidden().toggleStyle(.pickySwitch(.hub))
                }
                PickyHubSettingsRow(title: "hub.settings.checkUpdates", detail: "hub.settings.checkUpdates.detail", controlMaxWidth: 420, showsDivider: false) {
                    PickyHubUpdateCheckControl(updaterController: updaterController)
                }
            }
        }
    }

    private func menuTitle(_ key: String) -> String {
        NSLocalizedString(key, bundle: localeManager.stringsBundle, value: key, comment: "")
    }

    private func fontScaleRow(title: String, detail: PickyL10nKey, target: PickyHubFontScaleTarget, showsDivider: Bool = true) -> some View {
        PickyHubSettingsRow(title: PickyL10nKey(title), detail: detail, showsDivider: showsDivider) {
            PickyHubMenuPicker(title: menuTitle(title), selection: Binding(
                get: {
                    switch target {
                    case .report: settingsViewModel.settings.fontScales.markdownReport
                    case .terminal: settingsViewModel.settings.fontScales.terminal
                    }
                },
                set: { value in
                    PickyHubSettingsControlMutation.setFontScale(target, to: value, in: &settingsViewModel.settings)
                    settingsViewModel.save()
                }
            ), options: (7...25).map { .init(value: Double($0) / 10, title: "\($0 * 10)%") })
            .pickyHubSettingsNativeMenuWidth()
        }
    }
}

/// The folders the Host keeps: read from the dock's published copy, changed by intents to the Host, so a change here is
/// never re-mirrored away by a stale copy of the settings.
private struct PickyHubPickleFolderControls: View {
    @ObservedObject var dockState: PickyHUDDockState
    let unpin: (String) -> Void
    let removeRecent: (String) -> Void

    var body: some View {
        Group {
            folderRow(
                title: "hub.settings.pinnedFolders",
                detail: "hub.settings.pinnedFolders.detail",
                folders: dockState.snapshot.pinnedPickleCwds,
                actionTitle: "hub.settings.pinnedFolders.unpin",
                action: unpin
            )
            folderRow(
                title: "hub.settings.recentFolders",
                detail: "hub.settings.recentFolders.detail",
                folders: dockState.snapshot.recentPickleCwds,
                actionTitle: "hub.settings.recentFolders.remove",
                action: removeRecent,
                showsDivider: false
            )
        }
    }

    private func folderRow(
        title: PickyL10nKey,
        detail: PickyL10nKey,
        folders: [String],
        actionTitle: PickyL10nKey,
        action: @escaping (String) -> Void,
        showsDivider: Bool = true
    ) -> some View {
        PickyHubSettingsRow(title: title, detail: detail, showsDivider: showsDivider) {
            VStack(alignment: .trailing, spacing: DS.Spacing.space2) {
                if folders.isEmpty {
                    Text(l10n: "hub.settings.folders.empty")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .pickyHubSelectableText()
                } else {
                    ForEach(folders, id: \.self) { path in
                        let contextualActionLabel = Text(l10n: actionTitle) + Text(": ") + Text(path)
                        HStack(spacing: DS.Spacing.space1) {
                            Text(path)
                                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium, design: .monospaced)
                                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .pickyHubSelectableText()
                            Button(action: { action(path) }) {
                                Image(systemName: "xmark")
                                    .pickyFont(size: 10, weight: .semibold)
                                    .frame(
                                        width: PickyHubTheme.Control.minimumHeight,
                                        height: PickyHubTheme.Control.minimumHeight
                                    )
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .help(contextualActionLabel)
                            .accessibilityLabel(contextualActionLabel)
                        }
                    }
                }
            }
        }
    }
}

private struct PickyHubNotificationControls: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel

    var body: some View {
        PickyHubSettingsCard("settings.overlayAndNotifications.subgroup.alerts") {
            notificationRow("hub.settings.notification.main", detail: "hub.settings.notification.main.detail", binding: \PickyNotificationPreferences.notifyMainOnCompletionForNewPickles)
            notificationRow("hub.settings.notification.completion", detail: "hub.settings.notification.completion.detail", binding: \PickyNotificationPreferences.notifyMacOSOnCompletionForNewPickles)
            notificationRow("hub.settings.notification.failure", detail: "hub.settings.notification.failure.detail", binding: \PickyNotificationPreferences.notifyOnFailed)
            notificationRow("hub.settings.notification.input", detail: "hub.settings.notification.input.detail", binding: \PickyNotificationPreferences.notifyOnWaitingForInput, showsDivider: false)
        }
    }

    private func notificationRow(_ title: PickyL10nKey, detail: PickyL10nKey, binding: WritableKeyPath<PickyNotificationPreferences, Bool>, showsDivider: Bool = true) -> some View {
        PickyHubSettingsRow(title: title, detail: detail, showsDivider: showsDivider) {
            Toggle(title.resolved, isOn: Binding(
                get: { settingsViewModel.settings.notifications[keyPath: binding] },
                set: { enabled in
                    settingsViewModel.settings.notifications[keyPath: binding] = enabled
                    settingsViewModel.save()
                }
            ))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
        }
    }
}

private struct PickyHubPermissionRows: View {
    @ObservedObject var permissions: PickyPermissionMonitor

    var body: some View {
        PickyHubSettingsCard("hub.settings.permissions.title", summary: "hub.settings.permissions.summary") {
            permissionRow(
                PickyL10nKey(WindowPositionManager.screenRecordingPermissionTitleKey()),
                purpose: "onboarding.permission.screenRecording.purpose",
                target: .screenRecording,
                granted: permissions.hasScreenRecording
            )
            permissionRow(
                "hub.settings.permission.microphone",
                purpose: "onboarding.permission.microphone.purpose",
                target: .microphone,
                granted: permissions.hasMicrophone
            )
            permissionRow(
                PickyL10nKey(WindowPositionManager.accessibilityPermissionTitleKey()),
                purpose: "onboarding.permission.accessibility.purpose",
                target: .accessibility,
                granted: permissions.hasAccessibility
            )
            permissionRow(
                "hub.settings.permission.browser",
                purpose: "onboarding.permission.screenContent.purpose",
                target: .browserContent,
                granted: permissions.hasScreenContent,
                isBusy: permissions.isRequestingScreenContent,
                showsDivider: false
            )
        }
    }

    /// State and action stay apart: the status says whether macOS allows it,
    /// and the button appears only while there is something to do.
    private func permissionRow(
        _ title: PickyL10nKey,
        purpose: PickyL10nKey,
        target: PickyHubPermissionTarget,
        granted: Bool,
        isBusy: Bool = false,
        showsDivider: Bool = true
    ) -> some View {
        let action = PickyHubPermissionAction.resolve(target: target, isGranted: granted)
        return PickyHubSettingsRow(title: title, detail: purpose, controlMaxWidth: 360, showsDivider: showsDivider) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubSettingsStatusText(
                    text: Text(granted ? "hub.settings.permission.state.granted" : "hub.settings.permission.state.missing"),
                    tone: granted ? PickyHubTheme.Colors.success : PickyHubTheme.Colors.warning
                )
                if !granted {
                    PickyHubButton(
                        title: action.buttonTitleKey,
                        role: .secondary,
                        systemImage: action.systemImage,
                        isBusy: isBusy,
                        action: {
                            action.perform(
                                openSystemSettings: { NSWorkspace.shared.open($0) },
                                requestScreenContent: permissions.requestScreenContent,
                                guide: { PickyPermissionGuide.shared.start($0) }
                            )
                        }
                    )
                }
            }
        }
        .pickyPermissionGuideRow(target.guided, guide: .shared)
    }
}

private extension PickyHubPermissionTarget {
    var guided: PickyGuidedPermission? {
        switch self {
        case .screenRecording: .screenRecording
        case .accessibility: .accessibility
        case .microphone, .browserContent: nil
        }
    }
}

private extension PickyHubPermissionAction {
    var systemImage: String {
        switch self {
        case .openSystemSettings, .guide: "gear"
        case .requestScreenContent: "eye"
        }
    }
}

private struct PickyHubAdvancedControls: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    let focusedControl: FocusState<String?>.Binding
    let resetStatistics: () -> Void
    let resetState: PickyHubStatisticsResetState

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubSettingsCard("hub.settings.diagnostics.title") {
                PickyHubSettingsRow(title: "hub.settings.watchdog", detail: "hub.settings.watchdog.detail") {
                    Toggle(L10n.t("hub.settings.watchdog"), isOn: Binding(
                        get: { settingsViewModel.settings.mainThreadWatchdogEnabled },
                        set: { enabled in settingsViewModel.settings.mainThreadWatchdogEnabled = enabled; settingsViewModel.save() }
                    ))
                    .labelsHidden().toggleStyle(.pickySwitch(.hub))
                }
                PickyHubSettingsRow(title: "hub.settings.shellCommand", detail: "hub.settings.shellCommand.detail") {
                    PickyHubButton(title: "hub.settings.shellCommand.action", role: .secondary, systemImage: "terminal", action: {
                        ShellCommandMenuController.shared.showInstallerAlert()
                    })
                }
                PickyHubSettingsRow(title: "hub.settings.statisticsReset", detail: "hub.settings.statisticsReset.detail", showsDivider: false) {
                    PickyHubButton(
                        title: "hub.settings.statisticsReset.action",
                        role: .danger,
                        isBusy: resetState == .pending,
                        isEnabled: resetState != .pending,
                        action: resetStatistics
                    )
                    .focused(focusedControl, equals: "statisticsReset")
                }
            }
            resetStatus
        }
    }

    @ViewBuilder
    private var resetStatus: some View {
        switch resetState {
        case .idle:
            EmptyView()
        case .pending:
            PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.settings.statisticsReset.pending"))
        case .success:
            PickyHubInlineStatus(tone: .success, message: L10n.t("hub.settings.statisticsReset.success"))
        case .failed(let message):
            PickyHubInlineStatus(tone: .error, message: message)
        }
    }
}

struct PickyHubSettingsNotice: View {
    let text: PickyL10nKey
    var body: some View {
        Text(l10n: text)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubSelectableText()
            .padding(PickyHubTheme.Spacing.cardInset)
            .pickyHubCard(radius: PickyHubTheme.Radius.card, fill: PickyHubTheme.Colors.surface)
    }
}

private extension PickyHubSettingsGroup {
    var titleKey: PickyL10nKey { PickyL10nKey("hub.settings.group.\(rawValue).title") }
    var subtitleKey: PickyL10nKey { PickyL10nKey("hub.settings.group.\(rawValue).subtitle") }
}
