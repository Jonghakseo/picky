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

    @Test func anOpenPreviewShowsTheNewTextAfterARefreshAndIsReadOncePerDiff() async throws {
        let loader = EditableFileLoader(lines: Self.readme)
        let store = await openStore(loader)
        store.setMarkdownPreview(true, path: loader.path)
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .text(Self.readme.joined(separator: "\n")) }

        // The same diff again keeps the text that was read for it.
        await store.refresh().value
        #expect(store.diffSnapshot.markdownPreviews[0] == .text(Self.readme.joined(separator: "\n")))
        #expect(loader.readCount == 1)

        let edited = ["# Another title"] + Self.readme.dropFirst()
        loader.lines = edited
        await store.refresh().value
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .text(edited.joined(separator: "\n")) }
        #expect(loader.readCount == 2)
    }

    @Test func aPreviewThatCouldNotBeReadIsReadAgainByARefreshOfTheSameDiff() async throws {
        let loader = EditableFileLoader(lines: Self.readme)
        let store = await openStore(loader)
        loader.answer = .missing
        store.setMarkdownPreview(true, path: loader.path)
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .unavailable }

        loader.answer = nil
        await store.refresh().value
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .text(Self.readme.joined(separator: "\n")) }
    }

    @Test func aRefreshThatStartsWhileThePreviewIsReadDoesNotLeaveItLoading() async throws {
        let loader = EditableFileLoader(lines: Self.readme)
        let store = await openStore(loader)
        loader.holdsReads = true
        store.setMarkdownPreview(true, path: loader.path)
        try await waitUntil { loader.readCount == 1 }

        let refresh = store.refresh()
        loader.releaseReads()
        await refresh.value
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .text(Self.readme.joined(separator: "\n")) }
    }

    @Test func aFileReadOnlyInPartIsNotAChangeSinceTheDiff() async throws {
        let loader = EditableFileLoader(lines: Self.readme)
        let store = await openStore(loader)
        loader.answer = .text(lines: Self.readme, isTruncated: true)
        store.setMarkdownPreview(true, path: loader.path)
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .unavailable }
        #expect(!store.hasNewChanges)

        await store.refresh().value
        try await waitUntil { store.diffSnapshot.markdownPreviews[0] == .unavailable }
        #expect(!store.hasNewChanges)
    }

    @Test func onlyMarkdownFilesOfferAPreview() {
        #expect(PickyReviewStore.canPreviewMarkdown(Self.file))
        #expect(!PickyReviewStore.canPreviewMarkdown(PickyReviewFileDiff(path: "docs/README.md", status: .deleted, hunks: Self.file.hunks)))
        #expect(!PickyReviewStore.canPreviewMarkdown(PickyReviewFileDiff(path: "Sources/App.swift", status: .modified, hunks: Self.file.hunks)))
    }

    private func openStore(_ loader: EditableFileLoader) async -> PickyReviewStore {
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: loader
        )
        await store.open(.changes(.uncommitted)).value
        return store
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        #expect(condition())
    }
}

/// A repository with one new Markdown file, which a test edits between two reads.
@MainActor
private final class EditableFileLoader: PickyReviewLoading {
    let path = "docs/README.md"
    var lines: [String]
    /// What a file read answers instead of `lines`; the diff keeps following `lines`.
    var answer: PickyReviewFileContent?
    /// Keeps file reads waiting until `releaseReads()`.
    var holdsReads = false
    private(set) var readCount = 0
    private var heldReads: [CheckedContinuation<Void, Never>] = []

    init(lines: [String]) {
        self.lines = lines
    }

    func releaseReads() {
        holdsReads = false
        for read in heldReads { read.resume() }
        heldReads = []
    }

    func probe(cwd: String) async throws -> PickyReviewRepository? {
        PickyReviewRepository(root: cwd, isGitRepository: true, branchName: "feature", baseRef: "origin/main", baseCommit: "abc123")
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        let added = lines.enumerated().map { PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: $0.offset + 1, text: $0.element) }
        return PickyReviewDiff(scope: scope, files: [
            PickyReviewFileDiff(path: path, status: .added, hunks: [PickyReviewHunk(header: "@@ -0,0 +1,\(added.count) @@", lines: added)]),
        ])
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { [] }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: [path], isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        readCount += 1
        if holdsReads { await withCheckedContinuation { heldReads.append($0) } }
        return answer ?? .text(lines: lines, isTruncated: false)
    }
}
