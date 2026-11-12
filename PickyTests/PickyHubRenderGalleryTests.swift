//
//  PickyHubRenderGalleryTests.swift
//  PickyTests
//
//  Deterministic offscreen renders for all production Hub pages.
//

import AppKit
import Foundation
import Speech
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.hub-output-path")
    private static let renderScale: CGFloat = 2

    private enum Appearance: String {
        case dark
        case light

        var nsAppearance: NSAppearance.Name {
            switch self {
            case .dark: .darkAqua
            case .light: .aqua
            }
        }

        var colorScheme: ColorScheme {
            switch self {
            case .dark: .dark
            case .light: .light
            }
        }
    }

    private struct Scene {
        let page: PickyHubPage
        let name: String
        let appearance: Appearance
        let logicalSize: CGSize
        let widthClass: String
        var dialog: String? = nil
        var statisticsTab: PickyHubStatisticsTab? = nil
    }

    private struct Manifest: Encodable {
        let schemaVersion: Int
        let renderer: String
        let scale: Int
        let scenes: [ManifestScene]
    }

    private struct ManifestScene: Encodable {
        let file: String
        let page: String
        let logicalWidth: Double
        let logicalHeight: Double
        let pixelWidth: Int
        let pixelHeight: Int
        let appearance: String
        let widthClass: String
    }

    /// Mount the real dashboard card inside a horizontal scroll viewport,
    /// whose vertical bounds are tight just like the production carousel.
    private struct GuideBorderScene: View {
        let entry: PickyHubGuideEntry
        let isHovering: Bool
        @FocusState private var focusedControl: String?

        var body: some View {
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: PickyHubTheme.Layout.cardGap) {
                    PickyHubDashboardGuideCard(
                        entry: entry, focusedControl: $focusedControl,
                        action: {}, isHovering: isHovering
                    )
                }
                .padding(.horizontal, 2)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    @Test func dashboardGuideBorderHasEqualThicknessInsideCarousel() throws {
        let output = Self.outputRequestFile.deletingLastPathComponent()
            .appendingPathComponent("guide-border", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let entry = try #require(PickyHubGuideCatalog.load().first { $0.id == "voice" })
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for appearance in [Appearance.dark, .light] {
                for isHovering in [false, true] {
                    let size = CGSize(width: 332, height: 260)
                    let root = GuideBorderScene(entry: entry, isHovering: isHovering)
                        .frame(width: 300)
                        .padding(16)
                        .frame(width: size.width, height: size.height, alignment: .topLeading)
                        .background(PickyHubTheme.Colors.canvas)
                        .environment(\.locale, Locale(identifier: "ko"))
                        .preferredColorScheme(appearance.colorScheme)
                    let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                        root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance
                    ))
                    let name = "dashboard-\(isHovering ? "hover" : "rest")-\(appearance.rawValue)"
                    try #require(bitmap.representation(using: .png, properties: [:]))
                        .write(to: output.appendingPathComponent("\(name).png"))

                    var outline = NSColor.clear
                    try #require(NSAppearance(named: appearance.nsAppearance)).performAsCurrentDrawingAppearance {
                        outline = NSColor(isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border)
                            .usingColorSpace(.deviceRGB) ?? .clear
                    }
                    func isOutline(_ x: Int, _ y: Int) -> Bool {
                        guard let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { return false }
                        return color.alphaComponent > 0.9
                            && abs(color.redComponent - outline.redComponent) < 0.025
                            && abs(color.greenComponent - outline.greenComponent) < 0.025
                            && abs(color.blueComponent - outline.blueComponent) < 0.025
                    }
                    // Scan the card's straight edges, away from rounded corners
                    // and thumbnail content. At 2x a complete 1pt line is 2px.
                    let centerX = 140 * 2
                    let vertical = (0..<bitmap.pixelsHigh).filter { isOutline(centerX, $0) }
                    let top = try #require(vertical.first)
                    let bottom = try #require(vertical.last)
                    let sideY = top + (bottom - top) * 7 / 8
                    let horizontal = (0..<bitmap.pixelsWide).filter { isOutline($0, sideY) }
                    let left = try #require(horizontal.first)
                    let right = try #require(horizontal.last)
                    // Count the contiguous outline only, not similarly colored
                    // thumbnail pixels separated from it by other image content.
                    let topThickness = (top..<min(top + 8, bitmap.pixelsHigh))
                        .prefix { isOutline(centerX, $0) }.count
                    let bottomThickness = (max(0, bottom - 7)...bottom).reversed()
                        .prefix { isOutline(centerX, $0) }.count
                    let leftThickness = (left..<min(left + 8, bitmap.pixelsWide))
                        .prefix { isOutline($0, sideY) }.count
                    let rightThickness = (max(0, right - 7)...right).reversed()
                        .prefix { isOutline($0, sideY) }.count
                    let thickness = [topThickness, bottomThickness, leftThickness, rightThickness]
                    #expect(thickness.allSatisfy { $0 == 2 }, "\(name): top/bottom/left/right = \(thickness)")
                }
            }
        }
    }

    @Test func recommendationNoticeRendersAcrossInstalledStates() throws {
        let output = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/render-gallery/plugin-recommendation-production", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        for replacementInstalled in [false, true] {
            let sources = [PickyCuratedPlugin.generativeUI.source]
                + (replacementInstalled ? [PickyCuratedPlugin.excalidraw.source] : [])
            let packages = try JSONSerialization.data(withJSONObject: ["packages": sources])
            let fixture = try PickyHubRenderGalleryFixture(packageSettings: packages)
            defer { fixture.removeTemporaryState() }
            fixture.navigator.select(.plugins)
            // What the notice offers comes from the catalog's own state, which the Plugins page mounts as is.
            let change = try #require(fixture.dependencies.pluginCatalog.recommendationChanges.first,
                                      "The actual Plugins page must mount the notice")
            #expect(change.current.title == "Generative UI")
            #expect(change.replacement?.title == "Excalidraw")
            #expect(change.current.isInstalled)
            #expect(change.replacement?.isInstalled == replacementInstalled)
            #expect(change.replacementIsReady == replacementInstalled, "Ready means the old plugin can be removed")
            #expect(change.canInstallReplacement == !replacementInstalled, "Otherwise the next action is installing the replacement")
            #expect(!change.needsReplacementAttention && change.errorMessage == nil)
            try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
                for (appearance, width, height, scale) in [
                    (Appearance.light, 1020.0, 720.0, 1.0),
                    (.dark, 1020.0, 720.0, 1.0),
                    (.dark, 760.0, 1100.0, 1.3),
                ] {
                    fixture.fontScaleStore.setScale(scale)
                    let state = replacementInstalled ? "ready" : "recommend"
                    let scene = Scene(
                        page: .plugins, name: "\(state)-\(appearance.rawValue)-\(Int(width))-\(Int(scale * 100)).png",
                        appearance: appearance, logicalSize: CGSize(width: width, height: height),
                        widthClass: scale == 1 ? "wide" : "narrow-full-page"
                    )
                    let rendered = try render(scene, fixture: fixture, locale: Locale(identifier: "ko"))
                    try validate(rendered.bitmap, for: scene)
                    try rendered.png.write(to: output.appendingPathComponent(scene.name), options: .atomic)
                }
                // The notice's copy must resolve in Korean for this state instead of leaking a key.
                let copyKeys = [
                    "hub.plugins.recommendation.label",
                    "hub.plugins.recommendation.action.keep",
                    "hub.plugins.recommendation.generativeUI.reason",
                    replacementInstalled ? "hub.plugins.recommendation.heading.ready" : "hub.plugins.recommendation.heading.recommend",
                    replacementInstalled ? "hub.plugins.recommendation.step.ready" : "hub.plugins.recommendation.step.install",
                    replacementInstalled ? "hub.plugins.recommendation.action.remove" : "hub.plugins.recommendation.action.install",
                ]
                for key in copyKeys { #expect(L10n.t(key) != key, "\(key) must be localized") }
            }
        }
    }

    @Test func bundledPluginsRenderAlongsideCatalogCards() async throws {
        let fixture = try PickyHubRenderGalleryFixture(includeBundledPlugins: true)
        defer { fixture.removeTemporaryState() }
        fixture.navigator.select(.plugins)
        // A static capture does not wait for the page's own listing request.
        await fixture.dependencies.pluginCatalog.installed?.refresh()
        let output = (try? String(contentsOf: Self.outputRequestFile, encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        // What the page lists is decided by the catalog and the installed-resource presentation it mounts.
        let catalog = fixture.dependencies.pluginCatalog
        func installedRows(_ kind: PickyPluginResourceKind) -> [PickyHubInstalledRow] {
            PickyHubInstalledPresentation.groups(
                kind: kind, resources: catalog.installed?.resources ?? [], catalogItems: catalog.items,
                agentDir: catalog.installed?.agentDir, query: ""
            ).flatMap(\.rows)
        }
        // Plugins opens on the Extensions tab; the bundled skill lives on the Skills tab.
        catalog.selectResourceKind(.extension)
        let extensionIDs = catalog.filtered.map(\.id)
        #expect(extensionIDs.contains("picky-handoff"), "Bundled extension card must be listed: \(extensionIDs)")
        #expect(extensionIDs.contains("diff-review"), "Bundled entries must share the page with catalog cards: \(extensionIDs)")
        #expect(!extensionIDs.contains("picky-cli"), "Bundled skill must stay on the Skills tab: \(extensionIDs)")
        catalog.selectResourceKind(.skill)
        #expect(catalog.filtered.map(\.id).contains("picky-cli"))
        catalog.selectResourceKind(.extension)
        let rows = installedRows(.extension)
        let handoff = try #require(rows.first { $0.id == "picky-handoff" }, "Bundled extension must be an installed row")
        #expect(PickyHubInstalledRowStatus.make(row: handoff, catalog: catalog).hasUpdate,
                "Outdated bundled extension must offer an update")
        // Packages and folders outside the catalog come from agentd's listing, not the catalog.
        let openPR = try #require(rows.first { $0.title == "open-pr" }, "A package installed outside the catalog must be listed")
        #expect(openPR.origin == .package)
        let slackStatus = try #require(rows.first { $0.title == "slack-status" })
        #expect(PickyHubInstalledRowStatus.make(row: slackStatus, catalog: catalog).label == .failed,
                "A folder that failed to load must say so")
        #expect(L10n.t("hub.plugins.installed.state.failed") != "hub.plugins.installed.state.failed")

        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            for (appearance, width, height, scale) in [
                (Appearance.dark, 1020.0, 2000.0, 1.0),
                (.light, 1020.0, 2000.0, 1.0),
                (.dark, 760.0, 3200.0, 1.3),
            ] {
                fixture.fontScaleStore.setScale(scale)
                let scene = Scene(
                    page: .plugins,
                    name: "plugins-bundled-\(Int(width))-\(appearance.rawValue)-\(Int(scale * 100)).png",
                    appearance: appearance,
                    logicalSize: CGSize(width: width, height: height),
                    widthClass: "full-page"
                )
                let rendered = try render(scene, fixture: fixture)
                try validate(rendered.bitmap, for: scene)
                if let output, !output.isEmpty {
                    let directory = URL(fileURLWithPath: output).appendingPathComponent("bundled-plugins")
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                    try rendered.png.write(to: directory.appendingPathComponent(scene.name), options: .atomic)
                }
            }
        }
    }

    @Test func restrainedMarkdownPreservesLinksAndStylesWithoutChangingDefaultCache() throws {
        let renderer = PickyReportMarkdownRenderer()
        let source = "plain **strong** ***both*** **[linked](https://example.com)** and `code`"
        let emphasis = Font.system(size: 15, weight: .semibold)
        let styled = renderer.inlineAttributedString(for: source, strongEmphasisFont: emphasis)
        #expect(String(styled.characters) == "plain strong both linked and code")
        #expect(!styled.runs.contains { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true })
        let strong = try #require(styled.runs.first { String(styled[$0.range].characters) == "strong" })
        #expect(strong.font == emphasis)
        let both = try #require(styled.runs.first { String(styled[$0.range].characters) == "both" })
        #expect(both.font == emphasis.italic())
        #expect(both.inlinePresentationIntent?.contains(.emphasized) == true)
        let link = try #require(styled.runs.first { $0.link != nil })
        #expect(link.link == URL(string: "https://example.com"))
        #expect(link.font == emphasis)
        #expect(styled.runs.contains { $0.inlinePresentationIntent?.contains(.code) == true })
        let unstyled = renderer.inlineAttributedString(for: source)
        #expect(unstyled.runs.contains { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true })
        #expect(unstyled.runs.allSatisfy { $0.font == nil }, "Hub fonts must not leak through the shared Markdown cache")
    }

    @Test func resumeCardHasOneContinueActionAndKeepsUnconfirmedDeliveryWarning() throws {
        let workflow = try #require(PickyHubQuickStartWorkflow.all.first)
        let output = (try? String(contentsOf: Self.outputRequestFile, encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            // An unconfirmed first instruction keeps its recovery warning in the shipped copy.
            let warning = L10n.t("hub.quickStart.resume.pending")
            #expect(warning.contains("The first instruction has not been confirmed."), "Do not delete the recovery warning: \(warning)")
            #expect(warning.contains("check before sending again"), "Keep the recovery action in the warning: \(warning)")
            for appearance in [Appearance.light, .dark] {
                let record = PickyHubQuickStartRecord(
                    workflowID: workflow.id, sessionID: "typography-resume", cwd: "/tmp/project",
                    startedAt: Date(timeIntervalSince1970: 1_784_000_000), deliveryState: .deliveryUnknown
                )
                let size = CGSize(width: 540, height: 280)
                let root = PickyHubQuickStartResumeCard(workflow: workflow, record: record, action: {})
                    .environment(\.pickyAppFontScale, 1.3)
                    .environment(\.pickyHubTypographyEnabled, true)
                    .environment(\.locale, Locale(identifier: "en_US"))
                    .padding(PickyHubTheme.Spacing.field)
                    .frame(width: size.width, height: size.height, alignment: .topLeading)
                    .background(PickyHubTheme.Colors.canvas)
                    .preferredColorScheme(appearance.colorScheme)
                let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                    root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance
                ))
                if let output, !output.isEmpty {
                    let directory = URL(fileURLWithPath: output).appendingPathComponent("typography")
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                    let png = try #require(bitmap.representation(using: .png, properties: [:]))
                    try png.write(to: directory.appendingPathComponent("resume-130-\(appearance.rawValue).png"))
                }
            }
        }
    }

    @Test func fontScaleMenusRetainPercentageOptionsAcrossControlActivation() throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        fixture.navigator.select(.settings)
        let root = PickyHubSettingsPage(dependencies: fixture.dependencies)
            .environmentObject(fixture.navigator)
            .environmentObject(fixture.dependencies.modalHost)
            .environmentObject(fixture.appearanceStore)
            .environmentObject(fixture.fontScaleStore)
            .environmentObject(fixture.updaterController)
            .environmentObject(fixture.pluginReloadController)
            .environment(\.locale, Locale(identifier: "ko"))
            .frame(width: 1020, height: 720)
        let host = NSHostingView(rootView: root.environment(\.controlActiveState, .inactive))
        host.frame = NSRect(x: 0, y: 0, width: 1020, height: 720)
        func menus(in view: NSView) -> [[String]] {
            let own = (view as? NSPopUpButton).map { [$0.itemTitles] } ?? []
            return own + view.subviews.flatMap { menus(in: $0) }
        }
        for state in [ControlActiveState.inactive, .key, .inactive] {
            host.rootView = root.environment(\.controlActiveState, state)
            host.layoutSubtreeIfNeeded()
            let options = menus(in: host)
            #expect(options.contains(["90%", "100%", "110%", "120%", "130%"]))
            let reportAndTerminal = options.filter { $0.first == "70%" && $0.last == "250%" }
            #expect(reportAndTerminal.count == 2)
            #expect(reportAndTerminal.allSatisfy { $0.count == 19 && $0.contains("100%") })
        }
    }

    @Test func hubReadOnlyTextSelectionDoesNotLeakIntoActionLabels() throws {
        let content = VStack(alignment: .leading) {
            PickyHubPageHeader(
                title: "Nonselectable Hub title",
                subtitle: "Selectable Hub body"
            )
            PickyHubButton(title: "Nonselectable Hub action", role: .primary) { }
        }
        .frame(width: 520, height: 220)

        let host = NSHostingView(
            rootView: content.environment(\.pickyHubTextSelectionEnabled, true)
        )
        host.frame = NSRect(x: 0, y: 0, width: 520, height: 220)
        host.layoutSubtreeIfNeeded()

        let selectedTexts = pickySelectableTexts(in: host)
        let selectedBody = try #require(selectedTexts.first { $0.string == "Selectable Hub body" })
        #expect(!selectedBody.isEditable)
        #expect(selectedTexts.allSatisfy { $0.string != "Nonselectable Hub title" })
        #expect(selectedTexts.allSatisfy { $0.string != "Nonselectable Hub action" })

        host.rootView = content.environment(\.pickyHubTextSelectionEnabled, false)
        host.layoutSubtreeIfNeeded()
        #expect(pickySelectableTexts(in: host).isEmpty)

        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let conversationHost = NSHostingView(
            rootView: PickyHubConversationPage(dependencies: fixture.dependencies)
                .environment(\.pickyHubTextSelectionEnabled, true)
                .environment(\.locale, Locale(identifier: "en"))
        )
        conversationHost.frame = NSRect(x: 0, y: 0, width: 1020, height: 720)
        conversationHost.layoutSubtreeIfNeeded()
        let conversationTexts = pickySelectableTexts(in: conversationHost)
        let subtitle = L10n.t("hub.page.conversation.subtitle", PickyMainAgentNamePolicy.defaultName)
        #expect(conversationTexts.contains { $0.string == subtitle })
        #expect(conversationTexts.allSatisfy { $0.string != "Recent Conversation" })
    }

    @Test func statisticsNativeSelectorsUpdateTheActiveFilter() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        fixture.statisticsStore.refresh()
        try await waitUntilLoaded(fixture.statisticsStore)
        let root = PickyHubStatisticsPage(dependencies: fixture.dependencies)
            .environmentObject(fixture.navigator)
            .environmentObject(fixture.statisticsStore)
            .frame(width: 1020, height: 720)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(x: 0, y: 0, width: 1020, height: 720)
        host.layoutSubtreeIfNeeded()

        func menus(in view: NSView) -> [NSPopUpButton] {
            ((view as? NSPopUpButton).map { [$0] } ?? [])
                + view.subviews.flatMap { menus(in: $0) }
        }

        let selectors = menus(in: host)
        let period = try #require(selectors.first { $0.numberOfItems == PickyHubStatisticsPeriod.allCases.count })
        let allIndex = try #require(PickyHubStatisticsPeriod.allCases.firstIndex(of: .all))
        period.selectItem(at: allIndex)
        #expect(period.sendAction(period.action, to: period.target))
        #expect(fixture.statisticsStore.filter.period == .all)

        let project = try #require(selectors.first { $0.itemTitles.contains("studio") })
        let studioIndex = try #require(project.itemTitles.firstIndex(of: "studio"))
        project.selectItem(at: studioIndex)
        #expect(project.sendAction(project.action, to: project.target))
        #expect(fixture.statisticsStore.filter.project == "studio")
    }

    @Test func embeddedNativeSelectorPersistsItsChosenReasoningLevel() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let root = CompanionPanelSettingsView(
            viewModel: fixture.dependencies.settingsViewModel,
            companionManager: fixture.dependencies.companionManager,
            mainConversation: fixture.dependencies.companionManager.mainConversation,
            route: .constant(.mainAgent),
            presentation: .embedded
        )
        .environment(\.pickyUsesSubtleMenuChrome, true)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(x: 0, y: 0, width: 700, height: 1800)
        host.layoutSubtreeIfNeeded()
        func menus(in view: NSView) -> [NSPopUpButton] {
            ((view as? NSPopUpButton).map { [$0] } ?? [])
                + view.subviews.flatMap { menus(in: $0) }
        }
        let levels = PickyMainAgentThinkingLevel.allCases
        let menu = try #require(menus(in: host).first { $0.itemTitles == levels.map(\.displayName) })
        let target = try #require(levels.first { $0 != fixture.dependencies.settingsViewModel.settings.mainAgentThinkingLevel })
        let index = try #require(levels.firstIndex(of: target))
        menu.selectItem(at: index)
        #expect(menu.sendAction(menu.action, to: menu.target))
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while fixture.readPersistedSettings().mainAgentThinkingLevel != target, ContinuousClock.now < deadline {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(fixture.dependencies.settingsViewModel.settings.mainAgentThinkingLevel == target)
        #expect(fixture.readPersistedSettings().mainAgentThinkingLevel == target)
        #expect(menu.titleOfSelectedItem == target.displayName)
    }

    @Test func dispatchModeChangesPersistFromTheMountedSettingsView() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let root = CompanionPanelSettingsView(
            viewModel: fixture.dependencies.settingsViewModel,
            companionManager: fixture.dependencies.companionManager,
            mainConversation: fixture.dependencies.companionManager.mainConversation,
            route: .constant(.dispatch),
            presentation: .embedded
        )
        .environment(\.pickyUsesSubtleMenuChrome, true)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(x: 0, y: 0, width: 700, height: 3000)
        host.layoutSubtreeIfNeeded()

        // SwiftUI's button AX tree is unavailable without a displayed window.
        // Exercise the observed settings input and its production onChange/save
        // path here; selected card appearance is covered by both gallery modes.
        for target in [PickyArmedPickleDispatchMode.steer, .followUp] {
            fixture.dependencies.settingsViewModel.settings.armedPickleDispatchMode = target
            let deadline = ContinuousClock.now.advanced(by: .seconds(3))
            while fixture.readPersistedSettings().armedPickleDispatchMode != target, ContinuousClock.now < deadline {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(10))
            }
            #expect(fixture.dependencies.settingsViewModel.settings.armedPickleDispatchMode == target)
            #expect(fixture.readPersistedSettings().armedPickleDispatchMode == target)
        }
    }

    @Test func writesHubGalleryWhenOutputDirectoryIsRequested() async throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }

        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }

        fixture.statisticsStore.filter.period = .all
        fixture.statisticsStore.refresh()
        try await waitUntilLoaded(fixture.statisticsStore)
        // A static capture does not wait for the page's own listing request.
        await fixture.dependencies.pluginCatalog.installed?.refresh()

        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            var manifestScenes: [ManifestScene] = []
            for scene in makeScenes() {
                if let tab = scene.statisticsTab {
                    fixture.navigator.showStatistics(tab: tab)
                } else {
                    fixture.navigator.select(scene.page)
                }
                configureModal(scene, fixture: fixture)
                let rendered = try render(scene, fixture: fixture)
                try validate(rendered.bitmap, for: scene)

                let file = output.appendingPathComponent(scene.name)
                try rendered.png.write(to: file, options: .atomic)
                #expect(NSImage(data: rendered.png) != nil)

                manifestScenes.append(ManifestScene(
                    file: scene.name,
                    page: scene.page.rawValue,
                    logicalWidth: Double(scene.logicalSize.width),
                    logicalHeight: Double(scene.logicalSize.height),
                    pixelWidth: rendered.bitmap.pixelsWide,
                    pixelHeight: rendered.bitmap.pixelsHigh,
                    appearance: scene.appearance.rawValue,
                    widthClass: scene.widthClass
                ))
            }

            let manifest = Manifest(
                schemaVersion: 1,
                renderer: "offscreen NSHostingView bitmap cache",
                scale: Int(Self.renderScale),
                scenes: manifestScenes
            )
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(manifest).write(
                to: output.appendingPathComponent("manifest.json"),
                options: .atomic
            )
            try writeIndex(scenes: manifestScenes, to: output)
        }

        // The normal window captures only General. Keep a full-height production
        // settings gallery so the remaining six groups are reviewable too.
        let settingsOutput = output.appendingPathComponent("settings-full", isDirectory: true)
        try FileManager.default.createDirectory(at: settingsOutput, withIntermediateDirectories: true)
        fixture.dependencies.modalHost.dismiss()
        // Dismissal publishes its render-phase removal on the next main-queue
        // turn. Do not capture a full page behind the previous reset dialog.
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
        try #require(fixture.dependencies.modalHost.renderedPresentation == nil)
        fixture.navigator.select(.settings)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for (width, appearance, scale, mode) in [
                (1020.0, Appearance.dark, 1.0, PickyArmedPickleDispatchMode.followUp),
                (1020.0, .light, 1.0, .followUp),
                (760.0, .dark, 1.3, .followUp),
                (1020.0, .dark, 1.0, .steer),
            ] {
                fixture.fontScaleStore.setScale(scale)
                fixture.dependencies.settingsViewModel.settings.armedPickleDispatchMode = mode
                let suffix = mode == .steer ? "-steer" : ""
                let scene = Scene(
                    page: .settings,
                    name: "settings-\(Int(width))-\(appearance.rawValue)-\(Int(scale * 100))\(suffix).png",
                    appearance: appearance,
                    logicalSize: CGSize(width: width, height: 8000),
                    widthClass: "full-page"
                )
                let rendered = try render(scene, fixture: fixture, locale: Locale(identifier: "ko_KR"))
                try validate(rendered.bitmap, for: scene)
                try rendered.png.write(to: settingsOutput.appendingPathComponent(scene.name), options: .atomic)
            }
        }

        try renderMainAgentNameScenes(to: output.appendingPathComponent("main-agent-name", isDirectory: true))
        try renderSettingsFieldScenes(to: output.appendingPathComponent("settings-fields", isDirectory: true))

        // Full-page inspection catches inconsistencies below the first
        // viewport; enlarged narrow scenes exercise every page's reflow.
        let auditOutput = output.appendingPathComponent("component-audit", isDirectory: true)
        try FileManager.default.createDirectory(at: auditOutput, withIntermediateDirectories: true)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for page in PickyHubPage.allCases {
                fixture.navigator.select(page)
                fixture.dependencies.modalHost.dismiss()
                for (width, height, scale) in [(1020.0, 3200.0, 1.0), (760.0, 2400.0, 1.3)] {
                    fixture.fontScaleStore.setScale(scale)
                    let scene = Scene(
                        page: page,
                        name: "\(page.rawValue)-\(Int(width))-\(Int(scale * 100)).png",
                        appearance: .dark,
                        logicalSize: CGSize(width: width, height: height),
                        widthClass: "component-audit"
                    )
                    let rendered = try render(scene, fixture: fixture, locale: Locale(identifier: "ko_KR"))
                    try validate(rendered.bitmap, for: scene)
                    try rendered.png.write(to: auditOutput.appendingPathComponent(scene.name), options: .atomic)
                }
            }
        }
        // A long title and missing media exercise the card's wrapping and
        // placeholder without depending on the shipped feed.
        let guide = PickyHubGuideEntry(
            id: "component-audit", kind: .guide,
            title: .init(en: "A longer guide title that wraps without losing ZEBRA", ko: "긴 가이드 제목도 줄바꿈하여 끝까지 읽을 수 있어야 해요"),
            summary: .init(en: "Read the guide, check its context, and then choose whether to open it.", ko: "가이드의 설명과 맥락을 충분히 읽고 열어 볼지 선택해요. 큰 글자에서도 내용이 잘리지 않아야 해요."),
            publishedOn: "2026-09-10",
            steps: [.init(media: .init(en: "missing.png", ko: "missing.png"), caption: .init(en: "Caption", ko: "설명"))]
        )
        fixture.fontScaleStore.setScale(1.3)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            // A long title wraps to more lines instead of being cut to one: the same card is taller than one with a short title.
            func cardHeight(_ entry: PickyHubGuideEntry) -> CGFloat {
                NSHostingView(rootView: PickyHubGuideCardView(entry: entry, action: {})
                    .environment(\.pickyAppFontScale, 1.3)
                    .frame(width: 330)
                    .fixedSize(horizontal: false, vertical: true)).fittingSize.height
            }
            let shortGuide = PickyHubGuideEntry(
                id: "component-audit-short", kind: .guide, title: .init(en: "Short title", ko: "짧은 제목"),
                summary: guide.summary, publishedOn: guide.publishedOn, steps: guide.steps
            )
            #expect(cardHeight(guide) > cardHeight(shortGuide), "The full guide title must wrap, not be ellipsized")
            for appearance in [Appearance.dark, .light] {
                let size = CGSize(width: 360, height: 560)
                let root = PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
                    PickyHubGuideCardView(entry: guide, action: {})
                        .padding(PickyHubTheme.Spacing.field)
                        .frame(width: size.width, height: size.height, alignment: .topLeading)
                        .environment(\.locale, Locale(identifier: "en_US"))
                        .preferredColorScheme(appearance.colorScheme)
                }
                let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                    root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance
                ))
                let png = try #require(bitmap.representation(using: .png, properties: [:]))
                try png.write(to: auditOutput.appendingPathComponent("guide-card-130-\(appearance.rawValue).png"))
            }
        }
        let typographyOutput = output.appendingPathComponent("typography", isDirectory: true)
        try FileManager.default.createDirectory(at: typographyOutput, withIntermediateDirectories: true)
        for appearance in [Appearance.light, .dark] {
            let size = CGSize(width: 620, height: 300)
            let root = PickyMainAgentMarkdownText(markdown: "# Result\nPlain text with **important detail**, *emphasis*, ***both*** and **[a link](https://example.com)**.\n- A bullet with **one emphasis** and `inline code`.\n```\nlet answer = 42\n```")
                .environment(\.pickyHubTypographyEnabled, true)
                .environment(\.pickyAppFontScale, 1.3)
                .padding(PickyHubTheme.Spacing.cardInset)
                .frame(width: size.width, height: size.height, alignment: .topLeading)
                .background(PickyHubTheme.Colors.canvas)
                .preferredColorScheme(appearance.colorScheme)
            let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance
            ))
            let png = try #require(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: typographyOutput.appendingPathComponent("markdown-130-\(appearance.rawValue).png"))
        }
        fixture.fontScaleStore.setScale(1)

        // Exercise the production disclosure style with visible multi-line
        // content as well as the default collapsed full-page settings scenes.
        for appearance in [Appearance.dark, .light] {
            let size = CGSize(width: 620, height: 240)
            let root = DisclosureGroup(isExpanded: .constant(true)) {
                Text("settings.field.piModel.helpText")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } label: {
                Text("settings.mainAgent.details")
                    .font(PickyHUDTypography.supportingMedium)
            }
            .disclosureGroupStyle(PickySettingsDisclosureStyle())
            .padding(DS.Spacing.space5)
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .background(PickyHubTheme.Colors.surface)
            .environment(\.locale, Locale(identifier: "ko_KR"))
            .preferredColorScheme(appearance.colorScheme)
            let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance
            ))
            let png = try #require(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: settingsOutput.appendingPathComponent("disclosure-expanded-\(appearance.rawValue).png"))
        }

        #expect(fixture.client.usedOnlyGalleryCommands, "Unexpected gallery commands: \(fixture.client.sentCommandTypes)")
    }

    /// Opt-in, local-only audit. Never reads the live application directory itself.
    @Test func writesFullPageHubAuditFromExportedSnapshot() async throws {
        let request = Self.outputRequestFile.deletingLastPathComponent().appendingPathComponent(".hub-audit-request.json")
        guard FileManager.default.fileExists(atPath: request.path) else { return }
        struct Request: Decodable { let snapshot: String; let output: String; let packages: String? }
        let config = try JSONDecoder().decode(Request.self, from: Data(contentsOf: request))
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyHubStatisticsSnapshot.self, from: Data(contentsOf: URL(fileURLWithPath: config.snapshot))
        )
        let filter = PickyHubStatisticsFilter(period: .all)
        let records = PickyHubStatisticsAggregator.records(in: snapshot, filter: filter)
        let usage = PickyHubStatisticsAggregator.usageSummary(in: snapshot, filter: filter)
        try #require(!records.isEmpty, "A work-table audit requires visible records")
        try #require(usage.totalTokens > 0, "A chart audit requires visible usage, not an empty-state render")
        let output = URL(fileURLWithPath: config.output, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let packages = try config.packages.map { try Data(contentsOf: URL(fileURLWithPath: $0)) }
        let fixture = try PickyHubRenderGalleryFixture(snapshot: snapshot, packageSettings: packages)
        defer { fixture.removeTemporaryState() }
        fixture.statisticsStore.filter.period = .all
        fixture.statisticsStore.refresh()
        try await waitUntilLoaded(fixture.statisticsStore)
        #expect(fixture.statisticsStore.snapshot == snapshot)

        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            var scenes: [ManifestScene] = []
            for (width, appearance, fontScale) in [(1020.0, Appearance.dark, 1.0), (1020.0, .light, 1.0), (760.0, .dark, 1.3)] {
                fixture.fontScaleStore.setScale(fontScale)
                for surface in ["dashboard", "statistics", "usage"] {
                    let page: PickyHubPage = surface == "dashboard" ? .dashboard : .statistics
                    // Tables own bounded viewports. A taller page reveals the
                    // surrounding sections, not additional table rows.
                    let height = 3600.0
                    let scene = Scene(page: page,
                        name: "audit-\(surface)-\(Int(width))-\(appearance.rawValue)-\(Int(fontScale * 100)).png",
                        appearance: appearance, logicalSize: CGSize(width: width, height: height), widthClass: "full-page")
                    if page == .statistics {
                        fixture.navigator.showStatistics(tab: surface == "usage" ? .usage : .rhythm)
                    } else {
                        fixture.navigator.select(page)
                    }
                    let rendered = try render(scene, fixture: fixture, locale: Locale(identifier: "ko_KR"))
                    try validate(rendered.bitmap, for: scene)
                    try rendered.png.write(to: output.appendingPathComponent(scene.name), options: .atomic)
                    scenes.append(ManifestScene(file: scene.name, page: page.rawValue,
                        logicalWidth: width, logicalHeight: height,
                        pixelWidth: rendered.bitmap.pixelsWide, pixelHeight: rendered.bitmap.pixelsHigh,
                        appearance: appearance.rawValue, widthClass: scene.widthClass))
                }
            }
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(Manifest(schemaVersion: 1, renderer: "production Hub, exported local statistics, full-height offscreen viewport", scale: 2, scenes: scenes))
                .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
            try writeIndex(scenes: scenes, to: output)
        }
        #expect(fixture.client.usedOnlyGalleryCommands)
    }

    private func makeScenes() -> [Scene] {
        let pages = PickyHubPage.allCases.flatMap { page in
            [
                Scene(
                    page: page,
                    name: "hub-\(page.rawValue)-wide-dark.png",
                    appearance: .dark,
                    logicalSize: PickyHubTheme.Layout.defaultWindowSize,
                    widthClass: "wide"
                ),
                Scene(
                    page: page,
                    name: "hub-\(page.rawValue)-wide-light.png",
                    appearance: .light,
                    logicalSize: PickyHubTheme.Layout.defaultWindowSize,
                    widthClass: "wide"
                ),
                Scene(
                    page: page,
                    name: "hub-\(page.rawValue)-narrow-dark.png",
                    appearance: .dark,
                    logicalSize: PickyHubTheme.Layout.minimumWindowSize,
                    widthClass: "narrow"
                ),
            ]
        }
        let dialogPages: [String: PickyHubPage] = ["pluginDetail": .plugins, "statisticsReset": .settings, "guideViewer": .guides]
        let dialogs = ["pluginDetail", "statisticsReset", "guideViewer"].flatMap { dialog in
            [(Appearance.dark, "wide"), (.light, "wide"), (.dark, "narrow")].map { appearance, widthClass in
                Scene(
                    page: dialogPages[dialog]!,
                    name: "hub-\(dialog)-\(widthClass)-\(appearance.rawValue).png",
                    appearance: appearance,
                    logicalSize: widthClass == "narrow" ? PickyHubTheme.Layout.minimumWindowSize : PickyHubTheme.Layout.defaultWindowSize,
                    widthClass: widthClass,
                    dialog: dialog
                )
            }
        }
        let statisticsTabs: [(PickyHubStatisticsTab, String)] = [(.badges, "statisticsBadges"), (.hallOfFame, "statisticsHallOfFame")]
        let tabs = statisticsTabs.flatMap { tab, name in
            [(Appearance.dark, "wide"), (.light, "wide"), (.dark, "narrow")].map { appearance, widthClass in
                Scene(
                    page: .statistics,
                    name: "hub-\(name)-\(widthClass)-\(appearance.rawValue).png",
                    appearance: appearance,
                    logicalSize: widthClass == "narrow" ? PickyHubTheme.Layout.minimumWindowSize : PickyHubTheme.Layout.defaultWindowSize,
                    widthClass: widthClass,
                    statisticsTab: tab
                )
            }
        }
        // Dialog scenes go last: a dismissed modal can linger in the next offscreen render.
        return pages + tabs + dialogs
    }

    /// Production name editor in the states a reviewer needs: untouched, mid-edit,
    /// a saved custom name with its reset link, a 24-character name, rejected
    /// input, the first-run dashboard card, and the conversation header with
    /// the default and a 24-character name.
    private func renderMainAgentNameScenes(to output: URL) throws {
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let settled = try PickyHubRenderGalleryFixture()
        let firstRun = try PickyHubRenderGalleryFixture(mainAgentNameSetupCompleted: false)
        let customName = try PickyHubRenderGalleryFixture(mainAgentDisplayName: "루미")
        let longName = try PickyHubRenderGalleryFixture(mainAgentDisplayName: "Lumi, Research Assistant")
        defer {
            for fixture in [settled, firstRun, customName, longName] { fixture.removeTemporaryState() }
        }

        struct EditorState {
            let name: String
            let style: PickyMainAgentNameEditor.Style
            let fixture: PickyHubRenderGalleryFixture
            let initialDraft: String?
            let size: CGSize
        }
        let states = [
            EditorState(name: "default", style: .settings, fixture: settled, initialDraft: nil, size: CGSize(width: 560, height: 120)),
            EditorState(name: "edited", style: .settings, fixture: settled, initialDraft: "루미", size: CGSize(width: 560, height: 120)),
            EditorState(name: "custom-name", style: .settings, fixture: customName, initialDraft: nil, size: CGSize(width: 560, height: 120)),
            EditorState(name: "long-name", style: .settings, fixture: settled, initialDraft: String(repeating: "가", count: 24), size: CGSize(width: 560, height: 120)),
            EditorState(name: "empty-error", style: .settings, fixture: settled, initialDraft: "", size: CGSize(width: 560, height: 150)),
            EditorState(name: "too-long-error", style: .settings, fixture: settled, initialDraft: String(repeating: "가", count: 25), size: CGSize(width: 560, height: 150)),
            EditorState(name: "narrow-edited", style: .settings, fixture: settled, initialDraft: "루미", size: CGSize(width: 380, height: 160)),
            EditorState(name: "narrow-custom-name", style: .settings, fixture: customName, initialDraft: nil, size: CGSize(width: 380, height: 160)),
            EditorState(name: "onboarding", style: .onboarding, fixture: firstRun, initialDraft: nil, size: CGSize(width: 560, height: 180)),
        ]
        for (choice, language, locale) in [
            (PickyLanguage.english, "en", Locale(identifier: "en_US_POSIX")),
            (.korean, "ko", Locale(identifier: "ko_KR")),
        ] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(choice) {
                for appearance in [Appearance.dark, .light] {
                    for state in states {
                        let fixture = state.fixture
                        let root = PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
                            PickyMainAgentNameEditor(
                                identity: fixture.mainAgentIdentity,
                                style: state.style,
                                initialDraft: state.initialDraft
                            )
                            .padding(PickyHubTheme.Spacing.cardInset)
                            .frame(width: state.size.width, height: state.size.height, alignment: .topLeading)
                            .background(PickyHubTheme.Colors.surface)
                            .environment(\.pickyHubTypographyEnabled, true)
                            .environment(\.locale, locale)
                            .preferredColorScheme(appearance.colorScheme)
                        }
                        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                            root, logicalSize: state.size, scale: Self.renderScale, appearance: appearance.nsAppearance
                        ))
                        let png = try #require(bitmap.representation(using: .png, properties: [:]))
                        try png.write(
                            to: output.appendingPathComponent("name-editor-\(state.name)-\(language)-\(appearance.rawValue).png"),
                            options: .atomic
                        )
                    }
                }
                // The whole dashboard while the name is still unset.
                for (appearance, size, widthClass) in [
                    (Appearance.dark, PickyHubTheme.Layout.defaultWindowSize, "wide"),
                    (.light, PickyHubTheme.Layout.defaultWindowSize, "wide"),
                    (.dark, PickyHubTheme.Layout.minimumWindowSize, "narrow"),
                ] {
                    firstRun.navigator.select(.dashboard)
                    firstRun.dependencies.modalHost.dismiss()
                    let scene = Scene(
                        page: .dashboard,
                        name: "hub-dashboardNameOnboarding-\(widthClass)-\(appearance.rawValue)-\(language).png",
                        appearance: appearance,
                        logicalSize: size,
                        widthClass: widthClass
                    )
                    let rendered = try render(scene, fixture: firstRun, locale: locale)
                    try validate(rendered.bitmap, for: scene)
                    try rendered.png.write(to: output.appendingPathComponent(scene.name), options: .atomic)
                }
                // The conversation header: the rename link beside the name,
                // and the session actions on their own row of pills.
                for (label, fixture) in [("default", settled), ("long", longName)] {
                    for (appearance, size, widthClass) in [
                        (Appearance.dark, PickyHubTheme.Layout.defaultWindowSize, "wide"),
                        (.light, PickyHubTheme.Layout.defaultWindowSize, "wide"),
                        (.dark, PickyHubTheme.Layout.minimumWindowSize, "narrow"),
                    ] {
                        fixture.navigator.select(.conversation)
                        fixture.dependencies.modalHost.dismiss()
                        let scene = Scene(
                            page: .conversation,
                            name: "hub-conversationName-\(label)-\(widthClass)-\(appearance.rawValue)-\(language).png",
                            appearance: appearance,
                            logicalSize: size,
                            widthClass: widthClass
                        )
                        let rendered = try render(scene, fixture: fixture, locale: locale)
                        try validate(rendered.bitmap, for: scene)
                        try rendered.png.write(to: output.appendingPathComponent(scene.name), options: .atomic)
                    }
                }
            }
        }
    }

    /// Shared settings fields that the default Apple Speech fixture hides: the
    /// STT key field and the multi-line vocabulary field, in the Hub frame and
    /// in the standalone Companion panel's compact field.
    private func renderSettingsFieldScenes(to output: URL) throws {
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let size = CGSize(width: 620, height: 330)
        for (label, usesHubChrome) in [("hub", true), ("standalone", false)] {
            let style = PickyVoiceFieldStyle(
                labelFont: usesHubChrome ? PickyHUDTypography.labelSemibold : PickyHUDTypography.metaSemibold,
                labelColor: usesHubChrome ? PickyHubTheme.Colors.textPrimary : DS.Colors.textTertiary,
                supportingColor: usesHubChrome ? PickyHubTheme.Colors.textSecondary : DS.Colors.textTertiary,
                menuMaxWidth: 320,
                usesHubChrome: usesHubChrome
            )
            for appearance in [Appearance.dark, .light] {
                let root = VStack(alignment: .leading, spacing: DS.Spacing.space4) {
                    PickySTTKeySection(
                        provider: .openai,
                        label: "settings.voice.openai.stt.apiKey",
                        placeholder: "sk-…",
                        apiKey: .constant("sk-gallery-1234"),
                        style: style,
                        checkRequest: { (OpenAIAudioConfiguration(apiKey: "sk-gallery-1234"), "gpt-4o-transcribe") },
                        onDraftChange: {},
                        onCommit: {}
                    )
                    PickySTTVocabularySection(
                        terms: .constant("Picky, Pickle, SwiftUI\nXcode, Vercel"),
                        includesContextTerms: .constant(true),
                        style: style,
                        onDraftChange: {},
                        onCommit: {}
                    )
                }
                .padding(PickyHubTheme.Spacing.cardInset)
                .frame(width: size.width, height: size.height, alignment: .topLeading)
                .background(usesHubChrome ? PickyHubTheme.Colors.surface : DS.Colors.surface1)
                .environment(\.pickyHubTypographyEnabled, usesHubChrome)
                .environment(\.locale, Locale(identifier: "ko_KR"))
                .preferredColorScheme(appearance.colorScheme)
                try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
                    let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                        root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance
                    ))
                    let png = try #require(bitmap.representation(using: .png, properties: [:]))
                    try png.write(to: output.appendingPathComponent("stt-fields-\(label)-\(appearance.rawValue).png"), options: .atomic)
                }
            }
        }
    }

    private func configureModal(_ scene: Scene, fixture: PickyHubRenderGalleryFixture) {
        let host = fixture.dependencies.modalHost
        host.dismiss()
        if scene.dialog == "pluginDetail", let item = fixture.dependencies.pluginCatalog.items.first {
            host.present(width: 540, accessibilityLabel: item.title) {
                PickyHubPluginDetailDialog(item: item, onInstall: {}, onRemove: {})
            }
        } else if scene.dialog == "statisticsReset" {
            host.present(width: 430, accessibilityLabel: L10n.t("hub.settings.statisticsReset.dialog.title")) {
                PickyHubConfirmDialog(
                    title: L10n.t("hub.settings.statisticsReset.dialog.title"),
                    message: L10n.t("hub.settings.statisticsReset.dialog.message"),
                    confirmTitle: "hub.settings.statisticsReset.dialog.confirm",
                    onCancel: {}, onConfirm: {}
                )
            }
        } else if scene.dialog == "guideViewer", let entry = PickyHubGuideCatalog.load().first {
            // First step of the newest guide in the shipped feed.
            host.present(width: 720, accessibilityLabel: entry.title.resolved(for: LocaleManager.shared.effectiveLocale)) {
                PickyHubGuideViewerDialog(entry: entry)
            }
        }
        #expect(host.isPresenting == (scene.dialog != nil))
    }

    private func render(
        _ scene: Scene,
        fixture: PickyHubRenderGalleryFixture,
        locale: Locale = Locale(identifier: "en_US_POSIX")
    ) throws -> (png: Data, bitmap: NSBitmapImageRep) {
        let root = AnyView(
            PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
                PickyHubRootView(dependencies: fixture.dependencies, dockDisplayIDProvider: { nil })
                    .environmentObject(fixture.appearanceStore)
                    .environmentObject(fixture.hudVisibilityStore)
                    .environmentObject(fixture.updaterController)
                    .environmentObject(fixture.pluginReloadController)
                    .environment(\.locale, locale)
                    .preferredColorScheme(scene.appearance.colorScheme)
                    .frame(width: scene.logicalSize.width, height: scene.logicalSize.height)
            }
        )
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(
            root,
            logicalSize: scene.logicalSize,
            scale: Self.renderScale,
            appearance: scene.appearance.nsAppearance
        ) else {
            throw RenderError.bitmapCreationFailed(scene.name)
        }
        guard let png = bitmap.representation(using: .png, properties: [:]) else {
            throw RenderError.pngEncodingFailed(scene.name)
        }
        return (png, bitmap)
    }

    private func validate(_ bitmap: NSBitmapImageRep, for scene: Scene) throws {
        let expectedWidth = Int((scene.logicalSize.width * Self.renderScale).rounded(.up))
        let expectedHeight = Int((scene.logicalSize.height * Self.renderScale).rounded(.up))
        guard bitmap.pixelsWide == expectedWidth, bitmap.pixelsHigh == expectedHeight else {
            throw RenderError.unexpectedDimensions(
                scene.name,
                actual: CGSize(width: bitmap.pixelsWide, height: bitmap.pixelsHigh),
                expected: CGSize(width: expectedWidth, height: expectedHeight)
            )
        }
        guard bitmap.hasAlpha, let bytes = bitmap.bitmapData else {
            throw RenderError.missingAlpha(scene.name)
        }

        let samplesPerPixel = bitmap.samplesPerPixel
        let alphaOffset = bitmap.bitmapFormat.contains(.alphaFirst) ? 0 : samplesPerPixel - 1
        var hasVisiblePixel = false
        var colors = Set<UInt32>()
        let samplingStride = 16

        for y in 0..<bitmap.pixelsHigh {
            let row = y * bitmap.bytesPerRow
            for x in 0..<bitmap.pixelsWide {
                let offset = row + x * samplesPerPixel
                if bytes[offset + alphaOffset] > 0 { hasVisiblePixel = true }
                guard x.isMultiple(of: samplingStride), y.isMultiple(of: samplingStride) else { continue }
                let redOffset = bitmap.bitmapFormat.contains(.alphaFirst) ? 1 : 0
                let greenOffset = redOffset + 1
                let blueOffset = redOffset + 2
                let color = UInt32(bytes[offset + redOffset]) << 16
                    | UInt32(bytes[offset + greenOffset]) << 8
                    | UInt32(bytes[offset + blueOffset])
                colors.insert(color)
            }
        }

        guard hasVisiblePixel else { throw RenderError.emptyAlpha(scene.name) }
        guard colors.count >= 8 else { throw RenderError.insufficientLayoutDetail(scene.name, colorCount: colors.count) }
    }

    private func waitUntilLoaded(_ store: PickyHubStatisticsStore) async throws {
        let deadline = Date().addingTimeInterval(1)
        while true {
            if case .loaded = store.state { return }
            if Date() >= deadline { throw RenderError.statisticsDidNotLoad }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func writeIndex(scenes: [ManifestScene], to output: URL) throws {
        let items = scenes.map { scene in
            "<figure><img src=\"\(scene.file)\" alt=\"\(scene.page) \(scene.appearance) \(scene.widthClass)\"><figcaption>\(scene.page), \(scene.appearance), \(scene.widthClass)</figcaption></figure>"
        }.joined(separator: "\n")
        let html = """
        <!doctype html>
        <meta charset="utf-8">
        <title>Picky Hub render gallery</title>
        <style>body{font-family:-apple-system;margin:24px;background:#202124;color:#f1f3f4}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px}figure{margin:0}img{width:100%;height:auto;border:1px solid #5f6368}figcaption{margin-top:6px;font-size:13px}</style>
        <main>
        \(items)
        </main>
        """
        try html.write(to: output.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
    }

    private enum RenderError: Error {
        case bitmapCreationFailed(String)
        case pngEncodingFailed(String)
        case unexpectedDimensions(String, actual: CGSize, expected: CGSize)
        case missingAlpha(String)
        case emptyAlpha(String)
        case insufficientLayoutDetail(String, colorCount: Int)
        case statisticsDidNotLoad
    }
}

@MainActor
final class PickyHubRenderGalleryFixture {
    let client: PickyHubRenderGalleryClient
    let navigator: PickyHubNavigator
    let appearanceStore: PickyAppearanceStore
    let fontScaleStore: PickyAppFontScaleStore
    let hudVisibilityStore: PickyHUDVisibilityStore
    let updaterController: PickyUpdaterController
    let pluginReloadController: PickyPluginReloadController
    let statisticsStore: PickyHubStatisticsStore
    let dependencies: PickyHubDependencies
    let remoteAccess: PickyRemoteAccessController
    /// Writable identity over this fixture's temporary settings file, so name
    /// saves reach a real file the tests can read back.
    let mainAgentIdentity: PickyMainAgentIdentityStore

    private let temporaryRoot: URL
    private let defaults: UserDefaults
    private let defaultsSuiteName: String

    /// - Parameters:
    ///   - mainAgentNameSetupCompleted: Existing scenes run as an installed app
    ///     whose name is already settled. Only the onboarding scene passes false.
    ///   - mainAgentDisplayName: Name stored in the temporary settings file.
    init(
        snapshot: PickyHubStatisticsSnapshot? = nil,
        packageSettings: Data? = nil,
        includeBundledPlugins: Bool = false,
        mainAgentNameSetupCompleted: Bool = true,
        mainAgentDisplayName: String = PickyMainAgentNamePolicy.defaultName,
        seedMainConversation: Bool = true
    ) throws {
        temporaryRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("PickyHubRenderGallery-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryRoot, withIntermediateDirectories: true)
        let defaultsSuite = "PickyHubRenderGallery.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: defaultsSuite) else {
            throw FixtureError.userDefaultsUnavailable
        }
        self.defaults = defaults
        self.defaultsSuiteName = defaultsSuite

        let (settingsStore, mainAgentIdentity) = try Self.makeSettings(
            root: temporaryRoot, nameSetupCompleted: mainAgentNameSetupCompleted, displayName: mainAgentDisplayName)
        self.mainAgentIdentity = mainAgentIdentity
        let client = PickyHubRenderGalleryClient(snapshot: snapshot ?? Self.statisticsSnapshot)
        let selectionStore = PickyHubRenderGallerySelectionStore()
        let sessionListViewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            selectionStore: selectionStore,
            archiveStore: PickyHubRenderGalleryArchiveStore(),
            manualOrderStore: PickyHubRenderGalleryManualOrderStore(),
            composerDraftStore: PickyHubRenderGalleryDraftStore(),
            composerAttachmentDraftStore: PickyHubRenderGalleryAttachmentStore(),
            recentPickleFolderStore: PickyNoopRecentPickleFolderStore(),
            dockLayoutStore: PickyNoopDockLayoutStore(),
            artifactPathValidator: PickyArtifactPathValidator(appSupportRoot: temporaryRoot),
            generatedReportDirectory: temporaryRoot.appendingPathComponent("GeneratedReports", isDirectory: true),
            pickleRuntimeDefaultsStore: settingsStore
        )
        let permissionMonitor = Self.makeGrantedPermissions()
        let companionManager = CompanionManager(
            agentClient: client,
            ownsAgentClientLifecycle: false,
            selectionStore: selectionStore,
            initialSettings: settingsStore.load(),
            appearanceStore: PickyAppearanceStore(settingsStore: settingsStore),
            fontScaleStore: PickyAppFontScaleStore(settingsStore: settingsStore),
            mainAgentIdentity: mainAgentIdentity,
            permissions: permissionMonitor
        )
        let conversationStart = Date(timeIntervalSince1970: 1_784_000_000)
        if seedMainConversation { Self.seedMainConversation(companionManager, start: conversationStart) }
        // A Task that stopped before product code work, and the Pickle question it led to,
        // so Recent Conversation shows both blocks where they started.
        companionManager.mainTasks.apply(PickyMainTasksSnapshot(
            tasks: [PickyMainTask(
                id: "task-gallery-report",
                revision: 1,
                title: "Check the monthly report",
                status: .blocked,
                cwd: "/Users/you/shop",
                readonly: false,
                instructions: ["Run scripts/monthly_report.py and find out why it fails."],
                createdAt: conversationStart.addingTimeInterval(125),
                updatedAt: conversationStart.addingTimeInterval(189),
                revisionStartedAt: conversationStart.addingTimeInterval(125),
                tier: .balanced,
                report: PickyMainTaskReport(
                    status: .blocked,
                    summary: "pricing.py applies the discount percent as a multiplier.",
                    artifacts: [],
                    verification: ["python3 scripts/monthly_report.py: ValueError"],
                    blockers: [],
                    escalation: .productionCode
                ),
                error: nil,
                cleanup: nil,
                decisionId: nil,
                handoff: nil,
                canStop: false,
                // The daemon offers no resume while the Task's Pickle question is open.
                canResume: false
            )],
            decisions: [PickyMainDelegationDecision(
                id: "delegation-gallery-fix",
                state: .pending,
                title: "Fix the discount math and rerun the report",
                instructions: "Fix pricing.py so a percent discount is divided by 100, then rerun the report.",
                cwd: "/Users/you/shop",
                question: "Hand the discount fix to a Pickle?",
                createdAt: conversationStart.addingTimeInterval(190.5),
                updatedAt: conversationStart.addingTimeInterval(190.5),
                fromTaskId: "task-gallery-report",
                taskId: nil,
                pickle: nil
            )]
        ))
        companionManager.mainConversation.updateSessionInfo(sessionFilePath: "/tmp/hub-gallery.jsonl", cwd: "/tmp/hub-gallery")

        self.client = client
        navigator = PickyHubNavigator()
        appearanceStore = PickyAppearanceStore(settingsStore: settingsStore)
        fontScaleStore = PickyAppFontScaleStore(settingsStore: settingsStore)
        hudVisibilityStore = PickyHUDVisibilityStore(settingsStore: settingsStore)
        updaterController = PickyUpdaterController(releaseChannel: "alpha", automaticChecksEnabled: false)
        pluginReloadController = PickyPluginReloadController(client: client)
        statisticsStore = PickyHubStatisticsStore(client: client, timeoutNanoseconds: 100_000_000)
        let packageHome = temporaryRoot.appendingPathComponent("package-home", isDirectory: true)
        if let packageSettings {
            let directory = packageHome.appendingPathComponent(".pi/agent", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try packageSettings.write(to: directory.appendingPathComponent("settings.json"))
        }
        let curated = PickyCuratedPluginsViewModel(
            plugins: packageSettings == nil ? [.diffReview, .delayedAction, .cron, .memoryLayer] : PickyCuratedPlugin.curatedDefaults,
            statusForSource: { source in
                if packageSettings != nil {
                    return PickyCuratedPluginInstaller.status(source: source, homeURL: packageHome)
                }
                // Memory Layer installed so the Memory page shows its list.
                return [PickyCuratedPlugin.diffReview.source, PickyCuratedPlugin.memoryLayer.source].contains(source) ? .installed(isPinned: false) : .notInstalled
            },
            installedVersionForSource: { _ in packageSettings == nil ? "1.2.3" : nil }
        )
        let bundledResourceURL = temporaryRoot.appendingPathComponent("bundle-resources", isDirectory: true)
        let bundledHomeURL = temporaryRoot.appendingPathComponent("bundled-home", isDirectory: true)
        if includeBundledPlugins {
            let handoff = bundledResourceURL.appendingPathComponent("pi-extensions/picky-handoff", isDirectory: true)
            let cli = bundledResourceURL.appendingPathComponent("pi-skills/picky-cli", isDirectory: true)
            try FileManager.default.createDirectory(at: handoff, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: cli, withIntermediateDirectories: true)
            let entry = handoff.appendingPathComponent("index.ts")
            try "// handoff v1\n".write(to: entry, atomically: true, encoding: .utf8)
            try "---\nname: picky-cli\ndescription: Picky CLI guidance\n---\n".write(
                to: cli.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8
            )
            try PickyExtensionInstaller.install(
                named: "picky-handoff", bundleResourceURL: bundledResourceURL, homeURL: bundledHomeURL, log: { _ in }
            ).get()
            try "// handoff v2\n".write(to: entry, atomically: true, encoding: .utf8)
        }
        let pluginCatalog = PickyHubPluginCatalogViewModel(
            curated: curated,
            pluginReloadController: pluginReloadController,
            bundled: PickyExtensionsSectionViewModel(bundleResourceURL: bundledResourceURL, homeURL: bundledHomeURL),
            defaults: defaults,
            installed: PickyHubInstalledResourcesViewModel(client: client, pluginReloadController: pluginReloadController)
        )
        let quickStartLauncher = PickyHubQuickStartLauncher(
            sessions: sessionListViewModel,
            defaultCwd: { "/tmp/hub-gallery" },
            presentSessionInHUD: { _ in },
            defaults: defaults,
            projectionTimeoutNanoseconds: 100_000_000
        )
        // Remote access renders from a controller with a fake gateway and a fake
        // socket: no Node process, no Tailscale CLI, no listening port. The
        // settings copy in the view model matches what the controller was built
        // with, which is what the app's save hook keeps in sync at runtime.
        let remoteSettings = PickyRemoteAccessSettings(
            enabled: true,
            entrance: .cloudflare,
            cloudflareURL: "https://picky.example.com",
            keepAwake: true
        )
        let remoteGateway = PickyHubRenderGalleryRemoteGateway()
        let remoteTransport = PickyHubRenderGalleryRemoteTransport()
        remoteAccess = PickyRemoteAccessController(
            settings: remoteSettings,
            gateway: remoteGateway,
            transport: remoteTransport,
            overlaySource: nil,
            hostEndpointSource: nil,
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: nil, dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            appSupportRoot: temporaryRoot,
            appVersion: "gallery",
            macName: "Gallery Mac",
            tokenFactory: { "gallery-token" }
        )
        remoteTransport.deliver(.devices([
            PickyRemoteDevice(
                id: "device-1",
                name: "iPhone",
                createdAt: Date(timeIntervalSince1970: 1_767_225_600),
                lastSeenAt: Date(timeIntervalSince1970: 1_767_225_600),
                online: true,
                pushEnabled: true
            ),
            PickyRemoteDevice(
                id: "device-2",
                name: "iPad",
                createdAt: Date(timeIntervalSince1970: 1_767_139_200),
                lastSeenAt: nil,
                online: false,
                pushEnabled: false
            ),
        ]))
        let settingsViewModel = PickySettingsViewModel(store: settingsStore)
        settingsViewModel.settings.remoteAccess = remoteSettings
        dependencies = PickyHubDependencies(
            companionManager: companionManager,
            sessionListViewModel: sessionListViewModel,
            settingsViewModel: settingsViewModel,
            settingsStore: settingsStore,
            appearanceStore: appearanceStore,
            fontScaleStore: fontScaleStore,
            hudVisibilityStore: hudVisibilityStore,
            updaterController: updaterController,
            pluginReloadController: pluginReloadController,
            agentClient: client,
            navigator: navigator,
            modalHost: PickyHubModalHost(),
            statisticsStore: statisticsStore,
            quickStartLauncher: quickStartLauncher,
            pluginCatalog: pluginCatalog,
            remoteAccess: remoteAccess
        )
    }

    /// The main conversation Recent Conversation shows: one message linked to a meeting and one to an inbox item.
    private static func seedMainConversation(_ manager: CompanionManager, start: Date) {
        manager.mainConversation.replaceMessages([
            PickyMainAgentMessage(
                role: .user, text: "What did we decide about the rollout?", createdAt: start,
                meeting: PickyMeetingReference(id: "m_gallery01", title: "Weekly product sync")
            ),
            PickyMainAgentMessage(role: .assistant, text: "You agreed to ship the beta on Thursday and keep the old flow behind a flag.", createdAt: start.addingTimeInterval(60)),
            PickyMainAgentMessage(
                role: .user, text: "Find out why the monthly report fails.", createdAt: start.addingTimeInterval(120),
                inboxItem: PickyInboxItemReference(id: "inbox-gallery-report", title: "Monthly report failed overnight")
            ),
            PickyMainAgentMessage(role: .assistant, text: "Running the report now. I'll tell you what I find.", createdAt: start.addingTimeInterval(128)),
            PickyMainAgentMessage(role: .assistant, text: "A code bug applies the 10% discount ten times, so the report stops on a negative total.", createdAt: start.addingTimeInterval(190)),
        ])
    }

    private static func makeGrantedPermissions() -> PickyPermissionMonitor {
        PickyPermissionMonitor(probes: .init(
            accessibility: { true },
            screenRecording: { true },
            microphone: { true },
            speechRecognition: { .authorized },
            persistedScreenContent: { true },
            persistScreenContent: {}
        ))
    }

    /// Temporary settings file holding the main-agent name state the scene
    /// needs, and the writable identity that reads it.
    private static func makeSettings(
        root: URL,
        nameSetupCompleted: Bool,
        displayName: String
    ) throws -> (PickySettingsStore, PickyMainAgentIdentityStore) {
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = store.load()
        settings.mainAgentNameSetupCompleted = nameSetupCompleted
        settings.mainAgentDisplayName = displayName
        try store.save(settings)
        return (store, PickyMainAgentIdentityStore(settingsStore: store))
    }

    func readPersistedSettings() -> PickySettings {
        PickySettingsStore(appSupportRoot: temporaryRoot).load()
    }

    func removeTemporaryState() {
        defaults.removePersistentDomain(forName: defaultsSuiteName)
        try? FileManager.default.removeItem(at: temporaryRoot)
    }

    private static let statisticsSnapshot = PickyHubStatisticsSnapshot(
        generatedAt: Date(timeIntervalSince1970: 1_784_000_120),
        records: [
            PickyHubPickleRecord(id: "gallery-fix", title: "Refine Hub gallery", project: "picky", cwd: "/tmp/picky", createdAt: Date(timeIntervalSince1970: 1_783_900_000), lastActivityAt: Date(timeIntervalSince1970: 1_784_000_000), followUpCount: 3, delegationCount: 2, reviewCount: 1, category: .fix, status: "completed", changedFileCount: 6, artifactCount: 1, toolCallCount: 42, subagentCount: 2, activeDurationMs: 2_820_000, totalTokens: 38_500),
            PickyHubPickleRecord(id: "gallery-research", title: "Compare local renderers", project: "picky", cwd: "/tmp/picky", createdAt: Date(timeIntervalSince1970: 1_783_800_000), lastActivityAt: Date(timeIntervalSince1970: 1_783_990_000), followUpCount: 1, delegationCount: 1, reviewCount: 2, category: .research, status: "completed", changedFileCount: 0, artifactCount: 2, toolCallCount: 18, subagentCount: 3, activeDurationMs: 5_460_000, totalTokens: 10_500),
            PickyHubPickleRecord(id: "gallery-create", title: "Build a workflow", project: "studio", cwd: "/tmp/studio", createdAt: Date(timeIntervalSince1970: 1_783_700_000), lastActivityAt: Date(timeIntervalSince1970: 1_783_980_000), followUpCount: 0, delegationCount: 1, reviewCount: 0, category: .create, status: "completed", changedFileCount: 11, artifactCount: 0, toolCallCount: 27, subagentCount: 0, activeDurationMs: 1_500_000, totalTokens: 0),
        ],
        usageSamples: [
            PickyHubUsageSample(day: "2026-07-13", provider: "Anthropic", model: "Claude Sonnet", project: "picky", inputTokens: 12_000, outputTokens: 3_000, cacheTokens: 1_500),
            PickyHubUsageSample(day: "2026-07-14", provider: "OpenAI", model: "GPT-5", project: "studio", inputTokens: 8_000, outputTokens: 2_000, cacheTokens: 500),
            PickyHubUsageSample(day: "2026-07-15", provider: "Anthropic", model: "Claude Sonnet", project: "picky", inputTokens: 16_000, outputTokens: 4_000, cacheTokens: 2_000),
        ],
        pendingClassificationCount: 1
    )

    private enum FixtureError: Error {
        case userDefaultsUnavailable
    }
}

final class PickyHubRenderGalleryClient: PickyAgentClient, @unchecked Sendable {
    private let lock = NSLock()
    private var subscribers: [AsyncStream<PickyClientEvent>.Continuation] = []
    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuation in lock.withLock { subscribers.append(continuation) } }
    }
    private func emit(_ event: PickyClientEvent) {
        for continuation in lock.withLock({ subscribers }) { continuation.yield(event) }
    }
    private let snapshot: PickyHubStatisticsSnapshot
    @MainActor private(set) var sentCommandTypes: [PickyCommandType] = []

    init(snapshot: PickyHubStatisticsSnapshot) {
        self.snapshot = snapshot
    }

    @MainActor var usedOnlyGalleryCommands: Bool {
        // Full-page settings mount the production model picker, which fetches
        // model choices and automatic Task presets. These are read-only too.
        sentCommandTypes.allSatisfy {
            [.getHubStatistics, .checkPackageUpdates, .inspectPackageConflicts,
             .listMainAgentModels, .getMainTaskModelPresets, .listPluginResources,
             .listConnectors, .listMcpServers, .listMemories, .getMemoryDreaming].contains($0)
        }
    }

    func connect() async { emit(.connected) }

    func submit(_: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "hub-gallery", message: "gallery")
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        await MainActor.run { sentCommandTypes.append(command.type) }
        if command.type == .listPluginResources {
            emit(.protocolEvent(PickyEventEnvelope(
                id: "hub-gallery-plugin-resources",
                protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(timeIntervalSince1970: 1_784_000_120),
                event: .pluginResourceList(Self.pluginResources(commandId: command.id))
            )))
            return
        }
        if let event = Self.integrationsAndMemoryReply(to: command) {
            emit(.protocolEvent(PickyEventEnvelope(
                id: "hub-gallery-\(command.type.rawValue)",
                protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(timeIntervalSince1970: 1_784_000_120),
                event: event
            )))
            return
        }
        guard command.type == .getHubStatistics else { return }
        emit(.protocolEvent(PickyEventEnvelope(
            id: "hub-gallery-statistics-result",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(timeIntervalSince1970: 1_784_000_120),
            event: .hubStatisticsResult(PickyHubStatisticsResultEvent(
                commandId: command.id,
                ok: true,
                errorMessage: nil,
                snapshot: snapshot
            ))
        )))
    }

    func disconnect() { emit(.disconnected) }

    /// Notion connected and Google not yet, two MCP servers besides Notion's, and a few memories.
    private static func integrationsAndMemoryReply(to command: PickyCommandEnvelope) -> PickyEvent? {
        func server(_ name: String, _ scope: String, _ state: String, _ transport: String, _ tools: [String], oauth: Bool) -> PickyMcpServer {
            let toolList = tools.map { "\"\($0)\"" }.joined(separator: ",")
            let json = """
            {"name":"\(name)","pickyScope":"\(scope)","enabled":true,"exposure":"codemode","transport":"\(transport)","state":"\(state)","tools":[\(toolList)],"usesOAuth":\(oauth)}
            """
            return try! JSONDecoder().decode(PickyMcpServer.self, from: Data(json.utf8))
        }
        switch command.type {
        case .listConnectors:
            return .connectorList(PickyConnectorListEvent(commandId: command.id, ok: true, connectors: [
                PickyConnectorStatus(id: .notion, state: .connected, account: nil, grantedServices: nil, requestedServices: nil, confirmGmail: nil, toolCount: 14, unavailableReason: nil, error: nil, needsReauthReason: nil),
                PickyConnectorStatus(id: .google, state: .disconnected, account: nil, grantedServices: nil, requestedServices: nil, confirmGmail: nil, toolCount: nil, unavailableReason: nil, error: nil, needsReauthReason: nil),
            ], errorMessage: nil))
        case .listMcpServers:
            return .mcpServerList(PickyMcpServerListEvent(commandId: command.id, ok: true, configPath: "/Users/gallery/.pi/agent/mcp.json", servers: [
                server("notion", "all", "connected", "https://mcp.notion.com/mcp", ["notion-search"], oauth: true),
                server("github", "all", "connected", "https://api.githubcopilot.com/mcp/", ["search_code", "get_issue"], oauth: true),
                server("linear", "main", "needs-auth", "https://mcp.linear.app/mcp", [], oauth: true),
            ], configErrors: [], errorMessage: nil))
        case .listMemories:
            let entries = [
                PickyMemoryEntry(memoryId: "gallery-1", scope: .user, projectId: nil, topic: "general", title: "Reply in Korean", content: "English terms are fine inside Korean sentences.", tier: .profile),
                PickyMemoryEntry(memoryId: "gallery-2", scope: .project, projectId: "shop", topic: "general", title: "Run the report after pricing changes", content: "pricing.py feeds the weekly report.", tier: .log),
            ]
            return .memoryList(PickyMemoryListEvent(commandId: command.id, ok: true, errorMessage: nil, snapshot: PickyMemorySnapshot(
                baseDir: "/Users/gallery/.pi/agent/memory", entries: entries,
                projects: [PickyMemoryProject(projectId: "shop", displayName: "shop")], readErrors: []
            )))
        default:
            return nil
        }
    }

    /// A diff-review package the catalog recognizes, one package and two folders it does not,
    /// one of which failed to load in the main agent's session.
    private static func pluginResources(commandId: String) -> PickyPluginResourceListEvent {
        let agentDir = "/Users/gallery/.pi/agent"
        return PickyPluginResourceListEvent(
            commandId: commandId, ok: true, agentDir: agentDir, live: true,
            resources: [
                PickyPluginResource(
                    id: "package:\(PickyCuratedPlugin.diffReview.source)", kind: .extension, origin: .package,
                    source: PickyCuratedPlugin.diffReview.source, name: "@ryan_nookpi/pi-extension-diff-review",
                    packageName: "@ryan_nookpi/pi-extension-diff-review", version: "1.2.3",
                    path: "\(agentDir)/npm/node_modules/@ryan_nookpi/pi-extension-diff-review",
                    commands: ["diff-review"], removal: .package
                ),
                PickyPluginResource(
                    id: "package:npm:@acme/pi-extension-open-pr", kind: .extension, origin: .package,
                    source: "npm:@acme/pi-extension-open-pr", name: "@acme/pi-extension-open-pr",
                    packageName: "@acme/pi-extension-open-pr", version: "0.2.4",
                    description: "Open the current branch pull request in your browser.",
                    path: "\(agentDir)/npm/node_modules/@acme/pi-extension-open-pr",
                    commands: ["open-pr"], removal: .package
                ),
                PickyPluginResource(
                    id: "local:\(agentDir)/extensions/notify/index.ts", kind: .extension, origin: .local,
                    source: "auto", name: "notify", path: "\(agentDir)/extensions/notify",
                    baseDir: "\(agentDir)/extensions", commands: ["notify", "notify-off"],
                    removal: .trash, trashPath: "\(agentDir)/extensions/notify"
                ),
                PickyPluginResource(
                    id: "local:\(agentDir)/extensions/slack-status/index.ts", kind: .extension, origin: .local,
                    source: "auto", name: "slack-status", path: "\(agentDir)/extensions/slack-status",
                    baseDir: "\(agentDir)/extensions", loadError: "Cannot find module '@slack/web-api'",
                    removal: .trash, trashPath: "\(agentDir)/extensions/slack-status"
                ),
            ],
            folder: nil, errorMessage: nil
        )
    }
}

private final class PickyHubRenderGallerySelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky = false
    private(set) var screenContextTargetRevision: UInt64 = 0

    func setScreenContextTarget(sessionID: String?, sticky: Bool) {
        screenContextTargetSessionID = sessionID
        screenContextTargetSticky = sessionID == nil ? false : sticky
        screenContextTargetRevision &+= 1
    }
}

private final class PickyHubRenderGalleryArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

private final class PickyHubRenderGalleryManualOrderStore: PickySessionManualOrderStoring {
    var manualOrder: [String] = []
    var isLegacyManualOrderReplayPending = false
}

private final class PickyHubRenderGalleryDraftStore: PickyComposerDraftStoring {
    private var values: [String: String] = [:]
    func draft(for sessionID: String) -> String? { values[sessionID] }
    func setDraft(_ draft: String?, for sessionID: String) { values[sessionID] = draft }
    func prune(knownSessionIDs: Set<String>) { values = values.filter { knownSessionIDs.contains($0.key) } }
}

private final class PickyHubRenderGalleryAttachmentStore: PickyComposerAttachmentDraftStoring {
    private var values: [String: [String]] = [:]
    func attachmentPaths(for sessionID: String) -> [String] { values[sessionID] ?? [] }
    func setAttachmentPaths(_ paths: [String], for sessionID: String) { values[sessionID] = paths }
    func prune(knownSessionIDs: Set<String>) { values = values.filter { knownSessionIDs.contains($0.key) } }
}

/// Reports the gateway as running the moment it is started, without a process.
@MainActor
private final class PickyHubRenderGalleryRemoteGateway: PickyRemoteGatewayControlling {
    private(set) var state: PickyRemoteGatewayState = .stopped {
        didSet { if state != oldValue { onStateChange?(state) } }
    }
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?

    func start(port: Int, hubToken: String, appSupportRoot: URL) {
        state = .running(port: port)
    }

    func stop() { state = .stopped }
    func stopAndWaitForExit() { stop() }
}

/// Connects instantly, drops everything it is asked to send, and lets the
/// fixture hand the controller a gateway message.
@MainActor
private final class PickyHubRenderGalleryRemoteTransport: PickyRemoteHubTransport {
    var onMessage: ((PickyGatewayToHubMessage) -> Void)?
    var onConnectedChange: ((Bool) -> Void)?

    func connect(url: URL, token: String) { onConnectedChange?(true) }
    func disconnect() { onConnectedChange?(false) }
    func send(_ message: PickyHubToGatewayMessage) {}
    func deliver(_ message: PickyGatewayToHubMessage) { onMessage?(message) }
}
