// plugins: browse the catalog, open a plugin's details, install it.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    /// A plugin the catalog recommends and that is not built in.
    static let plugin = PickyCuratedPlugin.delayedAction

    /// Hub dependencies identical to the shared fixture except for the plugin catalog, whose install state
    /// the guide controls. Nothing is installed or removed on disk: statuses come from a closure.
    @MainActor
    private static func pluginDependencies(hub: StageHubFixture, installed: Bool) throws -> PickyHubDependencies {
        let d = hub.dependencies
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("IntermediatePlugins-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        let curated = PickyCuratedPluginsViewModel(
            plugins: [.diffReview, .delayedAction, .cron],
            statusForSource: { source in
                if source == PickyCuratedPlugin.diffReview.source { return .installed(isPinned: false) }
                if source == plugin.source, installed { return .installed(isPinned: false) }
                return .notInstalled
            },
            installedVersionForSource: { source in
                source == PickyCuratedPlugin.diffReview.source ? "1.2.3" : (source == plugin.source && installed ? "1.0.2" : nil)
            }
        )
        let catalog = PickyHubPluginCatalogViewModel(
            curated: curated, pluginReloadController: d.pluginReloadController,
            bundled: PickyExtensionsSectionViewModel(bundleResourceURL: temp.appendingPathComponent("res"), homeURL: temp.appendingPathComponent("home")))
        return PickyHubDependencies(
            companionManager: d.companionManager, sessionListViewModel: d.sessionListViewModel,
            settingsViewModel: d.settingsViewModel, settingsStore: d.settingsStore, appearanceStore: d.appearanceStore,
            fontScaleStore: d.fontScaleStore, hudVisibilityStore: d.hudVisibilityStore, updaterController: d.updaterController,
            pluginReloadController: d.pluginReloadController, agentClient: d.agentClient, navigator: d.navigator,
            modalHost: PickyHubModalHost(), statisticsStore: d.statisticsStore, quickStartLauncher: d.quickStartLauncher,
            pluginCatalog: catalog, remoteAccess: d.remoteAccess)
    }

    @MainActor
    private static func renderPlugins(_ name: String, hub: StageHubFixture, dependencies: PickyHubDependencies, detail: Bool) throws {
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
                    PickyHubRootView(dependencies: dependencies, dockDisplayIDProvider: { nil })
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
        let before = try pluginDependencies(hub: hub, installed: false)
        try renderPlugins("ia-pl-list", hub: hub, dependencies: before, detail: false)
        try renderPlugins("ia-pl-detail", hub: hub, dependencies: before, detail: true)
        let after = try pluginDependencies(hub: hub, installed: true)
        try renderPlugins("ia-pl-list-installed", hub: hub, dependencies: after, detail: false)
        try renderPlugins("ia-pl-detail-installed", hub: hub, dependencies: after, detail: true)
    }

    // MARK: Geometry (Hub-local points, read from the rendered layers)

    static let plDetailButton = CGPoint(x: 276, y: 524)
    static let plInstallButton = CGPoint(x: 736, y: 479)

    private static func hubPoint(_ p: CGPoint) -> CGPoint { CGPoint(x: hubWindowOrigin.x + p.x, y: hubWindowOrigin.y + p.y) }
    private static var hubLayerOrigin: CGPoint { CGPoint(x: hubWindowOrigin.x - hubPad, y: hubWindowOrigin.y - hubPad) }
    private static var plCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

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
        s.cursor = lerp(hubPoint(plDetailButton), target, easeInOut(prog(t, 0.3, 0.9)))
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
        return GuideFrame(desktop: s, camera: plCamera)
    }
}
