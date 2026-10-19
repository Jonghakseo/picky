//
//  PickyReviewGitServiceTests.swift
//  PickyTests
//
//  The review window must show the same change set the HUD chip counts, for
//  uncommitted work and for the whole branch, and must only read files inside
//  the Pickle's repository.
//

import Foundation
import Testing
@testable import Picky

struct PickyReviewGitServiceTests {
    @Test @MainActor func uncommittedChangesMatchTheHUDChipIncludingUntrackedFiles() async throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("a\nb\nc\n", to: "kept.txt", in: directory)
        try write("gone\n", to: "removed.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)

        try write("a\nB\nc\nd\n", to: "kept.txt", in: directory)
        try FileManager.default.removeItem(at: directory.appendingPathComponent("removed.txt"))
        try write("new\nfile\nwithout newline", to: "notes/new.md", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let chip = try #require(await PickyGitRepositoryStatus.load(cwd: directory.path))

        #expect(diff.files.map(\.path) == ["notes/new.md", "kept.txt", "removed.txt"])
        #expect(diff.files.map(\.status) == [.added, .modified, .deleted])
        #expect(diff.additions == chip.insertions)
        #expect(diff.deletions == chip.deletions)
        #expect(diff.file(path: "notes/new.md")?.hunks.first?.lines.map(\.text) == ["new", "file", "without newline"])

        let store = PickyReviewStore(context: PickyReviewSessionContext(
            sessionID: "review-order", title: "Review", cwd: directory.path,
            isRunning: { false }, send: { _ in }
        ))
        for request in [PickyReviewOpenRequest.automatic, .changes(.uncommitted)] {
            await store.open(request).value
            let snapshot = store.diffSnapshot
            let streamPaths = snapshot.rows.compactMap { row -> String? in
                guard case .fileHeader(let index) = row else { return nil }
                return snapshot.files[index].path
            }
            let treePaths = PickyReviewTreeBuilder.flatten(
                store.treeNodes(mode: .changes, query: "", changedOnly: false), collapsed: []
            ).compactMap { $0.node.path }
            #expect(streamPaths == ["notes/new.md", "kept.txt", "removed.txt"])
            #expect(treePaths == streamPaths)
            await store.checkForChanges()?.value
            #expect(!store.hasNewChanges)
        }
    }

    @Test func wholeBranchMatchesTheChipBranchTotalFromTheForkPoint() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let remote = root.appendingPathComponent("origin.git", isDirectory: true)
        try FileManager.default.createDirectory(at: remote, withIntermediateDirectories: true)
        try git(["init", "--bare", "-b", "main"], cwd: remote)
        let directory = root.appendingPathComponent("work", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try configureRepository(directory)
        try git(["remote", "add", "origin", remote.path], cwd: directory)
        try write("base\n", to: "notes.txt", in: directory)
        try git(["add", "notes.txt"], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try git(["push", "origin", "main"], cwd: directory)
        try git(["checkout", "-b", "feature"], cwd: directory)
        try write("base\ncommitted\n", to: "notes.txt", in: directory)
        try git(["commit", "-am", "committed work"], cwd: directory)
        try write("base\ncommitted\ndirty\n", to: "notes.txt", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let branch = try PickyReviewGitService.loadDiff(repository: repository, scope: .branch)
        let uncommitted = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let chip = try #require(await PickyGitRepositoryStatus.load(cwd: directory.path))

        #expect(repository.branchName == "feature")
        #expect(repository.baseRef == "origin/main")
        #expect(repository.supportsBranchScope)
        #expect(PickyGitRepositoryStatus.DiffStat(insertions: branch.additions, deletions: branch.deletions) == chip.branchDiff)
        #expect(uncommitted.additions == chip.insertions)
        #expect(branch.additions == 2)
        #expect(uncommitted.additions == 1)
    }

    @Test func aRepositoryWithoutOriginHasNoBranchScope() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("one\n", to: "a.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "initial"], cwd: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))

        #expect(repository.isGitRepository)
        #expect(!repository.supportsBranchScope)
        #expect(throws: PickyReviewLoadError.noBranchBase) {
            try PickyReviewGitService.loadDiff(repository: repository, scope: .branch)
        }
    }

    @Test func aRepositoryBeforeItsFirstCommitShowsEveryFileAsAdded() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("staged\n", to: "staged.txt", in: directory)
        try git(["add", "staged.txt"], cwd: directory)
        try write("loose\n", to: "loose.txt", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)

        #expect(diff.files.map(\.path) == ["loose.txt", "staged.txt"])
        #expect(diff.files.allSatisfy { $0.status == .added })
    }

    @Test func theFileListKeepsTrackedAndUntrackedFilesAndSkipsIgnoredOnes() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("build/\n", to: ".gitignore", in: directory)
        try write("x\n", to: "src/app.swift", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "initial"], cwd: directory)
        try write("y\n", to: "src/new.swift", in: directory)
        try write("z\n", to: "build/out.o", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let listing = PickyReviewGitService.listFiles(repository: repository)

        #expect(listing.paths == [".gitignore", "src/app.swift", "src/new.swift"])
        #expect(!listing.isTruncated)
    }

