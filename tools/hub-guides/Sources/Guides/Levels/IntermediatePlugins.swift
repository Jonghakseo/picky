// plugins: browse the catalog, open a plugin's details, install it.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    /// A plugin the catalog recommends and that is not built in.
    static let plugin = PickyCuratedPlugin.delayedAction

    /// Hub dependencies identical to the shared fixture except for the plugin catalog, whose install state
    /// the guide controls. Nothing is installed or removed on disk: statuses come from a closure. The catalog is the
    /// app's (`curatedDefaults`); Cron, part of Picky, is installed, and the guide's plugin only once `installed`.
    @MainActor
    private static func pluginDependencies(hub: StageHubFixture, installed: Bool) throws -> PickyHubDependencies {
        let d = hub.dependencies
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("IntermediatePlugins-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        let curated = PickyCuratedPluginsViewModel(
            plugins: PickyCuratedPlugin.curatedDefaults,
            statusForSource: { source in
                if source == PickyCuratedPlugin.cron.source { return .installed(isPinned: false) }
                if source == plugin.source, installed { return .installed(isPinned: false) }
                return .notInstalled
            },
            installedVersionForSource: { source in source == plugin.source && installed ? "1.0.2" : nil }
        )
        let catalog = PickyHubPluginCatalogViewModel(
            curated: curated, pluginReloadController: d.pluginReloadController,
            // No bundled features: their cards would lead the recommended list and move the plugin the clips click.
            bundled: PickyExtensionsSectionViewModel(bundleResourceURL: temp.appendingPathComponent("res"),
                                                     homeURL: temp.appendingPathComponent("home"), features: []))
        return PickyHubDependencies(
            companionManager: d.companionManager, sessionListViewModel: d.sessionListViewModel,
            settingsViewModel: d.settingsViewModel, settingsStore: d.settingsStore, appearanceStore: d.appearanceStore,
            fontScaleStore: d.fontScaleStore, hudVisibilityStore: d.hudVisibilityStore, updaterController: d.updaterController,
            pluginReloadController: d.pluginReloadController, agentClient: d.agentClient, navigator: d.navigator,
            modalHost: PickyHubModalHost(), statisticsStore: d.statisticsStore, presentSessionInHUD: d.presentSessionInHUD,
            pluginCatalog: catalog, remoteAccess: d.remoteAccess)
    }

    /// The catalogs before and after the install, built and settled by `preparePlugins`.
    @MainActor private static var preparedPlugins: (before: PickyHubDependencies, after: PickyHubDependencies)?

    /// Runs the catalog's update and duplicate checks to their answer (the stage client reports nothing to update), so the
    /// page shows what it settles on instead of "Checking for plugin updates…". Async: the checks answer on later turns.
    @MainActor
    static func preparePlugins(hub: StageHubFixture) async throws {
        try await settle(hub.dependencies.pluginCatalog)
        let before = try pluginDependencies(hub: hub, installed: false)
        let after = try pluginDependencies(hub: hub, installed: true)
        try await settle(before.pluginCatalog)
        try await settle(after.pluginCatalog)
        preparedPlugins = (before, after)
    }

    @MainActor
    private static func settle(_ catalog: PickyHubPluginCatalogViewModel) async throws {
        catalog.refresh()
        let deadline = Date().addingTimeInterval(2)
        while !catalog.curated.hasCompletedUpdateCheck {
            if Date() >= deadline { throw StageError.bitmap("plugin update check did not answer") }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        // One more turn for the duplicate check, which answers on the same path.
        try await Task.sleep(nanoseconds: 20_000_000)
    }

    @MainActor
    private static func renderPlugins(_ name: String, hub: StageHubFixture, dependencies: PickyHubDependencies, detail: Bool,
                                      scrolledBy: CGFloat = 0) throws {
        let host = dependencies.modalHost
        host.dismiss()
        if detail, let item = dependencies.pluginCatalog.items.first(where: { $0.id == plugin.id }) {
            host.present(width: 540, accessibilityLabel: item.title) {
                PickyHubPluginDetailDialog(item: item, onInstall: {}, onRemove: {})
            }
        }
        defer { host.dismiss() }
        hub.navigator.select(.plugins)
        try StageLayers.render(name, size: PickyHubTheme.Layout.defaultWindowSize, pad: hubPad) {
            ZStack(alignment: .topLeading) {
                PickyAppFontScaleRoot(store: hub.fontScaleStore) {
                    Group {
                        if scrolledBy > 0 {
                            // The Plugins page scrolled down (the root view cannot be scrolled offscreen): the production
                            // page in the Hub's shell, its content moved up under a still sidebar.
                            AdvHubShell(hub: hub) {
                                GeometryReader { viewport in
                                    PickyHubPluginsPage(dependencies: dependencies)
                                        .frame(width: viewport.size.width, height: viewport.size.height + scrolledBy)
                                        .offset(y: -scrolledBy)
                                }
                                .clipped()
                            }
                        } else {
                            PickyHubRootView(dependencies: dependencies, dockDisplayIDProvider: { nil })
                        }
                    }
                        .environmentObject(hub.appearanceStore)
                        .environmentObject(hub.hudVisibilityStore)
                        .environmentObject(hub.updaterController)
                        .environmentObject(hub.pluginReloadController)
                        .preferredColorScheme(.dark)
                }
                TrafficLights().padding(.leading, 18).padding(.top, 16)
            }
            .frame(width: PickyHubTheme.Layout.defaultWindowSize.width, height: PickyHubTheme.Layout.defaultWindowSize.height)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 1))
            .shadow(color: .black.opacity(0.4), radius: 20, x: 0, y: 10)
        }
    }

    static func renderPluginLayers(hub: StageHubFixture) throws {
        guard let (before, after) = preparedPlugins else { throw StageError.bitmap("call preparePlugins() before rendering the plugins guide") }
        try renderPlugins("ia-pl-list", hub: hub, dependencies: before, detail: false)
        try renderPlugins("ia-pl-detail", hub: hub, dependencies: before, detail: true)
        // Step 3: scrolled down to Installed extensions, where the plugin now is.
        try renderPlugins("ia-pl-list-installed", hub: hub, dependencies: after, detail: false, scrolledBy: plInstalledScroll)
        try renderPlugins("ia-pl-detail-installed", hub: hub, dependencies: after, detail: true)
    }

    // MARK: Geometry (Hub-local points, read from the rendered layers)

    /// Step 3's scroll: Installed extensions with the plugin in it, the page's end at the window's bottom as a real scroll stops.
    static var plInstalledScroll: CGFloat { 1420 - PickyHubTheme.Layout.defaultWindowSize.height }
    /// "View details" on Delayed action, the first recommended card.
    static let plDetailButton = CGPoint(x: 276, y: 508)
    /// Just right of the dialog's Installed badge (window points, measured on the English layer). The dialog is centered in
    /// the window, so this and the Install button are measured from the window's middle.
    static var plInstalledBadgeRest: CGPoint { CGPoint(x: 336, y: PickyHubTheme.Layout.defaultWindowSize.height / 2 + 81) }
    /// The detail dialog's Install button; the English dialog is one line taller.
    static var plInstallButton: CGPoint {
        CGPoint(x: 736, y: PickyHubTheme.Layout.defaultWindowSize.height / 2 + (StageLang.isEnglish ? 128 : 120))
    }

    /// Where the Hub window sits on the desktop, and the shadow margin around its layer.
    static let hubWindowOrigin = CGPoint(x: 290, y: 100)
    static let hubPad: CGFloat = 24

    private static func hubPoint(_ p: CGPoint) -> CGPoint { CGPoint(x: hubWindowOrigin.x + p.x, y: hubWindowOrigin.y + p.y) }
    private static var hubLayerOrigin: CGPoint { CGPoint(x: hubWindowOrigin.x - hubPad, y: hubWindowOrigin.y - hubPad) }
    private static var plCamera: Camera { AdvancedGuides.hubPageCamera() }
    /// Step 3: zoom 1.3, ending 4 pt below the window's bottom edge. At the page's end (the scroll a real window stops at)
    /// the frame then starts in the gap between a card row's category line and its buttons, with the whole installed list
    /// in view (measured on a full-height render); the window's top, traffic lights included, is out of the frame.
    private static var plInstalledCamera: Camera {
        Camera(zoom: 1.3, focus: CGPoint(x: 800, y: hubWindowOrigin.y + PickyHubTheme.Layout.defaultWindowSize.height + 4 - 300 / (600.0 / 900 * 1.3)))
    }

    // MARK: Clips

    /// Open a plugin's details from its card.
    static let pluginOpen = GuideClip(duration: 4.4) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showBrowser = false
        let target = hubPoint(plDetailButton)
        s.cursor = lerp(CGPoint(x: 1050, y: 700), target, easeInOut(prog(t, 0.3, 0.9)))
        if t >= 1.5 && t < 1.95 { s.clickRipple = (target, prog(t, 1.5, 0.45)) }
        let opened = t >= 1.7
        s.windows = [StageOverlay(name: opened ? "ia-pl-detail" : "ia-pl-list", origin: hubLayerOrigin)]
        return GuideFrame(desktop: s, camera: plCamera)
    }

    /// Install from the dialog; the plugin shows as installed.
    static let pluginInstall = GuideClip(duration: 4.6) { t in
        var s = DesktopState()
        s.mascot = nil
        s.showBrowser = false
        let target = hubPoint(plInstallButton)
        // After the click the button turns into a red Remove; the pointer moves off it, beside the Installed badge.
        s.cursor = t < 2.4 ? lerp(hubPoint(plDetailButton), target, easeInOut(prog(t, 0.3, 0.9)))
                           : pointerPath(t, from: target, to: hubPoint(plInstalledBadgeRest), start: 2.4, duration: 0.8)
        if t >= 1.5 && t < 1.95 { s.clickRipple = (target, prog(t, 1.5, 0.45)) }
        s.windows = [StageOverlay(name: t >= 1.8 ? "ia-pl-detail-installed" : "ia-pl-detail", origin: hubLayerOrigin)]
        return GuideFrame(desktop: s, camera: plCamera)
    }

    /// The catalog afterwards: the plugin is installed and live sessions pick it up without a reload.
    static let pluginDone = GuideClip(duration: 0, stillTime: 0) { _ in
        var s = DesktopState()
        s.mascot = nil
        s.showBrowser = false
        s.showPointer = false
        s.windows = [StageOverlay(name: "ia-pl-list-installed", origin: hubLayerOrigin)]
        return GuideFrame(desktop: s, camera: plInstalledCamera)
    }
}
