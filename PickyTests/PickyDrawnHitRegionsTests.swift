//
//  PickyDrawnHitRegionsTests.swift
//  PickyTests
//
//  Views that draw their own controls: which control takes a click, and that
//  every control such a view draws can be clicked at all. The review window's
//  comment card once covered its own Edit and Delete buttons.
//
//  `scripts/check-architecture-rules.js` (`checkDrawnHitRegionBoundary`) fails
//  when a view that records drawn regions is not named in this file, so a new
//  one is drawn here before it ships.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyDrawnHitRegionsTests {
    private enum Target: Hashable { case card, edit, delete, other }

    private static let card = CGRect(x: 0, y: 0, width: 400, height: 80)
    private static let edit = CGRect(x: 300, y: 10, width: 40, height: 20)
    private static let delete = CGRect(x: 350, y: 10, width: 40, height: 20)

    @Test func aControlOnALargerSurfaceTakesTheClickWhateverTheOrderTheyWereDrawnIn() {
        // The surface last is the order the comment card had when its buttons took no click.
        let orders: [[(Target, CGRect)]] = [
            [(.card, Self.card), (.edit, Self.edit), (.delete, Self.delete)],
            [(.edit, Self.edit), (.delete, Self.delete), (.card, Self.card)],
            [(.edit, Self.edit), (.card, Self.card), (.delete, Self.delete)],
        ]
        for order in orders {
            var regions = PickyDrawnHitRegions<Target>()
            for (id, rect) in order { regions.add(id, rect) }

            #expect(regions.id(at: CGPoint(x: Self.edit.midX, y: Self.edit.midY)) == .edit)
            #expect(regions.id(at: CGPoint(x: Self.delete.midX, y: Self.delete.midY)) == .delete)
            #expect(regions.id(at: CGPoint(x: 20, y: 60)) == .card)
            #expect(regions.id(at: CGPoint(x: 500, y: 60)) == nil)
            #expect(regions.unreachable(in: Self.card).isEmpty)
        }
    }

    @Test func ofTwoRegionsOfTheSameSizeTheOneDrawnLaterTakesTheClick() {
        var regions = PickyDrawnHitRegions<Target>()
        regions.add(.edit, Self.edit)
        regions.add(.delete, Self.edit.offsetBy(dx: 10, dy: 0))

        #expect(regions.id(at: CGPoint(x: Self.edit.midX + 5, y: Self.edit.midY)) == .delete)
        #expect(regions.id(at: CGPoint(x: Self.edit.minX + 2, y: Self.edit.midY)) == .edit)
        #expect(regions.unreachable(in: Self.card).isEmpty)
    }

    @Test func aRegionNoClickCanReachIsNamed() {
        var covered = PickyDrawnHitRegions<Target>()
        covered.add(.edit, Self.edit)
        covered.add(.delete, Self.edit)
        #expect(covered.unreachable(in: Self.card) == [.edit], "a control drawn exactly over another hides it")

        var tiled = PickyDrawnHitRegions<Target>()
        tiled.add(.other, CGRect(x: 300, y: 10, width: 90, height: 20))
        tiled.add(.edit, CGRect(x: 300, y: 10, width: 45, height: 20))
        tiled.add(.delete, CGRect(x: 345, y: 10, width: 45, height: 20))
        #expect(tiled.unreachable(in: Self.card) == [.other], "smaller controls that fill a region leave none of it")

        var outside = PickyDrawnHitRegions<Target>()
        outside.add(.edit, Self.edit.offsetBy(dx: 200, dy: 0))
        outside.add(.delete, CGRect(x: 10, y: 10, width: 0, height: 20))
        outside.add(.other, Self.delete.offsetBy(dx: 30, dy: 0))
        #expect(outside.unreachable(in: Self.card) == [.edit, .delete], "pushed out of the view, or empty; a part still inside counts")
    }

    // MARK: Every view that draws its own controls

    /// A window at its default width and at its narrowest (viewer 880pt and 460pt).
    @Test(arguments: [CGFloat(880), 460])
    func everyControlTheReviewCellsDrawCanBeClicked(width: CGFloat) throws {
        let comment = PickyReviewCommentCell(frame: .zero)
        let anchor = PickyReviewLineAnchor(path: "a.swift", side: .new, startLine: 27, endLine: 27)
        comment.configure(PickyReviewComment(anchor: anchor, excerpt: "let a = 1", text: "note"), placement: .fixed(leading: PickyReviewDiffGutter.textX))
        try Self.expectReachable(comment, [.card, .edit, .delete], width: width, height: 80)

        let header = PickyReviewFileHeaderCell(frame: .zero)
        let hunk = PickyReviewHunk(header: "@@ -1 +1 @@", lines: [PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "# Title")])
        let file = PickyReviewFileDiff(path: "docs/guides/ko/review-window.md", status: .modified, hunks: [hunk])
        header.configure(file: file, collapsed: false, viewed: true, comments: 2, markdownPreview: false)
        try Self.expectReachable(header, [.viewed, .open, .markdownCode, .markdownPreview], width: width, height: PickyReviewMetrics.fileHeaderHeight)

        let hidden = PickyReviewHiddenLines(first: 1, last: 15, oldOffset: 0)
        for (buttons, expected) in [(PickyReviewExpandButtons.upAndDown, Set<PickyReviewExpandDirection>([.up, .down])), (.all, [.all]), (.up, [.up]), (.down, [.down])] {
            let row = PickyReviewHunkCell(frame: .zero)
            row.configure(header: "func a()", hidden: hidden, buttons: buttons)
            try Self.expectReachable(row, expected, width: width, height: PickyReviewMetrics.hunkHeight)
        }

        let notice = PickyReviewNoticeCell(frame: .zero)
        notice.configure(message: "Large diff", detail: "1,200 lines", expandable: true)
        try Self.expectReachable(notice, [.expand], width: width, height: PickyReviewMetrics.noticeHeight)
    }

    /// Draws the cell, which records its regions, then checks that it recorded the controls it shows and that each takes a click.
    private static func expectReachable<Region: Hashable>(
        _ cell: PickyReviewInteractiveCell<Region>,
        _ expected: Set<Region>,
        width: CGFloat,
        height: CGFloat,
        sourceLocation: SourceLocation = #_sourceLocation
    ) throws {
        cell.frame = NSRect(x: 0, y: 0, width: width, height: height)
        let bitmap = try #require(cell.bitmapImageRepForCachingDisplay(in: cell.bounds), sourceLocation: sourceLocation)
        cell.cacheDisplay(in: cell.bounds, to: bitmap)

        #expect(Set(cell.regions.map(\.id)) == expected, "\(type(of: cell)) at \(width)pt", sourceLocation: sourceLocation)
        #expect(cell.unreachableRegions.isEmpty, "\(type(of: cell)) at \(width)pt draws controls no click reaches", sourceLocation: sourceLocation)
        for region in cell.regions {
            #expect(cell.region(at: NSPoint(x: region.rect.midX, y: region.rect.midY)) != nil, sourceLocation: sourceLocation)
        }
    }
}
