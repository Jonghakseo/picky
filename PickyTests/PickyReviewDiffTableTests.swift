//
//  PickyReviewDiffTableTests.swift
//  PickyTests
//
//  The changes table as AppKit lays it out: controls that must stay where the
//  user can reach them while long code scrolls sideways.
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
        .text(lines: [], isTruncated: false)
    }
}