    @Test func aFolderOutsideGitIsListedWithoutDependencyFolders() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("x\n", to: "index.js", in: directory)
        try write("x\n", to: "lib/util.js", in: directory)
        try write("x\n", to: "node_modules/dep/index.js", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let listing = PickyReviewGitService.listFiles(repository: repository)

        #expect(!repository.isGitRepository)
        #expect(listing.paths == ["index.js", "lib/util.js"])
        #expect(throws: PickyReviewLoadError.notGitRepository) {
            try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        }
    }

    @Test func filesAreReadOnlyInsideTheRepository() throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = root.appendingPathComponent("repo", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try configureRepository(directory)
        try write("line one\r\nline two\n", to: "text.txt", in: directory)
        try Data([0x89, 0x50, 0x00, 0x01]).write(to: directory.appendingPathComponent("image.png"))
        try write("secret\n", to: "outside.txt", in: root)
        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))

        #expect(PickyReviewGitService.readFile(repository: repository, path: "text.txt") == .text(lines: ["line one", "line two"], isTruncated: false))
        #expect(PickyReviewGitService.readFile(repository: repository, path: "image.png") == .binary)
        #expect(PickyReviewGitService.readFile(repository: repository, path: "missing.txt") == .missing)
        #expect(PickyReviewGitService.readFile(repository: repository, path: "../outside.txt") == .unreadable)
    }

    // MARK: Unusual files

    @Test func crlfFilesKeepTheirPlaceAndMatchTheHUDChip() async throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        // CRLF files first and last in the list: each one used to swallow what followed.
        try write("one\r\ntwo\r\n", to: "a-crlf.txt", in: directory)
        try write("plain\n", to: "m-plain.txt", in: directory)
        try write("x\r\ny\r\n", to: "z-crlf.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try write("one\r\nTWO\r\nthree\r\n", to: "a-crlf.txt", in: directory)
        try write("plain\nmore\n", to: "m-plain.txt", in: directory)
        try write("x\r\nY\r\n", to: "z-crlf.txt", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let chip = try #require(await PickyGitRepositoryStatus.load(cwd: directory.path))

        #expect(diff.files.map(\.path) == ["a-crlf.txt", "m-plain.txt", "z-crlf.txt"])
        #expect(diff.file(path: "a-crlf.txt")?.hunks.flatMap(\.lines).map(\.text) == ["one", "two", "TWO", "three"])
        #expect(diff.file(path: "z-crlf.txt")?.hunks.flatMap(\.lines).map(\.text) == ["x", "y", "Y"])
        #expect(diff.additions == chip.insertions)
        #expect(diff.deletions == chip.deletions)
    }

    @Test func bytesThatAreNotUTF8DoNotEmptyTheChanges() async throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        // "café" in Latin-1: 0xE9 is not valid UTF-8.
        try Data([0x63, 0x61, 0x66, 0xE9, 0x0A]).write(to: directory.appendingPathComponent("latin1.txt"))
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try Data([0x63, 0x61, 0x66, 0xE9, 0x0A, 0x6E, 0x61, 0xEF, 0x76, 0x65, 0x0A]).write(to: directory.appendingPathComponent("latin1.txt"))

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let chip = try #require(await PickyGitRepositoryStatus.load(cwd: directory.path))

        #expect(diff.files.map(\.path) == ["latin1.txt"])
        #expect(diff.additions == 1)
        #expect(diff.additions == chip.insertions)
        #expect(try PickyReviewGitService.listCommits(repository: repository).map(\.subject) == ["base"])
    }

    @Test func symlinksNeverExposeFilesOutsideTheRepository() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let outside = root.appendingPathComponent("outside", isDirectory: true)
        try write("secret\n", to: "secret.txt", in: outside)
        let directory = root.appendingPathComponent("repo", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try configureRepository(directory)
        try write("hello\n", to: "notes.txt", in: directory)
        let links = FileManager.default
        try links.createSymbolicLink(atPath: directory.appendingPathComponent("inside-link").path, withDestinationPath: "notes.txt")
        try links.createSymbolicLink(atPath: directory.appendingPathComponent("tracked-link").path, withDestinationPath: "../outside/secret.txt")
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try links.createSymbolicLink(atPath: directory.appendingPathComponent("untracked-link").path, withDestinationPath: "../outside/secret.txt")

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        #expect(PickyReviewGitService.readFile(repository: repository, path: "tracked-link") == .unreadable)
        #expect(PickyReviewGitService.readFile(repository: repository, path: "inside-link") == .text(lines: ["hello"], isTruncated: false))

        // An untracked symlink is what Git would add: its target path, not the target's content.
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let chip = try #require(await PickyGitRepositoryStatus.load(cwd: directory.path))
        #expect(diff.file(path: "untracked-link")?.hunks.flatMap(\.lines).map(\.text) == ["../outside/secret.txt"])
        #expect(diff.additions == chip.insertions)
    }

    @MainActor @Test func aModeOnlyChangeSaysSoInsteadOfShowingNothing() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("echo hi\n", to: "run.sh", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try git(["update-index", "--chmod=+x", "run.sh"], cwd: directory)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.appendingPathComponent("run.sh").path)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let file = try #require(try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted).file(path: "run.sh"))

        #expect(file.hunks.isEmpty)
        #expect(file.oldMode == "100644" && file.newMode == "100755")
        let rows = PickyReviewDiffRowBuilder.build(files: [file], numbering: .files(.workingTree), collapsedPaths: [], comments: [], draft: nil).rows
        #expect(rows == [.fileHeader(file: 0), .notice(file: 0), .fileGap(file: 0)])
        #expect(PickyReviewNoLinesNotice.message(for: file) == L10n.t("hud.review.notice.modeChanged", "100644", "100755"))
    }

    // MARK: Type changes

    @MainActor @Test func aRegularFileBecomingASymlinkIsOneFileWithBothSidesAndModes() throws {
        for (before, after) in [(FileKind.regular, FileKind.symlink), (.symlink, .regular)] {
            let directory = try makeRepository()
            defer { try? FileManager.default.removeItem(at: directory) }
            try make(before, at: "switch.txt", content: "old side", in: directory)
            try git(["add", "."], cwd: directory)
            try git(["commit", "-m", "base"], cwd: directory)
            try FileManager.default.removeItem(at: directory.appendingPathComponent("switch.txt"))
            try make(after, at: "switch.txt", content: "new side", in: directory)

            let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
            // Git reports a type change as two entries for one path; building the diff must not trap on it.
            let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)

            let file = try #require(diff.file(path: "switch.txt"))
            #expect(diff.files.count == 1)
            #expect(file.status == .modified)
            let lines = file.hunks.flatMap(\.lines)
            #expect(lines.map(\.kind) == [.deletion, .addition])
            #expect(lines.map(\.text) == ["old side", "new side"])
            #expect(lines[0].oldNumber == 1 && lines[1].newNumber == 1)
            #expect(file.oldMode == (before == .regular ? "100644" : "120000"))
            #expect(file.newMode == (after == .regular ? "100644" : "120000"))
            #expect(diff.additions == 1 && diff.deletions == 1)

            // Both sides take comments: the stream shows a header, two hunks, and no notice.
            let rows = PickyReviewDiffRowBuilder.build(files: diff.files, numbering: diff.numbering, collapsedPaths: [], comments: [], draft: nil).rows
            #expect(rows.filter { if case .hunkHeader = $0 { true } else { false } }.count == 2)
            #expect(!rows.contains(.notice(file: 0)))
        }
    }

    // MARK: Renames

    @MainActor @Test func aCommentOnALineRemovedFromARenamedFileNamesThePathThatExistedAtTheOldSide() async throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        let original = (1...10).map { "line \($0)" }
        try write(original.joined(separator: "\n") + "\n", to: "old/name.swift", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try FileManager.default.createDirectory(at: directory.appendingPathComponent("new"), withIntermediateDirectories: true)
        try git(["mv", "old/name.swift", "new/name.swift"], cwd: directory)
        try write(original.filter { $0 != "line 5" }.joined(separator: "\n") + "\n", to: "new/name.swift", in: directory)

        let sent = SentReviews()
        let store = PickyReviewStore(context: PickyReviewSessionContext(
            sessionID: "rename-review", title: "Review", cwd: directory.path,
            isRunning: { false }, send: { sent.messages.append($0) }
        ))
        await store.open(.changes(.uncommitted)).value
        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let file = try #require(diff.file(path: "new/name.swift"))
        #expect(file.previousPath == "old/name.swift")
        let removed = try #require(file.hunks.flatMap(\.lines).first { $0.kind == .deletion })
        #expect(removed.text == "line 5")

        // The viewer's own selection path builds the anchor; the store numbers, keeps, and sends it.
        let anchor = try #require(PickyReviewDraftAnchor.anchor(path: file.path, previousPath: file.previousPath, lines: [removed], side: .old))
        #expect(store.beginDraft(anchor: anchor, excerpt: removed.text, origin: .changes))
        store.submitDraft(text: "Why drop this?")
        let comment = try #require(store.comments.first)
        #expect(comment.anchor.covers(path: "new/name.swift", side: .old, line: removed.oldNumber, numbering: diff.numbering), "it still shows on the renamed file")
        // The location the message names exists at the commit it names.
        let atOldSide = PickyReviewGitService.readFile(repository: repository, path: comment.anchor.revisionPath, revision: comment.anchor.revision)
        guard case .text(let oldLines, _) = atOldSide else { Issue.record("old path missing at the old side: \(atOldSide)"); return }
        #expect(oldLines[removed.oldNumber - 1] == "line 5")

        await store.send()
        let message = try #require(sent.messages.first)
        #expect(message.contains("## old/name.swift ("))
        #expect(!message.contains("## new/name.swift"))
        #expect(message.contains("Why drop this?"))
    }

    // MARK: Untracked files that are cut off or unreadable

    @MainActor @Test func anUntrackedFileOverTheReadCapSaysItIsPartialAndASmallOneDoesNot() async throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("seed\n", to: "seed.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        let row = String(repeating: "a", count: 1023) + "\n"
        try write(String(repeating: row, count: 1100), to: "big.log", in: directory)
        try write("small\n", to: "small.txt", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let big = try #require(diff.file(path: "big.log"))
        #expect(big.isTruncated && !(diff.file(path: "small.txt")?.isTruncated ?? true))
        #expect(big.lineCount < 1100, "only the first part was read")

        // Both the automatic and the explicit open reach the same rows through the real Store.
        for request in [PickyReviewOpenRequest.automatic, .changes(.uncommitted)] {
            let store = PickyReviewStore(context: PickyReviewSessionContext(
                sessionID: "partial-file", title: "Review", cwd: directory.path,
                isRunning: { false }, send: { _ in }
            ))
            await store.open(request).value
            let bigIndex = try #require(store.diffFiles.firstIndex { $0.path == "big.log" })
            let smallIndex = try #require(store.diffFiles.firstIndex { $0.path == "small.txt" })
            func notices(of file: Int) -> Int { store.diffRows.filter { $0 == .truncatedNotice(file: file) }.count }

            // Default: a file this long starts collapsed, and the warning still shows.
            #expect(store.collapsedPaths.contains("big.log"))
            #expect(notices(of: bigIndex) == 1)
            #expect(notices(of: smallIndex) == 0)
            let collapsedHeader = try #require(store.diffRows.firstIndex(of: .fileHeader(file: bigIndex)))
            #expect(store.diffRows[collapsedHeader + 1] == .notice(file: bigIndex))
            #expect(store.diffRows[collapsedHeader + 2] == .truncatedNotice(file: bigIndex))
            #expect(store.diffRows[collapsedHeader + 3] == .fileGap(file: bigIndex))

            // Expanded: the notice closes the file after the last line shown, once.
            store.toggleCollapsed(path: "big.log")
            #expect(notices(of: bigIndex) == 1)
            let noticeRow = try #require(store.diffRows.firstIndex(of: .truncatedNotice(file: bigIndex)))
            #expect(store.diffRows[noticeRow + 1] == .fileGap(file: bigIndex))
            if case .line = store.diffRows[noticeRow - 1] {} else { Issue.record("the notice should follow the last line") }

            // Marked viewed, the file collapses again and the warning stays, once.
            store.toggleViewed(path: "big.log")
            #expect(store.collapsedPaths.contains("big.log"))
            #expect(notices(of: bigIndex) == 1)
            #expect(notices(of: smallIndex) == 0)
        }
    }

    @MainActor @Test func anUnreadableUntrackedFileIsNotReportedAsEmpty() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("seed\n", to: "seed.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try write("secret\n", to: "locked.txt", in: directory)
        let lockedPath = directory.appendingPathComponent("locked.txt").path
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedPath)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedPath) }
        try #require(access(lockedPath, R_OK) != 0, "the unreadable fixture requires an unprivileged test process")

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: .uncommitted)
        let file = try #require(diff.file(path: "locked.txt"))

        #expect(file.isUnreadable)
        #expect(file.hunks.isEmpty)
        let rows = PickyReviewDiffRowBuilder.build(files: [file], numbering: diff.numbering, collapsedPaths: [], comments: [], draft: nil).rows
        #expect(rows == [.fileHeader(file: 0), .notice(file: 0), .fileGap(file: 0)])
        let message = PickyReviewNoLinesNotice.message(for: file)
        #expect(message != L10n.t("hud.review.notice.emptyFile"))
        #expect(message == L10n.t("hud.review.file.unreadable"))
    }

    // MARK: Commits

    @Test func commitsAreListedNewestFirstWithWhatTheBaseAlreadyHasMarked() throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = try makeRepositoryWithOrigin(in: root)
        try write("base\nmore\n", to: "notes.txt", in: directory)
        try git(["commit", "-am", "Second: on the branch"], cwd: directory)
        try write("base\nmore\nlast\n", to: "notes.txt", in: directory)
        try git(["commit", "-am", "Third: newest"], cwd: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let commits = try PickyReviewGitService.listCommits(repository: repository)

        #expect(commits.map(\.subject) == ["Third: newest", "Second: on the branch", "base"])
        #expect(commits.map(\.isInBase) == [false, false, true])
        #expect(commits.allSatisfy { $0.author == "Picky Tests" && $0.hash.hasPrefix($0.shortHash) })
    }

    @Test func aCommitShowsOnlyItsOwnChangesAgainstItsParent() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("one\n", to: "a.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "first"], cwd: directory)
        try write("one\ntwo\n", to: "a.txt", in: directory)
        try write("b\n", to: "b.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "second"], cwd: directory)
        // Work after the commit must not leak into it.
        try write("one\ntwo\nthree\n", to: "a.txt", in: directory)
        try write("untracked\n", to: "c.txt", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let commits = try PickyReviewGitService.listCommits(repository: repository)
        let second = try PickyReviewGitService.loadDiff(repository: repository, scope: .commit(commits[0].hash))
        let first = try PickyReviewGitService.loadDiff(repository: repository, scope: .commit(commits[1].hash))

        #expect(second.files.map(\.path) == ["a.txt", "b.txt"])
        #expect(second.files.map(\.status) == [.modified, .added])
        #expect(second.additions == 2)
        #expect(second.deletions == 0)
        #expect(first.files.map(\.path) == ["a.txt"])
        #expect(first.files.map(\.status) == [.added])
    }

    @Test func filesAtACommitAreListedAndReadAsTheyWereThen() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("one\n", to: "a.txt", in: directory)
        try Data([0x89, 0x50, 0x00, 0x01]).write(to: directory.appendingPathComponent("image.png"))
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "first"], cwd: directory)
        try write("one\ntwo\n", to: "a.txt", in: directory)
        try write("b\n", to: "b.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "second"], cwd: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let first = PickyReviewRevision.commit(try PickyReviewGitService.listCommits(repository: repository)[1].hash)

        #expect(PickyReviewGitService.listFiles(repository: repository, revision: first).paths == ["a.txt", "image.png"])
        #expect(PickyReviewGitService.readFile(repository: repository, path: "a.txt", revision: first) == .text(lines: ["one"], isTruncated: false))
        #expect(PickyReviewGitService.readFile(repository: repository, path: "a.txt") == .text(lines: ["one", "two"], isTruncated: false))
        #expect(PickyReviewGitService.readFile(repository: repository, path: "image.png", revision: first) == .binary)
        #expect(PickyReviewGitService.readFile(repository: repository, path: "b.txt", revision: first) == .missing)
        #expect(PickyReviewGitService.readFile(repository: repository, path: "../a.txt", revision: first) == .unreadable)
    }

    @Test func anotherBranchAndARunOfCommitsAreReadWithoutCheckingAnythingOut() throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = try makeRepositoryWithOrigin(in: root)
        try git(["checkout", "-b", "other"], cwd: directory)
        try write("one\n", to: "other.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "Other one"], cwd: directory)
        try write("one\ntwo\n", to: "other.txt", in: directory)
        try git(["commit", "-am", "Other two"], cwd: directory)
        try git(["checkout", "main"], cwd: directory)
        try write("base\nmain\n", to: "notes.txt", in: directory)
        try git(["commit", "-am", "Main second"], cwd: directory)
        // Uncommitted work on main, one tracked edit and one new file.
        try write("base\nmain\nwip\n", to: "notes.txt", in: directory)
        try write("new\n", to: "new.txt", in: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        #expect(Set(PickyReviewGitService.listBranches(repository: repository).map(\.name)) == ["main", "other"])

        let other = try PickyReviewGitService.listCommits(repository: repository, branch: "other")
        #expect(other.map(\.subject) == ["Other two", "Other one", "base"])
        #expect(other.map(\.isInBase) == [false, false, true])
        #expect(other.map(\.additions) == [1, 1, 1])

        let otherRun = try PickyReviewGitService.loadDiff(repository: repository, scope: .range(from: other[1].hash, to: other[0].hash))
        #expect(otherRun.files.map(\.path) == ["other.txt"])
        #expect(otherRun.files.map(\.status) == [.added])
        #expect(otherRun.additions == 2)
        #expect(otherRun.numbering.newSide == .commit(other[0].hash))

        // Through the working tree: the commit's line, the edit after it, and the untracked file.
        let main = try PickyReviewGitService.listCommits(repository: repository)
        let toNow = try PickyReviewGitService.loadDiff(repository: repository, scope: .range(from: main[0].hash, to: nil))
        #expect(toNow.files.map(\.path) == ["new.txt", "notes.txt"])
        #expect(toNow.additions == 3)
        #expect(PickyReviewGitService.workingTreeSummary(repository: repository) == PickyReviewWorkingTreeSummary(filesChanged: 2, additions: 2, deletions: 0))
    }

    @Test func theTimelineFollowsFirstParentsSoARunAcrossAMergeDiffsExactlyItsRows() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try write("a\n", to: "a.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try git(["checkout", "-b", "feature"], cwd: directory)
        try write("f1\n", to: "f.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "f1"], cwd: directory)
        try git(["checkout", "main"], cwd: directory)
        try write("m\n", to: "m.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "m1"], cwd: directory)
        try git(["checkout", "feature"], cwd: directory)
        try git(["merge", "--no-ff", "-m", "merge main", "main"], cwd: directory)
        try write("f1\nf2\n", to: "f.txt", in: directory)
        try git(["commit", "-am", "f2"], cwd: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let commits = try PickyReviewGitService.listCommits(repository: repository)

        // The commit merged in from main is not a row; the merge row carries what it brought in.
        #expect(commits.map(\.subject) == ["f2", "merge main", "f1", "base"])
        #expect(try PickyReviewGitService.listCommitHashes(repository: repository) == commits.map(\.hash))
        #expect((commits[1].filesChanged, commits[1].additions, commits[1].deletions) == (1, 1, 0))

        let acrossMerge = try PickyReviewGitService.loadDiff(repository: repository, scope: .range(from: commits[1].hash, to: commits[0].hash))
        #expect(acrossMerge.files.map(\.path) == ["f.txt", "m.txt"])
        #expect(acrossMerge.additions == 2)
        let wholeRun = try PickyReviewGitService.loadDiff(repository: repository, scope: .range(from: commits[2].hash, to: commits[0].hash))
        #expect(wholeRun.files.map(\.path) == ["f.txt", "m.txt"])
        #expect(wholeRun.additions == 3)
    }

    @Test func aBinaryFileCountsAsAChangedFileWithNoLinesAndAMissingCommitIsAnError() throws {
        let directory = try makeRepository()
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data([0x89, 0x50, 0x00, 0x01]).write(to: directory.appendingPathComponent("image.png"))
        try write("one\n", to: "a.txt", in: directory)
        try git(["add", "."], cwd: directory)
        try git(["commit", "-m", "first"], cwd: directory)

        let repository = try #require(PickyReviewGitService.probe(cwd: directory.path))
        let commits = try PickyReviewGitService.listCommits(repository: repository)
        #expect((commits[0].filesChanged, commits[0].additions, commits[0].deletions) == (2, 1, 0))

        let gone = String(repeating: "a", count: 40)
        #expect(throws: PickyReviewLoadError.self) {
            try PickyReviewGitService.loadDiff(repository: repository, scope: .range(from: gone, to: nil))
        }
        #expect(throws: PickyReviewLoadError.self) {
            try PickyReviewGitService.loadDiff(repository: repository, scope: .commit(gone))
        }
        // A root commit still starts from nothing.
        #expect(try PickyReviewGitService.loadDiff(repository: repository, scope: .commit(commits[0].hash)).files.count == 2)
    }

    // MARK: Helpers

    private func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-review-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // Resolve /var → /private/var so Git's top level matches the paths we pass.
        return directory.resolvingSymlinksInPath()
    }

    /// A clone-like repository whose `origin/main` holds one "base" commit.
    private func makeRepositoryWithOrigin(in root: URL) throws -> URL {
        let remote = root.appendingPathComponent("origin.git", isDirectory: true)
        try FileManager.default.createDirectory(at: remote, withIntermediateDirectories: true)
        try git(["init", "--bare", "-b", "main"], cwd: remote)
        let directory = root.appendingPathComponent("work", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try configureRepository(directory)
        try git(["remote", "add", "origin", remote.path], cwd: directory)
        try write("base\n", to: "notes.txt", in: directory)
        try git(["add", "notes.txt"], cwd: directory)
        try git(["commit", "-m", "base"], cwd: directory)
        try git(["push", "origin", "main"], cwd: directory)
        return directory
    }

    private enum FileKind {
        case regular
        case symlink
    }

    /// A regular file with `content`, or a symlink whose target text is `content`.
    private func make(_ kind: FileKind, at relativePath: String, content: String, in directory: URL) throws {
        switch kind {
        case .regular:
            try write(content + "\n", to: relativePath, in: directory)
        case .symlink:
            try FileManager.default.createSymbolicLink(
                atPath: directory.appendingPathComponent(relativePath).path,
                withDestinationPath: content
            )
        }
    }

    private func makeRepository() throws -> URL {
        let directory = try makeTemporaryDirectory()
        try configureRepository(directory)
        return directory
    }

    private func configureRepository(_ directory: URL) throws {
        try git(["init", "-b", "main"], cwd: directory)
        try git(["config", "user.email", "picky@example.com"], cwd: directory)
        try git(["config", "user.name", "Picky Tests"], cwd: directory)
        try git(["config", "commit.gpgsign", "false"], cwd: directory)
    }

    private func write(_ text: String, to relativePath: String, in directory: URL) throws {
        let url = directory.appendingPathComponent(relativePath)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try text.write(to: url, atomically: true, encoding: .utf8)
    }

    private func git(_ arguments: [String], cwd: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git"] + arguments
        process.currentDirectoryURL = cwd
        process.standardOutput = Pipe()
        process.standardError = Pipe()
        try process.run()
        process.waitUntilExit()
        #expect(process.terminationStatus == 0, "git \(arguments.joined(separator: " "))")
    }
}

@MainActor
private final class SentReviews {
    var messages: [String] = []
}
