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
        let store = Self.store(files: [file])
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
        let store = Self.store(files: [file])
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

    @Test func followingTheDiffScrollsTheTreeUpOrDownButNeverSideways() async throws {
        // Long names at the top level: the tree overflows both ways and every row is a file.
        let files = (1...40).map { number in
            PickyReviewFileDiff(
                path: String(format: "sync-stay-search-index-%02d-for-every-region-and-language.spec.ts", number),
                status: .modified,
                hunks: [PickyReviewHunk(header: "@@ -1 +1 @@", lines: [
                    PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "it()"),
                ])]
            )
        }
        let store = Self.store(files: files)
        await store.open(.changes(.uncommitted)).value
        let (host, window) = Self.host(store)
        defer { window.close() }
        try await Self.settle(host)
        let tree = try #require(Self.descendants(of: host, as: NSScrollView.self).first {
            ($0.documentView?.frame.width ?? 0) > $0.contentSize.width
        })
        let clip = tree.contentView
        let document = try #require(tree.documentView)
        #expect(document.frame.height > clip.bounds.height, "the tree scrolls up and down")
        #expect(clip.bounds.origin == .zero, "the tree opens at the top, with names starting at the left")

        // The diff reports its last file: the tree scrolls down to it and stays at the left.
        let order = PickyReviewTreeBuilder.flatten(store.treeNodes(mode: .changes, query: "", changedOnly: false), collapsed: [])
            .compactMap(\.node.path)
        store.currentDiffPath = order.last
        try await Self.settle(host)
        #expect(abs(clip.bounds.maxY - document.frame.height) < 1, "the last file is in view")
        #expect(clip.bounds.minX == 0, "following the diff did not scroll sideways")

        // The reviewer scrolls right to read a name, then the diff goes back to the first file.
        let wheel = try #require(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: 0, wheel2: -60, wheel3: 0))
        tree.scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
        try await Self.settle(host)
        let readingOffset = clip.bounds.minX
        #expect(readingOffset > 0, "the tree scrolled right")
        store.currentDiffPath = order.first
        try await Self.settle(host)
        #expect(clip.bounds.minY == 0, "the first file is in view")
        #expect(clip.bounds.minX == readingOffset, "the reviewer's sideways position stays")
    }

    // MARK: Folder expansion

    private static let defaultCollapsed: Set<String> = ["dir:docs"]

    private static func collapsed(
        _ state: PickyReviewSidebarFolderState, _ tree: PickyReviewSidebarFolderState.Tree, filtering: Bool = false
    ) -> Set<String> {
        state.collapsed(tree: tree, isFiltering: filtering, defaultFiles: { defaultCollapsed })
    }

    @Test func foldersTheReviewerCollapsedComeBackAfterAFilterIsCleared() {
        var state = PickyReviewSidebarFolderState()
        state.toggle("dir:src", tree: .files, isFiltering: false, defaultFiles: { Self.defaultCollapsed })
        #expect(Self.collapsed(state, .files) == ["dir:docs", "dir:src"])

        // A filter shows every match opened, and clicking a folder acts on that view.
        #expect(Self.collapsed(state, .files, filtering: true).isEmpty)
        state.toggle("dir:lib", tree: .files, isFiltering: true, defaultFiles: { Self.defaultCollapsed })
        #expect(Self.collapsed(state, .files, filtering: true) == ["dir:lib"], "the click is visible")
        state.setAll(collapsed: true, folders: ["dir:a", "dir:b"], tree: .files, isFiltering: true)
        #expect(Self.collapsed(state, .files, filtering: true) == ["dir:a", "dir:b"])

        // Typing another query starts over; clearing it restores the saved tree.
        state.resetFiltered()
        #expect(Self.collapsed(state, .files, filtering: true).isEmpty)
        #expect(Self.collapsed(state, .files) == ["dir:docs", "dir:src"])
    }

    @Test func narrowingToChangedFilesKeepsTheRepositoryTreesDefaultCollapse() {
        var state = PickyReviewSidebarFolderState()
        #expect(Self.collapsed(state, .changedFiles).isEmpty, "changed files open fully")

        state.toggle("dir:src", tree: .changedFiles, isFiltering: false, defaultFiles: { Self.defaultCollapsed })
        #expect(Self.collapsed(state, .changedFiles) == ["dir:src"])
        // Turning the narrowing off shows the repository tree as it was, not everything opened.
        #expect(Self.collapsed(state, .files) == Self.defaultCollapsed)

        state.setAll(collapsed: false, folders: ["dir:src"], tree: .changedFiles, isFiltering: false)
        #expect(Self.collapsed(state, .files) == Self.defaultCollapsed)
    }

    @Test func eachViewerKeepsItsOwnCollapsedFolders() {
        var state = PickyReviewSidebarFolderState()
        state.toggle("dir:src", tree: .changes, isFiltering: false, defaultFiles: { Self.defaultCollapsed })
        #expect(Self.collapsed(state, .changes) == ["dir:src"])
        #expect(Self.collapsed(state, .files) == Self.defaultCollapsed)
    }

    @Test func openingAFileRevealsItsFoldersInEveryListThatCanShowIt() {
        var state = PickyReviewSidebarFolderState()
        state.setAll(collapsed: true, folders: ["dir:docs", "dir:docs/guides", "dir:src"], tree: .changedFiles, isFiltering: false)
        state.setAll(collapsed: true, folders: ["dir:docs", "dir:docs/guides"], tree: .files, isFiltering: true)

        state.reveal(path: "docs/guides/setup.md", defaultFiles: { Self.defaultCollapsed })

        #expect(Self.collapsed(state, .files).isEmpty)
        #expect(Self.collapsed(state, .changedFiles) == ["dir:src"])
        #expect(Self.collapsed(state, .files, filtering: true).isEmpty)
    }

    @Test func aReloadedListingStartsTheRepositoryTreeFromItsDefaultAgain() {
        var state = PickyReviewSidebarFolderState()
        state.setAll(collapsed: false, folders: [], tree: .files, isFiltering: false)
        #expect(Self.collapsed(state, .files).isEmpty)

        state.resetFiles()

        #expect(Self.collapsed(state, .files) == Self.defaultCollapsed)
    }

    // MARK: Helpers

    private static func store(files: [PickyReviewFileDiff]) -> PickyReviewStore {
        PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: FilesLoader(files: files)
        )
    }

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

private struct FilesLoader: PickyReviewLoading {
    let files: [PickyReviewFileDiff]

    func probe(cwd: String) async -> PickyReviewRepository? {
        PickyReviewRepository(root: cwd, isGitRepository: true, branchName: "feature", baseRef: "origin/main", baseCommit: "abc123")
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: files)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { [] }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: files.map(\.path), isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: ["it()"], isTruncated: false)
    }
}
