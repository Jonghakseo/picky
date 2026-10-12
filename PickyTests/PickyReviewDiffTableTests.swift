//
//  PickyReviewDiffTableTests.swift
//  PickyTests
//
//  The review viewers as AppKit lays them out: controls that must stay where
//  the user can reach them while long code scrolls sideways, and where each
//  viewer is scrolled when it is rebuilt or the window opens again.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyReviewDiffTableTests {
    @Test(arguments: PickyReviewDiffLayout.allCases)
    func theStickyFileHeaderKeepsItsControlsOnScreenWhileCodeScrollsSideways(layout: PickyReviewDiffLayout) async throws {
        let longLine = String(repeating: "let total = compute(input, offset) + ", count: 10)
        var lines = [
            PickyReviewDiffLine(kind: .deletion, oldNumber: 1, newNumber: 0, text: longLine),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: longLine + "1"),
        ]
        for number in 2...80 {
            lines.append(PickyReviewDiffLine(kind: .context, oldNumber: number, newNumber: number, text: "    step(\(number))"))
        }
        let file = PickyReviewFileDiff(
            path: "Sources/App.swift",
            status: .modified,
            hunks: [PickyReviewHunk(header: "@@ -1,80 +1,80 @@", lines: lines)]
        )
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: [file]),
            layoutPreference: PickyReviewLayoutPreference(load: { layout }, save: { _ in })
        )
        await store.open(.changes(.uncommitted)).value

        let host = NSHostingView(rootView: PickyReviewWindowView(store: store).frame(width: 1_180, height: 760))
        host.frame = NSRect(x: 0, y: 0, width: 1_180, height: 760)
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        host.layoutSubtreeIfNeeded()

        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)
        #expect(table.bounds.width > scrollView.contentSize.width, "the fixture must overflow sideways")

        // Read the code to the right, a little way into the file, so the
        // file's header is the one stuck to the top.
        scrollView.contentView.scroll(to: NSPoint(x: 150, y: 120))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)

        let headers = Self.descendants(of: scrollView, as: PickyReviewFileHeaderCell.self)
            .filter { !$0.visibleRect.isEmpty && !$0.regions.isEmpty }
        #expect(headers.contains { !$0.isDescendant(of: table) }, "a sticky header is showing")
        for header in headers {
            #expect(header.regions.contains { $0.id == "viewed" })
            for region in header.regions {
                let onScreen = header.convert(region.rect, to: scrollView)
                #expect(onScreen.minX >= 0 && onScreen.maxX <= scrollView.contentSize.width, "\(region.id) at \(onScreen) is off screen")
            }
        }
    }

    // MARK: Where the viewers open

    @Test func reopeningTheWindowStartsBothViewersAtTheTop() async throws {
        let store = Self.readingStore()
        var (host, window) = Self.openWindow(store)
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)

        // Read far into the diff and into a file, then close the window the way the presenter does.
        store.revealInChanges(path: Self.readingFiles[8].path)
        try await Self.settle(host)
        #expect(try Self.viewerClip(in: host).bounds.minY > 0, "the diff scrolled down")
        store.openFile(path: Self.readingFiles[0].path, line: 120)
        try await Self.settle(host)
        #expect(try Self.viewerClip(in: host).bounds.minY > 0, "the file scrolled down")
        store.select(mode: .changes)
        try await Self.settle(host)
        store.releaseLoadedContent()
        window.close()

        // The next click opens a new window over the same store.
        (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        #expect(abs(try Self.viewerClip(in: host).bounds.minY) < 1, "the diff starts at the top")
        #expect(store.currentDiffPath == Self.readingFiles.first?.path, "the first file is the current one")

        store.select(mode: .files)
        try await Self.settle(host)
        #expect(abs(try Self.viewerClip(in: host).bounds.minY) < 1, "the open file starts at its top")
    }

    @Test func anotherScopeRequestedFromTheHUDStartsTheDiffAtTheTop() async throws {
        let store = Self.readingStore()
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        store.revealInChanges(path: Self.readingFiles[8].path)
        try await Self.settle(host)
        #expect(try Self.viewerClip(in: host).bounds.minY > 0, "the diff scrolled down")

        // The branch label in the HUD, while this window is still open.
        await store.open(.changes(.branch)).value
        try await Self.settle(host)

        #expect(store.scope == .branch)
        #expect(abs(try Self.viewerClip(in: host).bounds.minY) < 1, "the branch's list starts at the top")
    }

    @Test func switchingBetweenChangesAndFilesKeepsEachViewersPlace() async throws {
        let store = Self.readingStore()
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        store.revealInChanges(path: Self.readingFiles[8].path)
        try await Self.settle(host)
        let diffOffset = try Self.viewerClip(in: host).bounds.minY
        store.openFile(path: Self.readingFiles[0].path, line: 120)
        try await Self.settle(host)
        let fileOffset = try Self.viewerClip(in: host).bounds.minY
        #expect(diffOffset > 0 && fileOffset > 0)

        store.select(mode: .changes)
        try await Self.settle(host)
        #expect(abs(try Self.viewerClip(in: host).bounds.minY - diffOffset) < 1, "the diff is where it was")
        #expect(store.currentDiffPath == Self.readingFiles[8].path)

        store.select(mode: .files)
        try await Self.settle(host)
        #expect(abs(try Self.viewerClip(in: host).bounds.minY - fileOffset) < 1, "the file is where it was")
    }

    /// Twelve files long enough that the diff and each file scroll well past one screen.
    private static let readingFiles: [PickyReviewFileDiff] = (1...12).map { number in
        PickyReviewFileDiff(
            path: String(format: "Sources/Module%02d.swift", number),
            status: .modified,
            hunks: [PickyReviewHunk(header: "@@ -1,40 +1,41 @@", lines: (1...41).map { line in
                line == 20
                    ? PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: line, text: "let added = \(number)")
                    : PickyReviewDiffLine(kind: .context, oldNumber: line < 20 ? line : line - 1, newNumber: line, text: "step(\(line))")
            })]
        )
    }

    private static func readingStore() -> PickyReviewStore {
        PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: readingFiles, fileLines: (1...300).map { "line \($0)" })
        )
    }

    /// The review window's view in a window that is never shown.
    private static func openWindow(_ store: PickyReviewStore) -> (NSView, NSWindow) {
        let size = NSSize(width: 1_180, height: 760)
        let host = NSHostingView(rootView: PickyReviewWindowView(store: store).frame(width: size.width, height: size.height))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        return (host, window)
    }

    /// The clip view of the viewer on screen: the diff in Changes, the file in Files.
    private static func viewerClip(in host: NSView) throws -> NSClipView {
        let table = try #require(descendants(of: host, as: PickyReviewLineTableView.self).first, "a viewer is showing")
        return try #require(table.enclosingScrollView).contentView
    }

    /// Lets SwiftUI and the tables apply pending updates and scrolls.
    private static func settle(_ host: NSView) async throws {
        for _ in 0..<10 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
        host.layoutSubtreeIfNeeded()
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

private struct SingleDiffLoader: PickyReviewLoading {
    let files: [PickyReviewFileDiff]
    var fileLines: [String] = []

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
        .text(lines: fileLines, isTruncated: false)
    }
}
