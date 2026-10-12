//
//  PickyReviewDiffTableTests.swift
//  PickyTests
//
//  The review viewers as AppKit lays them out: controls that must stay where
//  the user can reach them while long code scrolls sideways, and where each
//  viewer is scrolled when it is rebuilt or the window opens again.
//

import AppKit
import Combine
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

    // MARK: Rows replaced while scrolling

    // The store replaces its rows when a load finishes; the table reloads on
    // SwiftUI's next update. A scroll in between (trackpad momentum during a
    // refresh) makes AppKit ask for rows by the indices it still has.

    @Test func scrollingRightAfterTheDiffChangesReadsTheRowsTheTableShows() async throws {
        let loader = ReplaceableLoader(files: Self.readingFiles)
        let store = Self.store(loader)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        store.revealInChanges(path: Self.readingFiles[11].path)
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)

        var scrolledInGap = false
        let watch = store.$diffRowsVersion.dropFirst().sink { _ in
            guard !scrolledInGap, store.diffRows.count != table.numberOfRows else { return }
            scrolledInGap = true
            Self.scrollUp(scrollView, by: 400)
            table.layoutSubtreeIfNeeded()
        }
        loader.files = [Self.readingFiles[0]]
        await store.refresh().value
        try await Self.settle(host)

        #expect(scrolledInGap, "the scroll landed between the store's rows and the table's reload")
        #expect(table.numberOfRows == store.diffRows.count, "the next update shows the new rows")
        withExtendedLifetime(watch) {}
    }

    @Test func scrollingRightAfterTheOpenFileChangesReadsTheRowsTheTableShows() async throws {
        let file = Self.readingFiles[0]
        let loader = ReplaceableLoader(files: [file], fileLines: (1...300).map { "line \($0)" })
        let store = Self.store(loader)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: file.path, line: 290)
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)

        var scrolledInGap = false
        let watch = store.$fileRowsVersion.dropFirst().sink { _ in
            guard !scrolledInGap, store.fileRows.count != table.numberOfRows else { return }
            scrolledInGap = true
            Self.scrollUp(scrollView, by: 400)
            table.layoutSubtreeIfNeeded()
        }
        loader.fileLines = (1...10).map { "short \($0)" }
        await store.refresh().value
        try await Self.settle(host)

        #expect(scrolledInGap, "the scroll landed between the store's rows and the table's reload")
        #expect(table.numberOfRows == store.fileRows.count, "the next update shows the new file")
        withExtendedLifetime(watch) {}
    }

    private static func store(_ loader: ReplaceableLoader) -> PickyReviewStore {
        PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: loader
        )
    }

    /// Scrolls the way a trackpad does, through the scroll view's event handling.
    private static func scrollUp(_ scrollView: NSScrollView, by points: Int32) {
        guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: points, wheel2: 0, wheel3: 0),
              let event = NSEvent(cgEvent: wheel) else { return }
        scrollView.scrollWheel(with: event)
    }

    // MARK: Keyboard, focus, and selection

    @Test func commandCIsLeftToTheMenusWhileCAloneOpensTheEditor() async throws {
        let store = Self.readingStore()
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let lineRow = try #require(store.diffRows.firstIndex { if case .line = $0 { return true } else { return false } })
        table.selectRowIndexes([lineRow], byExtendingSelection: false)

        table.keyDown(with: try Self.keyEvent("c", modifiers: .command, in: window))
        #expect(store.draft == nil, "Command-C is Copy, not a new comment")

        table.keyDown(with: try Self.keyEvent("c", in: window))
        #expect(store.draft != nil)
    }

    @Test func rebuildingRowsLeavesFocusWhereTheReviewerPutIt() async throws {
        let store = Self.readingStore()
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.readingFiles[0].path, side: .new, startLine: 2, endLine: 2), excerpt: "step(2)", origin: .changes)
        try await Self.settle(host)
        #expect(window.firstResponder is NSTextView, "a new editor takes focus")

        // The reviewer moves on, then something rebuilds the rows.
        window.makeFirstResponder(nil)
        store.toggleViewed(path: Self.readingFiles[5].path)
        try await Self.settle(host)
        #expect(!(window.firstResponder is NSTextView), "the editor did not pull focus back")
    }

    @Test func aSelectionAcrossHunksKeepsToTheFirstOne() async throws {
        let file = PickyReviewFileDiff(path: "Sources/Two.swift", status: .modified, hunks: [
            PickyReviewHunk(header: "@@ -1,3 +1,3 @@", lines: (1...3).map { PickyReviewDiffLine(kind: .context, oldNumber: $0, newNumber: $0, text: "a\($0)") }),
            PickyReviewHunk(header: "@@ -10,3 +10,3 @@", lines: (10...12).map { PickyReviewDiffLine(kind: .context, oldNumber: $0, newNumber: $0, text: "b\($0)") }),
        ])
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: [file])
        )
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let lineRows = store.diffRows.indices.filter { if case .line = store.diffRows[$0] { return true } else { return false } }
        #expect(lineRows.count == 6)
        table.selectRowIndexes(IndexSet(lineRows), byExtendingSelection: false)

        table.keyDown(with: try Self.keyEvent("c", in: window))

        let anchor = try #require(store.draft?.anchor)
        #expect(anchor.startLine == 1 && anchor.endLine == 3, "lines 4-9 are hidden between the hunks")
    }

    private static func keyEvent(_ characters: String, modifiers: NSEvent.ModifierFlags = [], in window: NSWindow) throws -> NSEvent {
        try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: window.windowNumber,
            context: nil, characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: 8
        ))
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

/// Loader whose diff and file text the test replaces between loads.
private final class ReplaceableLoader: PickyReviewLoading, @unchecked Sendable {
    private let lock = NSLock()
    private var storedFiles: [PickyReviewFileDiff]
    private var storedLines: [String]

    init(files: [PickyReviewFileDiff], fileLines: [String] = []) {
        storedFiles = files
        storedLines = fileLines
    }

    var files: [PickyReviewFileDiff] {
        get { lock.withLock { storedFiles } }
        set { lock.withLock { storedFiles = newValue } }
    }

    var fileLines: [String] {
        get { lock.withLock { storedLines } }
        set { lock.withLock { storedLines = newValue } }
    }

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
