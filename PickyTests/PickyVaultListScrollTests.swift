//
//  PickyVaultListScrollTests.swift
//  PickyTests
//
//  An import brings hundreds of logins into the Vault's list. The page must build only the rows near the viewport, in a window of
//  the Hub's style, and still reach the last one (docs/perf-profiling.md, 2026-11 Vault list).
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyVaultListScrollTests {
    private static let chrome = PickyVaultSource(kind: .chrome, label: "Personal")

    private func login(_ index: Int, enabled: Bool, source: PickyVaultSource?) -> PickyVaultItem {
        let host = String(format: "site%03d.example.com", index)
        return PickyVaultItem(
            id: "item-\(index)", name: host, kind: .login,
            target: PickyVaultTarget(hosts: [host], username: String(format: "user%03d@example.com", index)),
            enabled: enabled, createdAt: Date(timeIntervalSince1970: 0), source: source
        )
    }

    /// `opened`: an opened group of 300 turned-off logins. Otherwise 300 logins in use, each row with its two menus.
    @Test(arguments: [true, false])
    func aListOfThreeHundredLoginsBuildsOnlyTheRowsNearTheViewport(opened: Bool) async throws {
        let items = opened
            ? (0..<6).map { login($0, enabled: $0 < 3, source: nil) } + (10..<310).map { login($0, enabled: false, source: Self.chrome) }
            : (0..<300).map { login($0, enabled: true, source: Self.chrome) }
        let values = PickyVaultInMemoryValueStore()
        for item in items { try values.write("value", itemID: item.id, slot: .password) }
        let store = PickyVaultStore(environment: .init(send: { _ in }, log: { _ in }, values: values))
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: items, grants: [], notices: []))
        await store.settleForTesting()

        let navigator = PickyHubNavigator()
        let modalHost = PickyHubModalHost()
        let size = CGSize(width: 890, height: 700)
        let root = AnyView(PickyHubVaultContent(store: store, modalHost: modalHost, expanded: opened ? [Self.chrome] : [])
            .environmentObject(navigator)
            .environmentObject(modalHost)
            .environment(\.pickyHubTypographyEnabled, true)
            .environment(\.pickyHubContentWidth, PickyHubGridPolicy.contentWidth(forViewportWidth: size.width))
            .frame(width: size.width, height: size.height, alignment: .top))
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(origin: .zero, size: size)
        // Unshown window only, in the Hub's style: never ordered, activated, or drawn on the user's desktop.
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer {
            window.contentView = nil
            host.rootView = AnyView(EmptyView())
            window.close()
        }

        // Every row holds one switch, so the switches in the view tree are the rows that were built.
        try #require(try await waitFor(host) { self.switches(in: host) > 0 })
        let scroll = try #require(scrollViews(in: host).max { ($0.documentView?.bounds.height ?? 0) < ($1.documentView?.bounds.height ?? 0) })
        #expect((scroll.documentView?.bounds.height ?? 0) > size.height * 10, "The page holds every login")
        #expect(switches(in: host) < 60, "Rows far below the viewport must not be built")

        // Lazy content refines its estimated height as the end comes into view.
        var builtWhileScrolling = 0
        try #require(try await waitFor(host) {
            let clip = scroll.contentView
            let maximumY = max(0, (scroll.documentView?.bounds.height ?? 0) - clip.bounds.height)
            clip.scroll(to: CGPoint(x: 0, y: maximumY))
            scroll.reflectScrolledClipView(clip)
            builtWhileScrolling = max(builtWhileScrolling, self.switches(in: host))
            return maximumY > 0 && abs(clip.bounds.origin.y - maximumY) < 1 && self.switches(in: host) > 0
        })
        #expect(builtWhileScrolling < 60, "Rows that scrolled out of view must be released")
    }

    private func waitFor(_ host: NSView, until condition: () -> Bool) async throws -> Bool {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        repeat {
            host.layoutSubtreeIfNeeded()
            if condition() { return true }
            try await Task.sleep(for: .milliseconds(10))
        } while ContinuousClock.now < deadline
        host.layoutSubtreeIfNeeded()
        return condition()
    }

    private func scrollViews(in view: NSView) -> [NSScrollView] {
        ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
    }

    private func switches(in view: NSView) -> Int {
        (view is NSSwitch ? 1 : 0) + view.subviews.reduce(0) { $0 + switches(in: $1) }
    }
}
