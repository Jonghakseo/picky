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
    @Test func uncommittedChangesMatchTheHUDChipIncludingUntrackedFiles() async throws {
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

        #expect(diff.files.map(\.path) == ["kept.txt", "notes/new.md", "removed.txt"])
        #expect(diff.files.map(\.status) == [.modified, .added, .deleted])
        #expect(diff.additions == chip.insertions)
        #expect(diff.deletions == chip.deletions)
        #expect(diff.file(path: "notes/new.md")?.hunks.first?.lines.map(\.text) == ["new", "file", "without newline"])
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

    // MARK: Helpers

    private func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-review-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // Resolve /var → /private/var so Git's top level matches the paths we pass.
        return directory.resolvingSymlinksInPath()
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
