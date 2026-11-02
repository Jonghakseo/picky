//
//  PickyHubSettingsRuntimeContractTests.swift
//  PickyTests
//
//  Production Root/Settings contracts exercised through native AppKit output.
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubSettingsRuntimeContractTests {
    @Test func toolsDeepLinkMountsSettingsAndExpandsBuiltinToolsOnFirstVisit() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        let (window, host) = mountProductionHub(fixture)
        defer {
            window.contentView = nil
            window.close()
            dismantle(host)
            fixture.removeTemporaryState()
        }

        host.layoutSubtreeIfNeeded()
        #expect(nativePopUpButtons(in: host).filter { $0.itemTitles.first == "70%" && $0.itemTitles.last == "250%" }.isEmpty)
        // The conversation page stays mounted, so only a scroll view that appears
        // after the deep link can belong to Settings.
        let existingScrollViews = Set(scrollViews(in: host).map(ObjectIdentifier.init))
        func settingsScrollView() -> NSScrollView? {
            scrollViews(in: host).first {
                !existingScrollViews.contains(ObjectIdentifier($0))
                    && ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height
            }
        }

        let url = try #require(URL(string: "picky://settings/tools"))
        fixture.navigator.apply(deepLink: try #require(PickyDeepLink(url: url)))

        // Which group and disclosure the link names is covered by
        // PickyHubSettingsGroupingTests. This checks that the mounted page
        // consumed the request and scrolled the built-in tools, which sit
        // below the fold, into reach. This is a content assertion, not a
        // latency budget; deferred SwiftUI scrolling needs the main queue.
        #expect(await waitForHostAsync(host, timeout: 5) {
            guard fixture.navigator.pendingSettingsNavigation == nil,
                  let scrollView = settingsScrollView() else { return false }
            return scrollView.contentView.bounds.origin.y + scrollView.contentInsets.top > 1
        })
        #expect(fixture.navigator.selectedPage == .settings)
        saveSnapshot(of: host, named: "deeplink.png")
    }

    @Test func groupNavigationScrollsToTheTargetGroupAndConsumesTheRequest() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        fixture.navigator.select(.settings)
        let (window, host) = mountProductionHub(fixture)
        defer {
            window.contentView = nil
            window.close()
            dismantle(host)
            fixture.removeTemporaryState()
        }

        func settingsScrollView() -> NSScrollView? {
            scrollablePageViews(in: host).first
        }
        try #require(await waitForHostAsync(host, timeout: 5) { settingsScrollView() != nil })
        let scrollView = try #require(settingsScrollView())
        let initialOffset = scrollView.contentView.bounds.origin.y

        fixture.navigator.showSettings(group: .agents)

        // The Agents group starts below the General rows, so reaching it must
        // move the page. Where the heading lands relative to the pinned badges
        // is covered by the scroll alignment test below.
        #expect(await waitForHostAsync(host, timeout: 5) {
            fixture.navigator.pendingSettingsNavigation == nil
                && scrollView.contentView.bounds.origin.y > initialOffset + 1
        })
        saveSnapshot(of: host, named: "settings-group-agents-target.png")
    }

    @Test func scrollAlignmentPlacesTheTargetHeadingExactlyBelowThePinnedBadges() {
        let scrollView = NSScrollView(frame: NSRect(x: 0, y: 0, width: 600, height: 400))
        scrollView.automaticallyAdjustsContentInsets = false
        scrollView.contentInsets = NSEdgeInsets(top: 28, left: 0, bottom: 0, right: 0)
        scrollView.documentView = FlippedDocumentView(frame: NSRect(x: 0, y: 0, width: 600, height: 3000))
        scrollView.layoutSubtreeIfNeeded()
        let coordinator = PickyHubSettingsScrollCoordinator()
        coordinator.attach(to: scrollView)
        func scroll(to y: CGFloat) {
            scrollView.contentView.scroll(to: CGPoint(x: 0, y: y))
            scrollView.reflectScrolledClipView(scrollView.contentView)
        }

        // A heading 10pt from the viewport top sits under 80pt of pinned badges.
        // Scrolling back by the 70pt it is short leaves it exactly at the clearance.
        scroll(to: 500)
        #expect(coordinator.align(targetOffset: 10, below: 80))
        #expect(abs(scrollView.contentView.bounds.origin.y - 430) <= 0.5)

        // A heading that already clears the badges is left alone.
        #expect(!coordinator.align(targetOffset: 90, below: 80))
        #expect(abs(scrollView.contentView.bounds.origin.y - 430) <= 0.5)

        // Near the top the page cannot scroll past its inset.
        scroll(to: -8)
        #expect(coordinator.align(targetOffset: 10, below: 80))
        #expect(abs(scrollView.contentView.bounds.origin.y + 28) <= 0.5)
    }

    @Test func selectingSettingsAgainResetsItsScrollViewToTop() throws {
        let fixture = try PickyHubRenderGalleryFixture()
        fixture.navigator.select(.settings)
        let (window, host) = mountProductionHub(fixture)
        defer {
            window.contentView = nil
            window.close()
            dismantle(host)
            fixture.removeTemporaryState()
        }

        #expect(waitForHost(host) { !scrollablePageViews(in: host).isEmpty })
        let scrollView = try #require(scrollablePageViews(in: host).first)
        let documentView = try #require(scrollView.documentView)
        let initialOffset = scrollView.contentView.bounds.origin.y
        let maximumOffset = documentView.bounds.height - scrollView.contentView.bounds.height
        let scrolledOffset = min(initialOffset + 280, maximumOffset)
        try #require(scrolledOffset > initialOffset + 1)
        scrollView.contentView.scroll(to: CGPoint(x: 0, y: scrolledOffset))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        #expect(scrollView.contentView.bounds.origin.y > initialOffset + 1)

        fixture.navigator.select(.dashboard)
        #expect(waitForHost(host) { fixture.navigator.selectedPage == .dashboard })
        fixture.navigator.select(.settings)

        #expect(waitForHost(host) {
            abs(scrollView.contentView.bounds.origin.y + scrollView.contentInsets.top) <= 0.5
        })
    }

    @Test func reportTerminalAndUpdateChannelMenusPersistIndependentSelectionsFromNativeActions() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        let (window, host) = mountProductionHub(fixture)
        defer {
            window.contentView = nil
            window.close()
            dismantle(host)
            fixture.removeTemporaryState()
        }

        fixture.navigator.select(.settings)
        try #require(waitForHost(host) {
            nativePopUpButtons(in: host).filter { $0.itemTitles.first == "70%" && $0.itemTitles.last == "250%" }.count == 2
        })

        let reportMenu = try popup(
            in: host,
            accessibilityLabel: L10n.t("hub.settings.reportFontScale"),
            items: percentageItems
        )
        let terminalMenu = try popup(
            in: host,
            accessibilityLabel: L10n.t("hub.settings.terminalFontScale"),
            items: percentageItems
        )
        let updateChannelMenu = try popup(
            in: host,
            accessibilityLabel: L10n.t("hub.settings.updateChannel"),
            items: PickyUpdateChannel.allCases.map(\.displayName)
        )

        let channel: PickyUpdateChannel = fixture.readPersistedSettings().updateChannel == .beta ? .stable : .beta
        try select("130%", in: reportMenu)
        try select("190%", in: terminalMenu)
        try select(channel.displayName, in: updateChannelMenu)

        try await waitUntilPersisted {
            host.layoutSubtreeIfNeeded()
            let settings = fixture.readPersistedSettings()
            return settings.fontScales.markdownReport == 1.3
                && settings.fontScales.terminal == 1.9
                && settings.updateChannel == channel
        }

        let persisted = fixture.readPersistedSettings()
        #expect(persisted.fontScales.markdownReport == 1.3)
        #expect(persisted.fontScales.terminal == 1.9)
        #expect(persisted.updateChannel == channel)
    }

    @Test func languageChangesRefreshNativeLabelsWithoutReplacingTheMenu() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let fixture = try PickyHubRenderGalleryFixture()
            fixture.navigator.select(.settings)
            let (window, host) = mountProductionHub(fixture)
            defer { window.contentView = nil; window.close(); dismantle(host); fixture.removeTemporaryState() }
            let keys = ["hub.settings.appearance.dark", "hub.settings.appearance.light"]
            try #require(waitForHost(host) { nativePopUpButtons(in: host).contains { $0.itemTitles == keys.map { L10n.t($0) } } })
            let control = try popup(in: host, accessibilityLabel: L10n.t("hub.settings.appearance"), items: keys.map { L10n.t($0) })
            let menu = control.menu
            let items = control.itemArray
            try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
                try #require(waitForHost(host) {
                    control.itemTitles == keys.map { L10n.t($0) }
                        && control.accessibilityLabel() == L10n.t("hub.settings.appearance")
                })
                #expect(control.menu === menu)
                #expect(zip(control.itemArray, items).allSatisfy { $0 === $1 })
            }
        }
    }

    private var percentageItems: [String] {
        (7...25).map { "\($0 * 10)%" }
    }

    private func mountProductionHub(_ fixture: PickyHubRenderGalleryFixture) -> (NSWindow, NSHostingView<AnyView>) {
        let root = AnyView(
            PickyAppFontScaleRoot(store: fixture.fontScaleStore) {
                PickyHubRootView(dependencies: fixture.dependencies, dockDisplayIDProvider: { nil })
                    .environmentObject(fixture.appearanceStore)
                    .environmentObject(fixture.hudVisibilityStore)
                    .environmentObject(fixture.updaterController)
                    .environmentObject(fixture.pluginReloadController)
                    .transaction { $0.disablesAnimations = true }
                    .frame(width: 1020, height: 720)
            }
        )
        let host = NSHostingView(rootView: AnyView(LocalizedHostingRoot { root }))
        host.frame = NSRect(x: 0, y: 0, width: 1020, height: 720)
        let window = PickyHubWindow(
            contentRect: host.frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.contentView = host
        host.frame = window.contentView?.bounds ?? host.frame
        window.layoutIfNeeded()
        // Attach the production full-size titlebar geometry, but never order or activate this window.
        return (window, host)
    }

    private func popup(
        in host: NSView,
        accessibilityLabel: String,
        items: [String]
    ) throws -> NSPopUpButton {
        let matches = nativePopUpButtons(in: host).filter {
            $0.itemTitles == items && PickyHubAccessibilityObservation.label(of: $0) == accessibilityLabel
        }
        guard matches.count == 1, let popup = matches.first else {
            throw RuntimeContractError.popupNotFound(label: accessibilityLabel, count: matches.count)
        }
        return popup
    }

    private func select(_ title: String, in popup: NSPopUpButton) throws {
        popup.selectItem(withTitle: title)
        guard popup.titleOfSelectedItem == title else {
            throw RuntimeContractError.optionNotFound(title)
        }
        guard popup.sendAction(popup.action, to: popup.target) else {
            throw RuntimeContractError.actionNotDelivered(title)
        }
    }

    private func waitForHost(
        _ host: NSHostingView<AnyView>,
        timeout: TimeInterval = 1,
        until condition: @escaping () -> Bool
    ) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            host.layoutSubtreeIfNeeded()
            if condition() { return true }
            RunLoop.main.run(mode: .default, before: min(deadline, Date().addingTimeInterval(0.01)))
        } while Date() < deadline
        host.layoutSubtreeIfNeeded()
        return condition()
    }

    /// Let the main queue finish AppKit's first layout and deferred SwiftUI
    /// scrolling. A nested synchronous RunLoop does not service that queue.
    private func waitForHostAsync(
        _ host: NSHostingView<AnyView>,
        timeout: TimeInterval,
        until condition: @escaping () -> Bool
    ) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            host.layoutSubtreeIfNeeded()
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        } while Date() < deadline
        return condition()
    }

    private func waitUntilPersisted(
        timeout: TimeInterval = 2,
        _ condition: @escaping @MainActor () -> Bool
    ) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        throw RuntimeContractError.persistenceTimedOut
    }

    private func nativePopUpButtons(in view: NSView) -> [NSPopUpButton] {
        (view as? NSPopUpButton).map { [$0] } ?? view.subviews.flatMap(nativePopUpButtons)
    }

    private func scrollViews(in view: NSView) -> [NSScrollView] {
        (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrollViews)
    }

    /// Scroll views of the page area that hold more than they show. The sidebar also scrolls once its rows outgrow the
    /// window, so anything that starts inside the sidebar column is left out.
    private func scrollablePageViews(in host: NSView) -> [NSScrollView] {
        scrollViews(in: host).filter { scrollView in
            scrollView.convert(scrollView.bounds, to: host).minX >= PickyHubTheme.Layout.sidebarWidth
                && (scrollView.documentView?.bounds.height ?? 0) > scrollView.contentView.bounds.height
        }
    }

    /// PNG for human review only; nothing asserts on it.
    private func saveSnapshot(of host: NSView, named name: String) {
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let output = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/perf/hub-focus/\(name)")
        try? FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: output)
    }

    private final class FlippedDocumentView: NSView {
        override var isFlipped: Bool { true }
    }

    private func dismantle(_ host: NSHostingView<AnyView>) {
        host.rootView = AnyView(EmptyView())
        host.frame = .zero
        host.layoutSubtreeIfNeeded()
    }

    private enum RuntimeContractError: Error {
        case popupNotFound(label: String, count: Int)
        case optionNotFound(String)
        case actionNotDelivered(String)
        case persistenceTimedOut
    }
}
