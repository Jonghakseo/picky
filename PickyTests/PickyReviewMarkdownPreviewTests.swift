//
//  PickyReviewMarkdownPreviewTests.swift
//  PickyTests
//
//  Showing a changed Markdown file rendered in the review window.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyReviewMarkdownPreviewTests {
    private static let readme = ["# Title", "", "Changed paragraph.", "", "> Note"]
    private static let file = PickyReviewFileDiff(path: "docs/README.md", status: .modified, hunks: [
        PickyReviewHunk(header: "@@ -1,5 +1,5 @@", lines: [
            PickyReviewDiffLine(kind: .context, oldNumber: 1, newNumber: 1, text: readme[0]),
            PickyReviewDiffLine(kind: .context, oldNumber: 2, newNumber: 2, text: readme[1]),
            PickyReviewDiffLine(kind: .deletion, oldNumber: 3, newNumber: 0, text: "Old paragraph."),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 3, text: readme[2]),
            PickyReviewDiffLine(kind: .context, oldNumber: 4, newNumber: 4, text: readme[3]),
            PickyReviewDiffLine(kind: .context, oldNumber: 5, newNumber: 5, text: readme[4]),
        ]),
    ])

    private func openStore(lines: [String] = Self.readme) async -> PickyReviewStore {
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: PickyReviewTextLoader(files: [Self.file], lines: lines)
        )
        await store.open(.changes(.uncommitted)).value
        return store
    }

    @Test func thePreviewRendersTheFileAfterTheChangeInsteadOfItsLines() async throws {
        let store = await openStore()
        store.setMarkdownPreview(true, path: Self.file.path)
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] != .loading }

        #expect(store.diffSnapshot.markdownPreviews[0] == .text(Self.readme.joined(separator: "\n")))
        #expect(store.diffRows == [.fileHeader(file: 0), .markdownPreview(file: 0), .fileGap(file: 0)])
        store.find.present()
        store.find.update(query: "paragraph")
        #expect(store.find.matches.isEmpty, "Find only searches lines that are on screen")

        store.setMarkdownPreview(false, path: Self.file.path)
        #expect(store.diffRows.contains { if case .line = $0 { true } else { false } })
        #expect(store.find.matches.count == 2)
    }

    @Test func aFileThatChangedSinceTheDiffSaysThePreviewIsUnavailable() async throws {
        var changed = Self.readme
        changed[0] = "# Renamed"
        let store = await openStore(lines: changed)
        store.setMarkdownPreview(true, path: Self.file.path)
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] != .loading }

        #expect(store.diffSnapshot.markdownPreviews[0] == .unavailable)
        #expect(store.hasNewChanges)
    }

    @Test func onlyMarkdownFilesOfferAPreview() {
        #expect(PickyReviewStore.canPreviewMarkdown(Self.file))
        #expect(!PickyReviewStore.canPreviewMarkdown(PickyReviewFileDiff(path: "docs/README.md", status: .deleted, hunks: Self.file.hunks)))
        #expect(!PickyReviewStore.canPreviewMarkdown(PickyReviewFileDiff(path: "Sources/App.swift", status: .modified, hunks: Self.file.hunks)))
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        #expect(condition())
    }
}
