//
//  PickyReviewSidebarTests.swift
//  PickyTests
//
//  The review sidebar never shortens a file name: a name wider than the
//  sidebar widens the tree, which then scrolls sideways while each row keeps
//  its Viewed checkbox at the visible right edge.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyReviewSidebarTests {
    @Test func aLongFileNameWidensTheTreeInsteadOfBeingShortened() async throws {
        let name = "sync-stay-search-index-for-every-region-and-language.migration.spec.ts"
        let file = PickyReviewFileDiff(
            path: "backend/apps/stay/modules/stay/services/\(name)",
            status: .added,
            hunks: [PickyReviewHunk(header: "@@ -0,0 +1 @@", lines: [
                PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "it()"),
            ])]
        )
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: OneFileLoader(file: file)
        )
        await store.open(.changes(.uncommitted)).value

        let (host, window) = Self.host(store)
        defer { window.close() }
        try await Self.settle(host)

        let nameWidth = (name as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: PickyHUDTypography.Size.supporting)]).width
        let trees = Self.descendants(of: host, as: NSScrollView.self).filter { ($0.documentView?.frame.width ?? 0) > 0 }
        let tree = try #require(trees.first, "the tree scrolls")
        let documentWidth = try #require(tree.documentView).frame.width
        #expect(documentWidth > tree.contentSize.width, "the tree scrolls sideways")
        #expect(documentWidth >= nameWidth, "the whole name fits in the scrolled width")
    }

    @Test func theViewedCheckboxStaysAtTheVisibleRightEdgeWhileNamesScroll() async throws {
        // A file at the top level: its row is the only one, so nothing else crosses the edge.
        let file = PickyReviewFileDiff(
            path: "sync-stay-search-index-for-every-region-and-language.migration.spec.ts",
            status: .added,
            hunks: [PickyReviewHunk(header: "@@ -0,0 +1 @@", lines: [
                PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "it()"),
            ])]
        )
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: OneFileLoader(file: file)
        )
        await store.open(.changes(.uncommitted)).value
        let (host, window) = Self.host(store)
        defer { window.close() }
        try await Self.settle(host)
        let tree = try #require(Self.descendants(of: host, as: NSScrollView.self).first {
            ($0.documentView?.frame.width ?? 0) > $0.contentSize.width
        })
        let clip = tree.contentView
        // The checkbox and its inset fit in the last 28 points; the names start at the left.
        func rightEdge() -> Data? { Self.pixels(of: clip, in: NSRect(x: clip.bounds.maxX - 28, y: clip.bounds.minY, width: 28, height: clip.bounds.height)) }
        func leftEdge() -> Data? { Self.pixels(of: clip, in: NSRect(x: clip.bounds.minX, y: clip.bounds.minY, width: 60, height: clip.bounds.height)) }
        let rightBefore = try #require(rightEdge())
        let leftBefore = try #require(leftEdge())

        // Scroll the way a trackpad does, through the scroll view's event handling.
        let wheel = try #require(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: 0, wheel2: -60, wheel3: 0))
        tree.scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
        try await Self.settle(host)

        #expect(clip.bounds.minX > 0, "the tree scrolled")
        #expect(leftEdge() != leftBefore, "the names moved")
        #expect(rightEdge() == rightBefore, "the checkbox stayed at the visible right edge")
    }

    // MARK: Helpers

    /// A sidebar in a window that is never shown. SwiftUI sizes a scroll
    /// view's document only once it is in a window, as in the review window.
    private static func host(_ store: PickyReviewStore) -> (NSHostingView<some View>, NSWindow) {
        let size = CGSize(width: 240, height: 400)
        let host = NSHostingView(rootView: PickyReviewSidebar(store: store).frame(width: size.width, height: size.height))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        return (host, window)
    }

    /// Lets SwiftUI apply pending updates, then lays out.
    private static func settle(_ host: NSView) async throws {
        for _ in 0..<6 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
        host.layoutSubtreeIfNeeded()
    }

    private static func pixels(of view: NSView, in rect: NSRect) -> Data? {
        guard let bitmap = view.bitmapImageRepForCachingDisplay(in: rect) else { return nil }
        view.cacheDisplay(in: rect, to: bitmap)
        guard let bytes = bitmap.bitmapData else { return nil }
        return Data(bytes: bytes, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
    }

    private static func descendants<View: NSView>(of root: NSView, as type: View.Type) -> [View] {
        var found: [View] = []
        var stack = [root]
        while let view = stack.popLast() {
            if let match = view as? View { found.append(match) }
            stack.append(contentsOf: view.subviews)
        }
        return found
    }
}

private struct OneFileLoader: PickyReviewLoading {
    let file: PickyReviewFileDiff

    func probe(cwd: String) async -> PickyReviewRepository? {
        PickyReviewRepository(root: cwd, isGitRepository: true, branchName: "feature", baseRef: "origin/main", baseCommit: "abc123")
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: [file])
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { [] }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: [file.path], isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: ["it()"], isTruncated: false)
    }
}
