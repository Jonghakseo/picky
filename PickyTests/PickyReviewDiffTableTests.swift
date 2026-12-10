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
        let store = Self.wideCodeStore(layout: layout)
        await store.open(.changes(.uncommitted)).value

        let host = NSHostingView(rootView: PickyReviewWindowView(store: store).frame(width: 1_180, height: 760))
        host.frame = NSRect(x: 0, y: 0, width: 1_180, height: 760)
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        host.layoutSubtreeIfNeeded()

        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)
        #expect(try #require(table.codeScroll).maximum > 0, "the fixture must overflow sideways")

        // Read the code to the right, a little way into the file, so the
        // file's header is the one stuck to the top.
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: 120))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        try Self.scrollSideways(table, by: 150)
        #expect(table.codeScroll?.offset == 150)
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)

        let headers = Self.descendants(of: scrollView, as: PickyReviewFileHeaderCell.self)
            .filter { !$0.visibleRect.isEmpty && !$0.regions.isEmpty }
        #expect(headers.contains { !$0.isDescendant(of: table) }, "a sticky header is showing")
        for header in headers {
            #expect(header.regions.contains { $0.id == .viewed })
            for region in header.regions {
                let onScreen = header.convert(region.rect, to: scrollView)
                #expect(onScreen.minX >= 0 && onScreen.maxX <= scrollView.contentSize.width, "\(region.id) at \(onScreen) is off screen")
            }
            // The sticky copy floats outside the table; it must not reach past the viewer.
            let frame = header.convert(header.bounds, to: scrollView)
            #expect(frame.minX >= 0 && frame.maxX <= scrollView.bounds.width + 0.5, "the header at \(frame) leaves the viewer")
        }
    }

    /// The recording that started this: scrolling sideways moved line numbers
    /// out of view, let the sticky header paint over the sidebar, and showed
    /// headers sliding before they snapped back. Renders the window's layers
    /// the moment the scroll lands, before AppKit redraws anything, and again
    /// after it has.
    @Test(arguments: PickyReviewDiffLayout.allCases)
    func scrollingSidewaysMovesOnlyTheCode(layout: PickyReviewDiffLayout) async throws {
        let store = Self.wideCodeStore(layout: layout)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)
        // One line down: the file header floats over the rows, the long lines still show.
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: PickyReviewMetrics.lineHeight))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        try await Self.settle(host)
        window.displayIfNeeded()
        let before = try ViewerPixels(window)

        try Self.scrollSideways(table, by: 150)
        let landing = try ViewerPixels(window)
        window.displayIfNeeded()
        let after = try ViewerPixels(window)

        #expect(table.codeScroll?.offset == 150)
        let viewer = scrollView.convert(scrollView.bounds, to: nil)
        // The code scroller fades in over the bottom; leave it out.
        let rows = NSRect(x: viewer.minX, y: viewer.minY + 20, width: viewer.width - 20, height: viewer.height - 20)
        #expect(landing.region(rows) == after.region(rows), "the frame that lands already is the final one")
        let sidebar = NSRect(x: 0, y: viewer.minY, width: viewer.minX, height: viewer.height)
        #expect(before.region(sidebar) == after.region(sidebar), "nothing painted over the sidebar")
        let textX = layout == .split ? PickyReviewSplitGutter.textX : PickyReviewDiffGutter.textX
        var gutters = [NSRect(x: viewer.minX, y: rows.minY, width: textX - 2, height: rows.height)]
        if layout == .split {
            let half = PickyReviewRowView.halfRects(visible: table.bounds, height: 0).right.minX
            gutters.append(NSRect(x: viewer.minX + half + 1, y: rows.minY, width: textX - 3, height: rows.height))
        }
        for gutter in gutters {
            #expect(after.hasInk(gutter), "line numbers show at \(gutter)")
            #expect(before.region(gutter) == after.region(gutter), "line numbers and headers at \(gutter) stayed put")
        }

        // The long first line moved left by exactly the offset.
        let lineRow = try #require(Self.lineRows(store).first ?? store.diffRows.firstIndex { if case .splitLine = $0 { return true } else { return false } })
        let line = table.convert(table.rect(ofRow: lineRow), to: nil).insetBy(dx: 0, dy: 2)
        let codeWidth = (layout == .split ? PickyReviewRowView.halfRects(visible: table.bounds, height: 0).left.width : viewer.width) - textX - 170
        let movedCode = NSRect(x: viewer.minX + textX, y: line.minY, width: codeWidth, height: line.height)
        #expect(after.hasInk(movedCode), "the long line's code is on screen")
        #expect(after.region(movedCode) == before.region(movedCode.offsetBy(dx: 150, dy: 0)), "the code shifted by 150pt and nothing else changed in it")
    }

    @Test func aSidewaysScrollStopsAtTheEndsAndLeavesUpAndDownToTheScrollView() async throws {
        let store = Self.wideCodeStore(layout: .unified)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let codeScroll = try #require(table.codeScroll)
        let clip = try #require(table.enclosingScrollView).contentView

        try Self.scrollSideways(table, by: 100_000)
        #expect(codeScroll.offset == codeScroll.maximum, "no overscroll past the longest line")
        try Self.scrollSideways(table, by: -100_000)
        #expect(codeScroll.offset == 0, "no overscroll before the first character")
        #expect(clip.bounds.minX == 0, "the table itself never scrolls sideways")

        try Self.scrollSideways(table, by: 40)
        let wheel = try #require(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: -60, wheel2: 0, wheel3: 0))
        try Self.codeRow(in: table).scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
        #expect(clip.bounds.minY > 0, "scrolling down over code still scrolls the diff")
        #expect(codeScroll.offset == 40, "and leaves the code where it was")
    }

    @Test func aDoubleClickAfterScrollingSidewaysSelectsTheWordUnderThePointer() async throws {
        let store = Self.wideCodeStore(layout: .unified)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let board = Self.privatePasteboard()
        defer { board.releaseGlobally() }
        table.pasteboard = board
        try Self.scrollSideways(table, by: 150)

        // The second "total" on the first line, where it shows after the scroll.
        let row = try #require(Self.lineRows(store).first)
        let text = store.diffFiles[0].hunks[0].lines[0].text
        let x = PickyReviewDiffGutter.textX - 150 + PickyReviewLineGlyphs.caretX(in: text, at: 43) + 1
        #expect(x > PickyReviewDiffGutter.textX, "the word is on screen")
        let point = NSPoint(x: x, y: table.rect(ofRow: row).midY)
        Self.drag(in: table, from: point, to: point, clickCount: 2)
        table.copy(nil)

        #expect(board.string(forType: .string) == "total")
        #expect(store.draft == nil, "a click on code is not the gutter")
    }

    /// Scrolls sideways by `points` the way a trackpad does, over a line of code.
    private static func scrollSideways(_ table: PickyReviewLineTableView, by points: Int32) throws {
        let wheel = try #require(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: 0, wheel2: -points, wheel3: 0))
        try codeRow(in: table).scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
    }

    /// A row on screen that shows code, where the pointer would be.
    private static func codeRow(in table: PickyReviewLineTableView) throws -> NSView {
        try #require(descendants(of: table, as: NSView.self).first { $0 is PickyReviewCodeHosting && !$0.visibleRect.isEmpty })
    }

    /// Dragging the sidebar changes the viewer's width while code longer than
    /// either width keeps the table as wide as it was. Draws through the window
    /// so only what AppKit was told to redraw is redrawn.
    @Test(arguments: PickyReviewDiffLayout.allCases)
    func theStickyFileHeaderKeepsItsControlsAtTheEdgeWhileTheSidebarResizes(layout: PickyReviewDiffLayout) async throws {
        let store = Self.wideCodeStore(layout: layout)
        store.setSidebarWidth(PickyReviewSidebarWidthPolicy.minimumWidth)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: 120))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        window.displayIfNeeded()

        // Wider sidebar first (the viewer shrinks), then back (it grows).
        for sidebar in [PickyReviewSidebarWidthPolicy.maximumWidth, PickyReviewSidebarWidthPolicy.minimumWidth] {
            store.setSidebarWidth(sidebar)
            try await Self.settle(host)
            window.displayIfNeeded()

            let edge = scrollView.contentSize.width
            #expect(try #require(table.codeScroll).maximum > 0, "the code still overflows at sidebar \(sidebar)")
            let sticky = try #require(Self.descendants(of: scrollView, as: PickyReviewFileHeaderCell.self)
                .first { !$0.isDescendant(of: table) && !$0.regions.isEmpty }, "a sticky header is showing")
            let viewed = try #require(sticky.regions.first { $0.id == .viewed })
            let onScreen = sticky.convert(viewed.rect, to: scrollView)
            #expect(abs(onScreen.maxX - (edge - DS.Spacing.space3)) < 1, "Viewed ends at \(onScreen.maxX), viewer edge \(edge), sidebar \(sidebar)")
        }
    }

    @Test func theFileViewersCommentEditorFollowsTheViewerWhileTheSidebarResizes() async throws {
        let longLine = String(repeating: "let total = compute(input, offset) + ", count: 10)
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: Self.readingFiles, fileLines: (1...60).map { "\(longLine)\($0)" })
        )
        store.setSidebarWidth(PickyReviewSidebarWidthPolicy.minimumWidth)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: Self.readingFiles[0].path, line: nil)
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let scrollView = try #require(table.enclosingScrollView)
        let row = table.row(at: NSPoint(x: 1, y: scrollView.contentView.bounds.minY + PickyReviewMetrics.lineHeight * 2.5))
        let gutter = NSPoint(x: PickyReviewFileGutter.markerBarWidth + DS.Spacing.space2, y: table.rect(ofRow: row).midY)
        Self.drag(in: table, from: gutter, to: gutter)
        try await Self.settle(host)
        #expect(store.draft?.origin == .files)
        window.displayIfNeeded()

        // The widest sidebar leaves the viewer narrower than a full-width card.
        store.setSidebarWidth(PickyReviewSidebarWidthPolicy.maximumWidth)
        try await Self.settle(host)
        window.displayIfNeeded()

        let edge = scrollView.contentSize.width
        #expect(try #require(table.codeScroll).maximum > 0, "the code still overflows")
        #expect(edge < PickyReviewMetrics.commentCardMaxWidth, "the viewer is narrower than a full-width card")
        let editor = try #require(Self.descendants(of: table, as: PickyReviewDraftCell.self).first)
        let buttons = Self.descendants(of: editor, as: PickyReviewActionButton.self)
        #expect(buttons.count == 2)
        for button in buttons {
            let onScreen = button.convert(button.bounds, to: scrollView)
            #expect(onScreen.minX >= 0 && onScreen.maxX <= edge, "\(button.title) at \(onScreen) is outside the \(edge)pt viewer")
        }
    }

    /// One file whose first lines are far wider than the window.
    private static func wideCodeStore(layout: PickyReviewDiffLayout) -> PickyReviewStore {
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
        return PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: [file]),
            layoutPreference: PickyReviewLayoutPreference(load: { layout }, save: { _ in })
        )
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

    /// AppKit frees a closed window whenever it gets to it, and until then the
    /// window's SwiftUI tree still observes the store. Its late layout used to
    /// write the old offset back after the next window had reset it, so the
    /// full test run (where windows linger longest) reopened mid-list.
    @Test func aClosedWindowStillInMemoryDoesNotMoveTheReopenedOne() async throws {
        let store = Self.readingStore()
        let (oldHost, oldWindow) = Self.openWindow(store)
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(oldHost)
        store.revealInChanges(path: Self.readingFiles[8].path)
        try await Self.settle(oldHost)
        store.releaseLoadedContent()
        oldWindow.close()

        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        // The closed window, kept alive here, scrolls the way a late layout pass moves it.
        let oldClip = try Self.viewerClip(in: oldHost)
        oldClip.scroll(to: NSPoint(x: 0, y: 2_000))
        oldHost.layoutSubtreeIfNeeded()
        try await Self.settle(oldHost)

        // Rebuilding the Changes view restores the reading position: it must be this window's.
        store.select(mode: .files)
        try await Self.settle(host)
        store.select(mode: .changes)
        try await Self.settle(host)
        #expect(abs(try Self.viewerClip(in: host).bounds.minY) < 1, "the reopened diff stays at the top")
        #expect(store.currentDiffPath == Self.readingFiles.first?.path, "the first file stays current")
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

    // MARK: Selecting code and commenting from the gutter

    @Test func draggingOverCodeSelectsTextAndCopiesItWithoutOpeningAComment() async throws {
        let (store, table, window) = try await Self.selectionViewer(layout: .unified)
        defer { window.close() }
        let board = Self.privatePasteboard()
        defer { board.releaseGlobally() }
        table.pasteboard = board
        let rows = Self.lineRows(store)

        // From "alpha" on the first line to just after "let" on the third.
        Self.drag(in: table, from: Self.codePoint(table, row: rows[0], offset: 4, unifiedText: "let alpha = 1"),
                  to: Self.codePoint(table, row: rows[2], offset: 3, unifiedText: "let gamma = 3"))
        table.copy(nil)

        #expect(board.string(forType: .string) == "alpha = 1\nlet beta = 2\nlet")
        #expect(store.draft == nil, "selecting code is not commenting")
    }

    @Test func aClickOnCodeOpensNoEditorWhileTheGutterButtonDoes() async throws {
        let (store, table, window) = try await Self.selectionViewer(layout: .unified)
        defer { window.close() }
        let rows = Self.lineRows(store)

        Self.drag(in: table, from: Self.codePoint(table, row: rows[3], offset: 2, unifiedText: "let delta = 4"),
                  to: Self.codePoint(table, row: rows[3], offset: 2, unifiedText: "let delta = 4"))
        #expect(store.draft == nil)

        let gutter = NSPoint(x: PickyReviewDiffGutter.markerX + 2, y: table.rect(ofRow: rows[3]).midY)
        Self.drag(in: table, from: gutter, to: gutter)
        let anchor = try #require(store.draft?.anchor)
        #expect(anchor.startLine == 3 && anchor.endLine == 3)
    }

    /// The buttons sit on the card, which takes a double-click to edit. The card used to win every click,
    /// so Edit only opened on a double-click and Delete did nothing.
    @Test func oneClickOnACommentsEditOrDeleteButtonActsWhileTheCardWaitsForADoubleClick() throws {
        let cell = PickyReviewCommentCell(frame: NSRect(x: 0, y: 0, width: 880, height: 80))
        let anchor = PickyReviewLineAnchor(path: "a.swift", side: .new, startLine: 27, endLine: 27)
        cell.configure(PickyReviewComment(anchor: anchor, excerpt: "let a = 1", text: "note"), placement: .fixed(leading: PickyReviewDiffGutter.textX))
        var clicked: [String] = []
        cell.onEdit = { clicked.append("edit") }
        cell.onDelete = { clicked.append("delete") }
        // Regions are recorded while the cell draws.
        let bitmap = try #require(cell.bitmapImageRepForCachingDisplay(in: cell.bounds))
        cell.cacheDisplay(in: cell.bounds, to: bitmap)

        func click(_ point: NSPoint, count: Int = 1) throws {
            let event = try #require(NSEvent.mouseEvent(
                with: .leftMouseDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                eventNumber: 0, clickCount: count, pressure: 1
            ))
            cell.handleClick(region: cell.region(at: point), event: event)
        }
        func center(of id: PickyReviewCommentRegion) throws -> NSPoint {
            let rect = try #require(cell.regions.first { $0.id == id }).rect
            return NSPoint(x: rect.midX, y: rect.midY)
        }
        let card = try #require(cell.regions.first { $0.id == .card }).rect
        let body = NSPoint(x: card.minX + 20, y: card.maxY - 10)

        try click(center(of: .edit))
        #expect(clicked == ["edit"])
        try click(center(of: .delete))
        #expect(clicked == ["edit", "delete"])
        try click(body)
        #expect(clicked == ["edit", "delete"], "one click on the comment's text does nothing")
        try click(body, count: 2)
        #expect(clicked == ["edit", "delete", "edit"])
    }

    @Test func draggingTheGutterButtonOverLinesCommentsOnAllOfThem() async throws {
        let (store, table, window) = try await Self.selectionViewer(layout: .unified)
        defer { window.close() }
        let rows = Self.lineRows(store)

        Self.drag(in: table, from: NSPoint(x: PickyReviewDiffGutter.markerX + 2, y: table.rect(ofRow: rows[0]).midY),
                  to: NSPoint(x: PickyReviewDiffGutter.markerX + 2, y: table.rect(ofRow: rows[3]).midY))

        let anchor = try #require(store.draft?.anchor)
        #expect(anchor.side == .new && anchor.startLine == 1 && anchor.endLine == 3)
    }

    @Test(arguments: PickyReviewDiffLayout.allCases)
    func wrappedLinesGrowTheirRowAndSelectFromTheVisualLineUnderThePointer(layout: PickyReviewDiffLayout) async throws {
        // Sixty distinct words, far wider than the viewer.
        let text = (1...60).map { "w\($0)" }.joined(separator: " ")
        let file = PickyReviewFileDiff(path: "Sources/Words.swift", status: .modified, hunks: [
            PickyReviewHunk(header: "@@ -1,1 +1,1 @@", lines: [PickyReviewDiffLine(kind: .context, oldNumber: 1, newNumber: 1, text: text)]),
        ])
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: [file]),
            layoutPreference: PickyReviewLayoutPreference(load: { layout }, save: { _ in })
        )
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let row = try #require(store.diffRows.firstIndex { if case .line = $0 { true } else if case .splitLine = $0 { true } else { false } })
        #expect(try #require(table.codeScroll).maximum > 0, "unwrapped, the line scrolls sideways")
        #expect(table.rect(ofRow: row).height == PickyReviewMetrics.lineHeight)

        store.setWrapsLines(true)
        try await Self.settle(host)
        #expect(try #require(table.codeScroll).maximum == 0, "wrapped, nothing scrolls sideways")
        let rect = table.rect(ofRow: row)
        #expect(rect.height >= PickyReviewMetrics.lineHeight * 2)

        // A double-click at the start of the second visual line takes the word that starts it.
        let board = Self.privatePasteboard()
        defer { board.releaseGlobally() }
        table.pasteboard = board
        let codeX = layout == .split
            ? PickyReviewRowView.halfRects(visible: table.visibleRect, height: 0).right.minX + PickyReviewSplitGutter.textX
            : PickyReviewDiffGutter.textX
        let point = NSPoint(x: codeX + 2, y: rect.minY + PickyReviewMetrics.lineHeight * 1.5)
        Self.drag(in: table, from: point, to: point, clickCount: 2)
        table.copy(nil)
        let word = try #require(board.string(forType: .string))
        let number = try #require(Int(word.dropFirst()), "copied \(word)")
        #expect(word.hasPrefix("w") && number > 5 && number < 60, "a word from the second visual line, not w1")
    }

    // MARK: Wrapped lines when a viewer opens

    /// Lines of every length: some wrap at a narrow width, some never do.
    private static let mixedLengthLines = [
        "import { useIsomorphicLayoutEffect } from '@orbitlab/hooks';",
        "import { PopConfirm } from '@orbitlab/ui';",
        "",
        "type Props = {",
        "  locale?: RouterLanguage;",
        "};",
        "    }",
        "  }, [locale]);",
        "  return null;",
    ]

    private static func wrappingStore(layout: PickyReviewDiffLayout) -> PickyReviewStore {
        let lines = mixedLengthLines.enumerated().map {
            PickyReviewDiffLine(kind: .context, oldNumber: $0.offset + 1, newNumber: $0.offset + 1, text: $0.element)
        }
        let file = PickyReviewFileDiff(path: "web/Layer.tsx", status: .modified, hunks: [
            PickyReviewHunk(header: "@@ -1,9 +1,9 @@", lines: lines),
        ])
        var preference = PickyReviewLayoutPreference(load: { layout }, save: { _ in })
        preference.loadWrapsLines = { true }
        return PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: [file], fileLines: mixedLengthLines),
            layoutPreference: preference
        )
    }

    /// Every code row on screen fills its row and shows its text.
    private static func expectCodeRowsDrawn(
        _ table: NSTableView,
        in window: NSWindow,
        textX: CGFloat,
        lineText: (Int) -> String?
    ) throws {
        window.displayIfNeeded()
        let pixels = try ViewerPixels(window)
        var checked = 0
        for row in 0..<table.numberOfRows {
            guard let text = lineText(row) else { continue }
            let rect = table.rect(ofRow: row)
            let cell = try #require(table.view(atColumn: 0, row: row, makeIfNecessary: false), "row \(row) is on screen")
            #expect(cell.frame.height == rect.height, "the cell for \"\(text)\" fills its row: \(cell.frame.height) of \(rect.height)")
            guard !text.trimmingCharacters(in: .whitespaces).isEmpty else { continue }
            let onWindow = table.convert(rect, to: nil)
            let code = NSRect(x: onWindow.minX + textX, y: onWindow.minY + 2, width: 200, height: onWindow.height - 4)
            #expect(pixels.hasInk(code), "\"\(text)\" is drawn")
            checked += 1
        }
        #expect(checked == mixedLengthLines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.count)
    }

    /// The reported bug: with wrapping on, the first pass broke lines while the
    /// viewer had no width yet, and the animated re-measure at the real width
    /// left every line whose height changed in a cell with no height. Only
    /// short lines showed until a scroll rebuilt the rows.
    @Test(arguments: PickyReviewDiffLayout.allCases)
    func wrappedDiffLinesShowTheirCodeWhenTheWindowOpens(layout: PickyReviewDiffLayout) async throws {
        let store = Self.wrappingStore(layout: layout)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        try Self.expectCodeRowsDrawn(table, in: window, textX: layout == .split ? PickyReviewSplitGutter.textX : PickyReviewDiffGutter.textX) { row in
            switch store.diffRows[row] {
            case .line(let ref): store.diffFiles[ref.file].hunks[ref.hunk].lines[ref.line].text
            case .splitLine(let ref): ref.left.map { store.diffFiles[ref.file].hunks[ref.hunk].lines[$0].text }
            default: nil
            }
        }
    }

    /// Narrowing the sidebar widens the viewer: wrapped lines take fewer visual
    /// lines and their rows shrink, the same re-measure as the first open.
    @Test func wrappedDiffLinesStayDrawnWhenTheViewerWidens() async throws {
        let store = Self.wrappingStore(layout: .unified)
        store.setSidebarWidth(PickyReviewSidebarWidthPolicy.maximumWidth)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let longRow = try #require(Self.lineRows(store).first)
        #expect(table.rect(ofRow: longRow).height > PickyReviewMetrics.lineHeight, "the long import wraps in the narrow viewer")

        store.setSidebarWidth(PickyReviewSidebarWidthPolicy.minimumWidth)
        try await Self.settle(host)
        #expect(table.rect(ofRow: longRow).height == PickyReviewMetrics.lineHeight, "the long import fits once the viewer widens")
        try Self.expectCodeRowsDrawn(table, in: window, textX: PickyReviewDiffGutter.textX) { row in
            guard case .line(let ref) = store.diffRows[row] else { return nil }
            return store.diffFiles[ref.file].hunks[ref.hunk].lines[ref.line].text
        }
    }

    @Test func wrappedFileLinesShowTheirCodeWhenTheFileOpens() async throws {
        let store = Self.wrappingStore(layout: .unified)
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: "web/Layer.tsx", line: nil)
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        try Self.expectCodeRowsDrawn(table, in: window, textX: PickyReviewFileGutter.textX) { row in
            guard case .line(let number) = store.fileRows[row] else { return nil }
            return Self.mixedLengthLines[number - 1]
        }
    }

    @Test func aDoubleClickSelectsAWord() async throws {
        let (store, table, window) = try await Self.selectionViewer(layout: .unified)
        defer { window.close() }
        let board = Self.privatePasteboard()
        defer { board.releaseGlobally() }
        table.pasteboard = board
        let point = Self.codePoint(table, row: Self.lineRows(store)[2], offset: 6, unifiedText: "let gamma = 3")

        Self.drag(in: table, from: point, to: point, clickCount: 2)
        table.copy(nil)

        #expect(board.string(forType: .string) == "gamma")
    }

    @Test func sideBySideSelectionKeepsToTheSideItStartedOn() async throws {
        let (store, table, window) = try await Self.selectionViewer(layout: .split)
        defer { window.close() }
        let board = Self.privatePasteboard()
        defer { board.releaseGlobally() }
        table.pasteboard = board
        let rows = store.diffRows.indices.filter { if case .splitLine = store.diffRows[$0] { return true } else { return false } }
        #expect(rows.count == 3, "the removed and added lines share a row")

        // Down the new side from its first character to the end of its last line.
        Self.drag(in: table, from: Self.splitCodePoint(table, row: rows[0], offset: 0, text: "let alpha = 1"),
                  to: Self.splitCodePoint(table, row: rows[2], offset: 13, text: "let delta = 4"))
        table.copy(nil)

        #expect(board.string(forType: .string) == "let alpha = 1\nlet gamma = 3\nlet delta = 4", "no old-side text")
    }

    // MARK: Keeping the reader's place

    @Test func openingAnEditorFromTheGutterLeavesTheLinesWhereTheyWere() async throws {
        let (store, table, clip, window) = try await Self.readingDiff(at: 20)
        defer { window.close() }
        // Low enough that the editor runs past the bottom of the view.
        let row = try #require(Self.lineRow(in: store, table: table, near: clip.bounds.maxY - PickyReviewMetrics.lineHeight * 4))
        let onScreen = table.rect(ofRow: row).minY - clip.bounds.minY
        let gutter = NSPoint(x: PickyReviewDiffGutter.markerX + 2, y: table.rect(ofRow: row).midY)

        Self.drag(in: table, from: gutter, to: gutter)
        try await Self.settle(try #require(window.contentView))

        #expect(store.draft != nil)
        #expect(window.firstResponder is NSTextView, "the editor takes the keyboard")
        #expect(abs(table.rect(ofRow: row).minY - clip.bounds.minY - onScreen) < 0.5, "the commented line stays where it was")
    }

    @Test func anEditorOpenedOnTheLastLineWaitsBelowUntilTheReviewerTypes() async throws {
        let (store, table, clip, window) = try await Self.readingDiff(at: 20)
        defer { window.close() }
        let row = try #require(Self.lineRow(in: store, table: table, near: clip.bounds.maxY - PickyReviewMetrics.lineHeight))
        // Where the line shows, not the clip's offset: AppKit estimates the heights of rows far above
        // the view until it lays them out, so the offset can change while nothing on screen moves.
        let lineOnScreen = { table.rect(ofRow: row).minY - clip.bounds.minY }
        let before = lineOnScreen()
        let gutter = NSPoint(x: PickyReviewDiffGutter.markerX + 2, y: table.rect(ofRow: row).midY)

        Self.drag(in: table, from: gutter, to: gutter)
        try await Self.settle(try #require(window.contentView))

        #expect(abs(lineOnScreen() - before) < 0.5, "opening the editor moves nothing, even off the bottom")
        let field = try #require(window.firstResponder as? NSTextView, "the editor takes the keyboard")

        field.insertText("x", replacementRange: field.selectedRange())
        try await Self.settle(try #require(window.contentView))

        let input = try #require(field.enclosingScrollView)
        let shown = input.convert(input.bounds, to: table)
        #expect(shown.minY >= clip.bounds.minY && shown.maxY <= clip.bounds.maxY + 0.5, "typing shows the input")
        #expect(before - lineOnScreen() <= PickyReviewDraftCell.height, "and moves no further than the editor")
    }

    @Test func markingAFileAboveViewedLeavesTheLinesInView() async throws {
        let (store, table, clip, window) = try await Self.readingDiff(at: 30)
        defer { window.close() }
        let row = try #require(Self.lineRow(in: store, table: table, near: clip.bounds.minY + PickyReviewMetrics.fileHeaderHeight + PickyReviewMetrics.lineHeight * 2))
        let line = store.diffRows[row]
        let onScreen = table.rect(ofRow: row).minY - clip.bounds.minY

        store.toggleViewed(path: Self.readingFiles[5].path)
        try await Self.settle(try #require(window.contentView))

        let moved = try #require(store.diffRows.firstIndex(of: line))
        #expect(moved < row, "the file above collapsed")
        #expect(abs(table.rect(ofRow: moved).minY - clip.bounds.minY - onScreen) < 0.5, "the line being read stays put")
    }

    @Test func openingAnEditorInTheFileViewerLeavesTheLinesWhereTheyWere() async throws {
        let store = Self.readingStore()
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: Self.readingFiles[0].path, line: 150)
        try await Self.settle(host)
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        let clip = try Self.viewerClip(in: host)
        let row = table.row(at: NSPoint(x: 1, y: clip.bounds.maxY - PickyReviewMetrics.lineHeight * 4))
        let onScreen = table.rect(ofRow: row).minY - clip.bounds.minY
        let gutter = NSPoint(x: PickyReviewFileGutter.markerBarWidth + DS.Spacing.space2, y: table.rect(ofRow: row).midY)

        Self.drag(in: table, from: gutter, to: gutter)
        try await Self.settle(host)

        #expect(store.draft?.origin == .files)
        #expect(abs(table.rect(ofRow: row).minY - clip.bounds.minY - onScreen) < 0.5, "the commented line stays where it was")
    }

    /// The reading diff, scrolled to line `line` of the eighth file the way the sidebar does.
    private static func readingDiff(at line: Int) async throws -> (PickyReviewStore, PickyReviewLineTableView, NSClipView, NSWindow) {
        let store = readingStore()
        let (host, window) = openWindow(store)
        await store.open(.changes(.uncommitted)).value
        store.revealInChanges(path: readingFiles[7].path, line: line)
        try await settle(host)
        let table = try #require(descendants(of: host, as: PickyReviewLineTableView.self).first)
        return (store, table, try viewerClip(in: host), window)
    }

    /// The nearest line row at or above `y`.
    private static func lineRow(in store: PickyReviewStore, table: NSTableView, near y: CGFloat) -> Int? {
        var row = table.row(at: NSPoint(x: 1, y: y))
        while row >= 0 {
            if case .line = store.diffRows[row] { return row }
            row -= 1
        }
        return nil
    }

    // MARK: Find

    @Test func findCountsCollapsedFilesAndOpensOneToShowItsMatch() async throws {
        let store = Self.readingStore()
        let (host, window) = Self.openWindow(store)
        defer { window.close() }
        await store.open(.changes(.uncommitted)).value
        let last = Self.readingFiles[11].path
        store.toggleCollapsed(path: last)
        try await Self.settle(host)

        store.find.present()
        store.find.update(query: "ADDED = 1")
        #expect(store.find.matches.count == 4, "files 1, 10, 11, and the collapsed 12")

        // Back from the first match wraps around to the one in the collapsed file.
        store.find.selectPrevious()
        try await Self.settle(host)

        #expect(!store.collapsedPaths.contains(last), "showing the match opened its file")
        let matchRow = try #require(store.diffRows.firstIndex {
            guard case .line(let ref) = $0 else { return false }
            return ref.file == 11 && store.diffFiles[ref.file].hunks[ref.hunk].lines[ref.line].text == "let added = 12"
        })
        let table = try #require(Self.descendants(of: host, as: PickyReviewLineTableView.self).first)
        #expect(try Self.viewerClip(in: host).bounds.intersects(table.rect(ofRow: matchRow)), "the match is on screen")
    }

    /// Four lines in one hunk: unchanged, removed, added, unchanged.
    private static let selectionFile = PickyReviewFileDiff(path: "Sources/Select.swift", status: .modified, hunks: [
        PickyReviewHunk(header: "@@ -1,3 +1,3 @@", lines: [
            PickyReviewDiffLine(kind: .context, oldNumber: 1, newNumber: 1, text: "let alpha = 1"),
            PickyReviewDiffLine(kind: .deletion, oldNumber: 2, newNumber: 0, text: "let beta = 2"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 2, text: "let gamma = 3"),
            PickyReviewDiffLine(kind: .context, oldNumber: 3, newNumber: 3, text: "let delta = 4"),
        ]),
    ])

    private static func selectionViewer(layout: PickyReviewDiffLayout) async throws -> (PickyReviewStore, PickyReviewLineTableView, NSWindow) {
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: SingleDiffLoader(files: [selectionFile]),
            layoutPreference: PickyReviewLayoutPreference(load: { layout }, save: { _ in })
        )
        let (host, window) = openWindow(store)
        await store.open(.changes(.uncommitted)).value
        try await settle(host)
        let table = try #require(descendants(of: host, as: PickyReviewLineTableView.self).first)
        return (store, table, window)
    }

    private static func lineRows(_ store: PickyReviewStore) -> [Int] {
        store.diffRows.indices.filter { if case .line = store.diffRows[$0] { return true } else { return false } }
    }

    /// Just right of the caret before `offset` in a single-column line.
    private static func codePoint(_ table: NSTableView, row: Int, offset: Int, unifiedText text: String) -> NSPoint {
        NSPoint(x: PickyReviewDiffGutter.textX + PickyReviewLineGlyphs.caretX(in: text, at: offset) + 1, y: table.rect(ofRow: row).midY)
    }

    /// The same on the new (right) side of a side-by-side line.
    private static func splitCodePoint(_ table: NSTableView, row: Int, offset: Int, text: String) -> NSPoint {
        let halves = PickyReviewRowView.halfRects(visible: table.visibleRect, height: 0)
        return NSPoint(x: halves.left.width + PickyReviewSplitGutter.textX + PickyReviewLineGlyphs.caretX(in: text, at: offset) + 1, y: table.rect(ofRow: row).midY)
    }

    /// Presses at `start`, drags to `end`, and releases, through the table's own event loop.
    private static func drag(in table: NSTableView, from start: NSPoint, to end: NSPoint, clickCount: Int = 1) {
        guard let window = table.window else { return }
        func event(_ type: NSEvent.EventType, at point: NSPoint) -> NSEvent? {
            NSEvent.mouseEvent(
                with: type, location: table.convert(point, to: nil), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: clickCount, pressure: 1
            )
        }
        guard let down = event(.leftMouseDown, at: start), let dragged = event(.leftMouseDragged, at: end), let up = event(.leftMouseUp, at: end) else { return }
        NSApp.postEvent(dragged, atStart: false)
        NSApp.postEvent(up, atStart: false)
        table.mouseDown(with: down)
    }

    /// A pasteboard of the test's own, so Copy never touches the user's clipboard.
    private static func privatePasteboard() -> NSPasteboard {
        NSPasteboard(name: NSPasteboard.Name("PickyReviewTests.\(UUID().uuidString)"))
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

/// The window's layers composited as they are, without a display pass: what
/// the screen shows at that moment. Regions are in window coordinates.
@MainActor
private struct ViewerPixels {
    let width: Int
    let height: Int
    let scale: CGFloat
    let windowHeight: CGFloat
    let bytes: [UInt8]

    init(_ window: NSWindow) throws {
        let layer = try #require(window.contentView?.layer)
        let size = window.frame.size
        let scale: CGFloat = 2
        let width = Int(size.width * scale)
        let height = Int(size.height * scale)
        var buffer = [UInt8](repeating: 0, count: width * height * 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        try buffer.withUnsafeMutableBytes { raw in
            let context = try #require(CGContext(
                data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            context.scaleBy(x: scale, y: scale)
            layer.render(in: context)
        }
        self.scale = scale
        self.width = width
        self.height = height
        windowHeight = size.height
        bytes = buffer
    }

    /// Whether a region shows anything but one flat color, so a comparison of it proves something.
    func hasInk(_ rect: NSRect) -> Bool {
        let pixels = region(rect)
        guard pixels.count >= 4 else { return false }
        let first = pixels[0..<4]
        return stride(from: 4, to: pixels.count, by: 4).contains { pixels[$0..<$0 + 4] != first }
    }

    func region(_ rect: NSRect) -> [UInt8] {
        let x0 = max(0, Int((rect.minX * scale).rounded())), x1 = min(width, Int((rect.maxX * scale).rounded()))
        // The layer tree renders bottom-up like window coordinates: memory row 0 is the bottom.
        let y0 = max(0, Int((rect.minY * scale).rounded())), y1 = min(height, Int((rect.maxY * scale).rounded()))
        guard x1 > x0, y1 > y0 else { return [] }
        var out: [UInt8] = []
        out.reserveCapacity((x1 - x0) * (y1 - y0) * 4)
        for y in y0..<y1 { out.append(contentsOf: bytes[(y * width + x0) * 4..<(y * width + x1) * 4]) }
        return out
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
