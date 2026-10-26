import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubStatisticsScrollTests {
    @Test(arguments: [PickyHubStatisticsTab.rhythm, .usage], [830.0, 570.0])
    func longTablesKeepSelectableRowsReachableWithoutMountingEveryItem(tab: PickyHubStatisticsTab, width: Double) async throws {
        try await verifyTable(tab: tab, width: width, count: 300)
    }

    @Test(arguments: [PickyHubStatisticsTab.rhythm, .usage], [830.0, 570.0])
    func shortTablesFitWrappedRowsWithoutVerticalOverflow(tab: PickyHubStatisticsTab, width: Double) async throws {
        try await verifyTable(tab: tab, width: width, count: 3)
    }

    private func verifyTable(tab: PickyHubStatisticsTab, width: Double, count: Int) async throws {
        let now = Date()
        let prefix = tab == .rhythm ? "Scroll record " : "Scroll model "
        let firstTitle = prefix + "0 with a long title that must wrap onto several lines without losing the final word ZEBRA"
        let records: [PickyHubPickleRecord] = (0..<count).map { (index: Int) -> PickyHubPickleRecord in
            let activity = now.addingTimeInterval(-Double(index + 1))
            return PickyHubPickleRecord(
                id: "scroll-record-\(index)", title: index == 0 ? firstTitle : prefix + "\(index)",
                project: index == count - 1 ? "last-project" : "scroll-project",
                cwd: nil, createdAt: activity, lastActivityAt: activity,
                followUpCount: index, delegationCount: 2, reviewCount: 1, category: .fix
            )
        }
        let day = PickyHubStatisticsAggregator.dayString(now)
        let usage: [PickyHubUsageSample] = (0..<count).map { index in
            PickyHubUsageSample(
                day: day, provider: "scroll-provider", model: index == 0 ? firstTitle : prefix + "\(index)",
                project: nil, inputTokens: count - index, outputTokens: 0, cacheTokens: 0
            )
        }
        let snapshot = PickyHubStatisticsSnapshot(
            generatedAt: now, records: tab == .rhythm ? records : [],
            usageSamples: tab == .usage ? usage : [], pendingClassificationCount: 0
        )
        let fixture = try PickyHubRenderGalleryFixture(snapshot: snapshot)
        defer { fixture.removeTemporaryState() }
        fixture.statisticsStore.filter.period = .all
        fixture.navigator.showStatistics(tab: tab, anchor: tab == .rhythm ? .pickleRecords : nil)
        fixture.statisticsStore.refresh()
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while fixture.statisticsStore.state.snapshot == nil, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        try #require(fixture.statisticsStore.state.snapshot != nil)

        let narrow = width < 600
        let height = narrow ? 560.0 : 720.0
        let root = AnyView(PickyHubStatisticsPage(dependencies: fixture.dependencies)
            .environmentObject(fixture.navigator)
            .environmentObject(fixture.statisticsStore)
            .environment(\.pickyHubTextSelectionEnabled, true)
            .environment(\.pickyAppFontScale, narrow ? 1.3 : 1)
            .environment(\.pickyHubContentWidth, width - 60)
            .frame(width: width, height: height)
            .background(PickyHubTheme.Colors.canvas)
            .preferredColorScheme(narrow ? .dark : .light))
        let host = NSHostingView(rootView: root)
        host.appearance = NSAppearance(named: narrow ? .darkAqua : .aqua)
        host.frame = NSRect(x: 0, y: 0, width: width, height: height)
        // Unshown window only. Never order, activate, or affect the user's desktop.
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer {
            window.contentView = nil
            host.rootView = AnyView(EmptyView())
            window.close()
        }

        try #require(try await waitFor(host) { self.tableTexts(in: host).contains { $0.string == firstTitle } })
        let verticalScroll = try #require(scrollViews(in: host).last { !self.tableTexts(in: $0).isEmpty })
        if count == 3 {
            try #require(try await waitFor(host) {
                abs((verticalScroll.documentView?.bounds.height ?? 0) - verticalScroll.contentView.bounds.height) <= 1
                    && verticalScroll.contentView.bounds.height < PickyHubTheme.Layout.tableViewportMaxHeight
            })
        }
        // Reveal the table through the page's real enclosing scroll view.
        verticalScroll.scrollToVisible(verticalScroll.bounds)
        try #require(try await waitFor(host) {
            self.tableTexts(in: host).contains { $0.string == firstTitle && self.isVisible($0.view, in: host) }
        })
        let initiallyMounted = tableTexts(in: host)
        #expect(host.bounds.size == CGSize(width: width, height: height))
        print("Hub \(tab.rawValue) viewport width=\(width) mounted=\(initiallyMounted.count) total=\(count)")
        #expect(initiallyMounted.count < 100, "A bounded viewport must not create all 300 selectable rows")
        let headingKey = tab == .rhythm ? "hub.stats.work.records.task" : "hub.stats.usage.models.model"
        let headingTitle = L10n.t(headingKey)
        #expect(initiallyMounted.allSatisfy { !$0.isEditable })
        let first = try #require(initiallyMounted.first { $0.string == firstTitle })
        // Every other title fits on one line, so a wrapped title is clearly taller than they are.
        let oneLine = try #require(initiallyMounted.first { $0.string == prefix + "1" })
        #expect(first.view.frame.height > oneLine.view.frame.height * 1.8, "Long titles must wrap, not truncate")
        try saveViewportIfRequested(host, name: "\(tab.rawValue)-\(Int(width))-\(count)-first.png")

        // Lazy content refines its estimated document height as the end mounts.
        let lastTitle = prefix + "\(count - 1)"
        try #require(try await waitFor(host) {
            let maximumY = max(0, (verticalScroll.documentView?.bounds.height ?? 0) - verticalScroll.contentView.bounds.height)
            verticalScroll.contentView.scroll(to: CGPoint(x: 0, y: maximumY))
            verticalScroll.reflectScrolledClipView(verticalScroll.contentView)
            return self.tableTexts(in: host).contains { $0.string == lastTitle && self.isVisible($0.view, in: host) }
        })
        let last = try #require(tableTexts(in: host).first { $0.string == lastTitle })
        #expect(!last.isEditable)
        #expect(pickySelectableTexts(in: verticalScroll).contains { $0.string == headingTitle && isVisible($0.view, in: host) },
                "Column headings must remain visible at the last row")
        #expect(tableTexts(in: host).count < 100)
        #expect(host.bounds.size == CGSize(width: width, height: height))
        try saveViewportIfRequested(host, name: "\(tab.rawValue)-\(Int(width))-\(count)-last.png")

        if narrow {
            let horizontalScroll = try #require(scrollViews(in: host).last {
                ($0.documentView?.bounds.width ?? 0) > $0.contentView.bounds.width + 1
                    && !self.tableTexts(in: $0).isEmpty
            })
            horizontalScroll.contentView.scroll(to: CGPoint(x: 150, y: horizontalScroll.contentView.bounds.origin.y))
            horizontalScroll.reflectScrolledClipView(horizontalScroll.contentView)
            #expect(horizontalScroll.contentView.bounds.origin.x > 0)
            horizontalScroll.contentView.scroll(to: CGPoint(x: 0, y: horizontalScroll.contentView.bounds.origin.y))
            horizontalScroll.reflectScrolledClipView(horizontalScroll.contentView)
        }

        if tab == .rhythm {
            fixture.statisticsStore.filter.project = "last-project"
            try #require(try await waitFor(host) {
                let texts = self.tableTexts(in: host)
                return texts.count == 1 && texts.first?.string == lastTitle
                    && texts.allSatisfy { self.isVisible($0.view, in: host) }
            })
        }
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

    /// Table titles a user can select and copy (every table title starts with "Scroll ").
    private func tableTexts(in view: NSView) -> [PickySelectableText] {
        pickySelectableTexts(in: view).filter { $0.string.hasPrefix("Scroll ") }
    }

    private func scrollViews(in view: NSView) -> [NSScrollView] {
        ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
    }

    private func isVisible(_ field: NSView, in host: NSView) -> Bool {
        guard field.convert(field.bounds, to: host).intersects(host.bounds) else { return false }
        var ancestor = field.superview
        while let view = ancestor {
            if view is NSClipView, !field.convert(field.bounds, to: view).intersects(view.bounds) { return false }
            ancestor = view.superview
        }
        return true
    }

    private func saveViewportIfRequested(_ host: NSView, name: String) throws {
        let request = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/render-gallery/.hub-output-path")
        guard let path = try? String(contentsOf: request, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), !path.isEmpty else { return }
        let output = URL(fileURLWithPath: path).appendingPathComponent("statistics-scroll")
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent(name))
    }
}
