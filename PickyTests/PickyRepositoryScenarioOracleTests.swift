//
//  PickyRepositoryScenarioOracleTests.swift
//  PickyTests
//
//  TEMPORARY. Step 3a-2 of docs/multi-platform-plan.md moves the Mac's git review work into the
//  Host in TypeScript. The scenarios in contracts/repository/ record what today's Swift code
//  (PickyGitRepositoryStatus, PickyReviewGitService, PickyUnifiedDiffParser) answers for seeded
//  repositories, and this file replays them against that Swift code. The TypeScript service must
//  pass the same files. The file is deleted together with the Swift git code in step 3a-3/3a-4.
//
//  Each scenario is a list of steps: build steps change a temporary repository, query steps ask
//  one question and carry the recorded answer. contracts/repository/README.md is the format.
//  On any mismatch the actual answers are written to a temporary folder and the test fails with
//  that path, so a new expectation is recorded by running, then reading the value against the
//  Swift source before committing it.
//

import CryptoKit
import Foundation
import Testing
@testable import Picky

private let repositoryScenarioNames = [
    "ahead-behind",
    "basic-working-tree",
    "binary-files",
    "branch-scope-origin-head",
    "branch-scope-origin-main-only",
    "branches-and-worktrees",
    "commit-and-range-scopes",
    "crlf-and-no-newline",
    "detached-head",
    "empty-repository",
    "file-reads",
    "large-untracked-file",
    "many-untracked-files",
    "missing-folder",
    "no-base-ref",
    "non-utf8-content",
    "not-a-repository",
    "quoted-paths",
    "remote-urls",
    "rename-and-mode-change",
    "subfolder-cwd",
    "type-change-symlink",
    "unreadable-untracked-file",
    "untracked-nested-repository",
    "untracked-symlinks",
]

struct PickyRepositoryScenarioOracleTests {
    /// Every scenario file is replayed here, so one added for the TypeScript service cannot go unchecked.
    @Test func everyScenarioFileIsExercised() throws {
        let names = try scenarioDirectory().map(\.lastPathComponent).sorted()
        #expect(names == repositoryScenarioNames.map { "\($0).json" })
    }

    @Test(arguments: repositoryScenarioNames)
    @MainActor
    func todaysSwiftImplementationGivesTheRecordedAnswers(name: String) throws {
        let url = try #require(try scenarioDirectory().first { $0.lastPathComponent == "\(name).json" })
        let runner = try RepositoryScenarioRunner(url: url)
        defer { runner.cleanUp() }
        try runner.run()
    }

    private func scenarioDirectory() throws -> [URL] {
        var directory = URL(fileURLWithPath: #filePath)
        while directory.pathComponents.count > 1 {
            directory.deleteLastPathComponent()
            let candidate = directory.appendingPathComponent("contracts/repository/scenarios", isDirectory: true)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try FileManager.default.contentsOfDirectory(at: candidate, includingPropertiesForKeys: nil)
                    .filter { $0.pathExtension == "json" }
            }
        }
        return []
    }
}

private struct ScenarioFailure: Error, CustomStringConvertible {
    let description: String
}

@MainActor
private final class RepositoryScenarioRunner {
    private let name: String
    private let steps: [[String: Any]]
    private let repositoryKind: String
    private let scenarioPlatforms: [String]?
    private let parent: URL
    private let root: URL
    private let emptyConfig: URL
    private let errorLog: URL
    private var labels: [String: (hash: String, short: String)] = [:]
    private var clock = 1_700_000_000
    private var results: [[String: Any]] = []
    private var mismatches: [Int] = []

    /// Settings that change diff, status, or log output, pinned so a developer's own git
    /// configuration cannot change an answer. The code under test inherits the process environment.
    private static let pinnedConfig: [(String, String)] = [
        ("user.name", "Picky Fixture"), ("user.email", "fixture@example.com"),
        ("commit.gpgsign", "false"), ("tag.gpgsign", "false"),
        ("core.hooksPath", "/dev/null"), ("core.autocrlf", "false"), ("core.safecrlf", "false"),
        ("core.eol", "lf"), ("core.quotePath", "true"), ("core.abbrev", "7"),
        ("core.fsmonitor", "false"), ("core.untrackedCache", "false"),
        ("core.excludesFile", "/dev/null"), ("core.attributesFile", "/dev/null"),
        ("core.precomposeUnicode", "true"), ("core.filemode", "true"), ("core.symlinks", "true"),
        ("diff.noprefix", "false"), ("diff.mnemonicPrefix", "false"), ("diff.renames", "true"),
        ("diff.algorithm", "myers"), ("diff.context", "3"), ("diff.interHunkContext", "0"),
        ("diff.indentHeuristic", "true"), ("diff.relative", "false"), ("diff.ignoreSubmodules", "none"),
        ("diff.submodule", "short"), ("diff.wsErrorHighlight", "none"),
        ("status.showUntrackedFiles", "normal"), ("status.branch", "false"), ("status.short", "false"),
        ("log.showSignature", "false"), ("log.showRoot", "true"), ("log.follow", "false"),
        ("log.decorate", "no"), ("log.abbrevCommit", "false"),
        ("color.ui", "never"), ("gc.auto", "0"), ("advice.detachedHead", "false"),
    ]

    init(url: URL) throws {
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
        let scenario = try #require(object as? [String: Any])
        name = url.deletingPathExtension().lastPathComponent
        steps = try #require(scenario["steps"] as? [[String: Any]])
        repositoryKind = scenario["repository"] as? String ?? "repository"
        scenarioPlatforms = scenario["platforms"] as? [String]
        let folderName = scenario["folderName"] as? String ?? "work"
        // realpath (not `resolvingSymlinksInPath`, which turns /private/var back into /var) so
        // Git's top level and the paths in the answers read the same as the paths built here.
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("picky-repository-scenario", isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        let unique = base.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: unique, withIntermediateDirectories: true)
        parent = URL(fileURLWithPath: try #require(realpath(unique.path, nil).map { String(cString: $0) }), isDirectory: true)
        root = parent.appendingPathComponent(folderName, isDirectory: true)
        emptyConfig = parent.appendingPathComponent(".empty-gitconfig")
        errorLog = parent.appendingPathComponent(".git-stderr")
        try Data().write(to: emptyConfig)
        try Data().write(to: errorLog)
    }

    func cleanUp() {
        // Worktrees and clones live inside `parent`, so removing it removes them too.
        try? FileManager.default.removeItem(at: parent)
    }

    func run() throws {
        switch repositoryKind {
        case "none": break
        case "plain": try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        default:
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            try git(["init", "-q", "-b", "main"], in: root)
            for (key, value) in Self.pinnedConfig { try git(["config", key, value], in: root) }
        }
        for (index, step) in steps.enumerated() {
            // This file only runs on macOS, which is the platform `platforms: ["darwin"]` names.
            guard appliesHere(scenarioPlatforms), appliesHere(step["platforms"] as? [String]) else { continue }
            if step["query"] != nil {
                try runQuery(step, index: index)
            } else {
                try perform(step, index: index)
            }
        }
        guard mismatches.isEmpty else {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picky-repository-scenario-actual", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appendingPathComponent("\(name).json")
            let data = try JSONSerialization.data(
                withJSONObject: ["scenario": name, "results": results],
                options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            )
            try data.write(to: file)
            throw ScenarioFailure(description: "\(name): steps \(mismatches) differ from the recorded answers. Actual answers: \(file.path)")
        }
    }

    private func appliesHere(_ platforms: [String]?) -> Bool {
        platforms?.contains("darwin") ?? true
    }

    // MARK: - Build steps

    private func perform(_ step: [String: Any], index: Int) throws {
        let op = step["op"] as? String ?? ""
        switch op {
        case "write":
            let url = try fileURL(step)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            if let base64 = step["base64"] as? String {
                try Data(base64Encoded: base64).unwrap("step \(index): bad base64").write(to: url)
            } else {
                try Data((step["text"] as? String ?? "").utf8).write(to: url)
            }
        case "generate":
            let url = try fileURL(step)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let size = try (step["bytes"] as? Int).unwrap("step \(index): bytes")
            let pattern = Array((step["line"] as? String ?? "0123456789abcdef\n").utf8)
            var bytes = [UInt8](repeating: 0, count: size)
            for position in 0..<size { bytes[position] = pattern[position % pattern.count] }
            try Data(bytes).write(to: url)
        case "writeMany":
            let pattern = try (step["pattern"] as? String).unwrap("step \(index): pattern")
            let count = try (step["count"] as? Int).unwrap("step \(index): count")
            let text = Data((step["text"] as? String ?? "x\n").utf8)
            for number in 0..<count {
                let url = resolve(String(format: pattern, number))
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try text.write(to: url)
            }
        case "symlink":
            let url = try fileURL(step)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.createSymbolicLink(
                atPath: url.path,
                withDestinationPath: substitute(try (step["target"] as? String).unwrap("step \(index): target"))
            )
        case "chmod":
            let mode = try (step["mode"] as? String).flatMap { Int($0, radix: 8) }.unwrap("step \(index): mode")
            try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: try fileURL(step).path)
        case "hide":
            // The macOS hidden flag (UF_HIDDEN), which `~/Library` has; `chflags hidden`.
            var url = try fileURL(step)
            var values = URLResourceValues()
            values.isHidden = true
            try url.setResourceValues(values)
        case "mkdir":
            try FileManager.default.createDirectory(at: try fileURL(step), withIntermediateDirectories: true)
        case "remove":
            try FileManager.default.removeItem(at: try fileURL(step))
        case "rename":
            let from = resolve(try (step["from"] as? String).unwrap("step \(index): from"))
            let to = resolve(try (step["to"] as? String).unwrap("step \(index): to"))
            try FileManager.default.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: from, to: to)
        case "git":
            let arguments = try (step["args"] as? [String]).unwrap("step \(index): args").map(substitute)
            let directory = (step["in"] as? String).map(resolve) ?? root
            clock += 60
            try git(arguments, in: directory)
            try label(step, in: directory)
        case "commit":
            let directory = (step["in"] as? String).map(resolve) ?? root
            clock += 60
            try git(["add", "-A"], in: directory)
            try git(["commit", "-q", "--allow-empty", "-m", step["message"] as? String ?? "commit"], in: directory)
            try label(step, in: directory)
        default:
            throw ScenarioFailure(description: "\(name): step \(index) has no known op: \(op)")
        }
    }

    private func label(_ step: [String: Any], in directory: URL) throws {
        guard let label = step["label"] as? String else { return }
        let hash = try git(["rev-parse", "HEAD"], in: directory).trimmingCharacters(in: .whitespacesAndNewlines)
        let short = try git(["rev-parse", "--short", "HEAD"], in: directory).trimmingCharacters(in: .whitespacesAndNewlines)
        labels[label] = (hash, short)
    }

    private func fileURL(_ step: [String: Any]) throws -> URL {
        resolve(try (step["path"] as? String).unwrap("step path"))
    }

    /// A path in a step: absolute after placeholder substitution, or relative to the repository root.
    private func resolve(_ path: String) -> URL {
        let text = substitute(path)
        return text.hasPrefix("/") ? URL(fileURLWithPath: text) : root.appendingPathComponent(text)
    }

    private func substitute(_ text: String) -> String {
        var result = text
            .replacingOccurrences(of: "$ROOT", with: root.path)
            .replacingOccurrences(of: "$ORIGIN", with: parent.appendingPathComponent("origin.git").path)
            .replacingOccurrences(of: "$PARENT", with: parent.path)
        for (label, value) in labels.sorted(by: { $0.key.count > $1.key.count }) {
            result = result
                .replacingOccurrences(of: "$\(label):short", with: value.short)
                .replacingOccurrences(of: "$\(label)", with: value.hash)
        }
        return result
    }

    @discardableResult
    private func git(_ arguments: [String], in directory: URL) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git"] + arguments
        process.currentDirectoryURL = directory
        var environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("GIT_") }
        environment["GIT_CONFIG_NOSYSTEM"] = "1"
        environment["GIT_CONFIG_GLOBAL"] = emptyConfig.path
        environment["GIT_TERMINAL_PROMPT"] = "0"
        environment["GIT_AUTHOR_NAME"] = "Picky Fixture"
        environment["GIT_AUTHOR_EMAIL"] = "fixture@example.com"
        environment["GIT_COMMITTER_NAME"] = "Picky Fixture"
        environment["GIT_COMMITTER_EMAIL"] = "fixture@example.com"
        environment["GIT_AUTHOR_DATE"] = "\(clock) +0000"
        environment["GIT_COMMITTER_DATE"] = "\(clock) +0000"
        process.environment = environment
        let output = Pipe()
        process.standardOutput = output
        let errorHandle = try FileHandle(forWritingTo: errorLog)
        defer { try? errorHandle.close() }
        try errorHandle.truncate(atOffset: 0)
        process.standardError = errorHandle
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            let message = (try? String(contentsOf: errorLog, encoding: .utf8)) ?? ""
            throw ScenarioFailure(description: "\(name): git \(arguments.joined(separator: " ")) failed: \(message)")
        }
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: - Query steps

    private func runQuery(_ step: [String: Any], index: Int) throws {
        let query = try (step["query"] as? [String: Any]).unwrap("step \(index): query")
        let cwdText = step["cwd"] as? String ?? ""
        let cwd = cwdText.isEmpty ? root.path : resolve(cwdText).path
        var document = try answer(query, cwd: cwd)
        if step["digest"] as? Bool == true { document = digest(document) as? [String: Any] ?? document }
        let actual = placeholders(document) as? [String: Any] ?? document
        results.append(["step": index, "query": query, "cwd": cwdText, "actual": actual])
        let expected = step["expect"] as? [String: Any] ?? [:]
        if canonical(pathsInNFC(actual)) != canonical(pathsInNFC(expected)) { mismatches.append(index) }
    }

    /// Paths compare after NFC normalization (contracts/repository/README.md, "Paths compare after NFC"):
    /// Foundation's folder walk returns decomposed names where the Host's walk returns the stored form,
    /// and APFS treats both as one name. Only the comparison changes; the recorded actual stays as is.
    private func pathsInNFC(_ document: [String: Any]) -> [String: Any] {
        var result = document
        func nfc(_ text: String) -> String { text.precomposedStringWithCanonicalMapping }
        if document["kind"] as? String == "files", let paths = document["paths"] as? [String] {
            result["paths"] = PickyRepositoryOracleDocuments.bytewiseSorted(paths.map(nfc))
        }
        if document["kind"] as? String == "diff", let files = document["files"] as? [[String: Any]] {
            let normalized = files.map { file -> [String: Any] in
                var copy = file
                if let path = file["path"] as? String { copy["path"] = nfc(path) }
                if let previous = file["previousPath"] as? String { copy["previousPath"] = nfc(previous) }
                return copy
            }
            result["files"] = PickyRepositoryOracleDocuments.bytewiseSorted(normalized, by: "path")
        }
        return result
    }

    private func canonical(_ value: Any) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    private func answer(_ query: [String: Any], cwd: String) throws -> [String: Any] {
        let kind = try (query["kind"] as? String).unwrap("query kind")
        if kind == "summary" {
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: cwd, isDirectory: &isDirectory), isDirectory.boolValue else {
                return PickyRepositoryOracleDocuments.failure(kind, "folderMissing")
            }
            guard let status = PickyGitRepositoryStatus.loadSynchronously(cwd: cwd) else {
                return PickyRepositoryOracleDocuments.failure(kind, "notGitRepository")
            }
            return PickyRepositoryOracleDocuments.summaryDocument(status)
        }

        guard let repository = PickyReviewGitService.probe(cwd: cwd) else { return PickyRepositoryOracleDocuments.failure(kind, "folderMissing") }
        switch kind {
        case "probe":
            return PickyRepositoryOracleDocuments.probeDocument(repository)
        case "diff":
            let scope = try diffScope(try (query["scope"] as? [String: Any]).unwrap("diff scope"))
            do {
                let diff = try PickyReviewGitService.loadDiff(repository: repository, scope: scope)
                return PickyRepositoryOracleDocuments.diffDocument(diff)
            } catch let error as PickyReviewLoadError {
                return PickyRepositoryOracleDocuments.failure(kind, PickyRepositoryOracleDocuments.code(error))
            }
        case "commits", "commitHashes":
            let branch = query["branch"] as? String
            do {
                if kind == "commitHashes" {
                    return PickyRepositoryOracleDocuments.commitHashesDocument(try PickyReviewGitService.listCommitHashes(repository: repository, branch: branch))
                }
                let commits = try PickyReviewGitService.listCommits(repository: repository, branch: branch)
                return PickyRepositoryOracleDocuments.commitsDocument(commits)
            } catch let error as PickyReviewLoadError {
                return PickyRepositoryOracleDocuments.failure(kind, PickyRepositoryOracleDocuments.code(error))
            }
        case "branches":
            return PickyRepositoryOracleDocuments.branchesDocument(PickyReviewGitService.listBranches(repository: repository))
        case "workingTreeSummary":
            guard let summary = PickyReviewGitService.workingTreeSummary(repository: repository) else {
                return PickyRepositoryOracleDocuments.failure(kind, repository.isGitRepository ? "gitFailed" : "notGitRepository")
            }
            return PickyRepositoryOracleDocuments.workingTreeSummaryDocument(summary)
        case "files":
            let listing = PickyReviewGitService.listFiles(repository: repository, revision: try revision(query["revision"]))
            return PickyRepositoryOracleDocuments.filesDocument(listing)
        case "file":
            let path = try (query["path"] as? String).unwrap("file path")
            let content = PickyReviewGitService.readFile(repository: repository, path: path, revision: try revision(query["revision"]))
            return PickyRepositoryOracleDocuments.fileDocument(content)
        default:
            throw ScenarioFailure(description: "\(name): unknown query kind \(kind)")
        }
    }

    private func diffScope(_ scope: [String: Any]) throws -> PickyReviewScope {
        switch scope["kind"] as? String {
        case "uncommitted": return .uncommitted
        case "branch": return .branch
        case "commit": return .commit(substitute(try (scope["hash"] as? String).unwrap("commit hash")))
        case "range":
            return .range(
                from: substitute(try (scope["from"] as? String).unwrap("range from")),
                to: (scope["to"] as? String).map(substitute)
            )
        default: throw ScenarioFailure(description: "\(name): unknown scope \(scope)")
        }
    }

    private func revision(_ value: Any?) throws -> PickyReviewRevision {
        guard let value = value as? [String: Any], value["kind"] as? String == "commit" else { return .workingTree }
        return .commit(substitute(try (value["hash"] as? String).unwrap("revision hash")))
    }

    // MARK: - Documents

    /// Replaces each `lines` array by its count and a SHA-256 of the lines joined with "\n", so a
    /// large file can be pinned without storing it.
    private func digest(_ value: Any) -> Any {
        if let dictionary = value as? [String: Any] {
            var result: [String: Any] = [:]
            for (key, element) in dictionary {
                if key == "lines", let lines = element as? [String] {
                    let hash = SHA256.hash(data: Data(lines.joined(separator: "\n").utf8))
                    result[key] = ["count": lines.count, "sha256": hash.map { String(format: "%02x", $0) }.joined()]
                } else {
                    result[key] = digest(element)
                }
            }
            return result
        }
        if let array = value as? [Any] { return array.map(digest) }
        return value
    }

    /// Turns this run's paths and commit hashes into the placeholders the scenario files use.
    private func placeholders(_ value: Any) -> Any {
        if let dictionary = value as? [String: Any] { return dictionary.mapValues(placeholders) }
        if let array = value as? [Any] { return array.map(placeholders) }
        guard let text = value as? String else { return value }
        for (label, hashes) in labels {
            if text == hashes.hash { return "$\(label)" }
            if text == hashes.short { return "$\(label):short" }
        }
        return text
            .replacingOccurrences(of: root.path, with: "$ROOT")
            .replacingOccurrences(of: parent.path, with: "$PARENT")
    }
}

private extension Optional {
    func unwrap(_ message: String) throws -> Wrapped {
        guard let value = self else { throw ScenarioFailure(description: message) }
        return value
    }
}

/// The recorded answer documents of contracts/repository/README.md, built from the review models. The oracle runner
/// writes today's Swift answers with these; the Host loader's conversion tests read a recorded document into the models
/// and write it back with the same functions, so both directions share one definition of the format.
enum PickyRepositoryOracleDocuments {
    static func summaryDocument(_ status: PickyGitRepositoryStatus) -> [String: Any] {
        var document: [String: Any] = [
            "kind": "summary",
            "repositoryName": status.repositoryName,
            "branchName": status.branchName,
            "hasUncommittedChanges": status.hasUncommittedChanges,
            "insertions": status.insertions,
            "deletions": status.deletions,
            "aheadCount": status.aheadCount,
            "behindCount": status.behindCount,
        ]
        if let branchDiff = status.branchDiff {
            document["branchDiff"] = ["insertions": branchDiff.insertions, "deletions": branchDiff.deletions]
        }
        if let url = status.remoteWebURL { document["remoteWebURL"] = url.absoluteString }
        if let url = status.branchWebURL { document["branchWebURL"] = url.absoluteString }
        return document
    }

    static func probeDocument(_ repository: PickyReviewRepository) -> [String: Any] {
        var document: [String: Any] = ["kind": "probe", "root": repository.root, "isGitRepository": repository.isGitRepository]
        if let value = repository.branchName { document["branchName"] = value }
        if let value = repository.baseRef { document["baseRef"] = value }
        if let value = repository.baseCommit { document["baseCommit"] = value }
        return document
    }

    static func diffDocument(_ diff: PickyReviewDiff) -> [String: Any] {
        ["kind": "diff", "oldSideCommit": diff.oldSideCommit, "files": bytewiseSorted(diff.files.map(fileDiffDocument), by: "path")]
    }

    static func fileDiffDocument(_ file: PickyReviewFileDiff) -> [String: Any] {
        var document: [String: Any] = ["path": file.path]
        if let previous = file.previousPath { document["previousPath"] = previous }
        document["status"] = file.status.rawValue
        document["isBinary"] = file.isBinary
        document["isTruncated"] = file.isTruncated
        document["isUnreadable"] = file.isUnreadable
        if let mode = file.oldMode { document["oldMode"] = mode }
        if let mode = file.newMode { document["newMode"] = mode }
        document["hunks"] = file.hunks.map { hunk -> [String: Any] in
            let ranges = PickyUnifiedDiffParser.hunkRanges(in: hunk.header)
            return [
                "header": hunk.header,
                "oldStart": ranges.oldStart,
                "newStart": ranges.newStart,
                "lines": hunk.lines.map { line in
                    let marker = switch line.kind {
                    case .addition: "+"
                    case .deletion: "-"
                    case .context: " "
                    }
                    return marker + line.text
                },
            ]
        }
        document["additions"] = file.additions
        document["deletions"] = file.deletions
        return document
    }

    static func commitsDocument(_ commits: [PickyReviewCommit]) -> [String: Any] {
        ["kind": "commits", "commits": commits.map(commitDocument)]
    }

    static func commitHashesDocument(_ hashes: [String]) -> [String: Any] {
        ["kind": "commitHashes", "hashes": hashes]
    }

    static func branchesDocument(_ branches: [PickyReviewBranch]) -> [String: Any] {
        let documents = branches.map { branch -> [String: Any] in
            var document: [String: Any] = [
                "name": branch.name,
                "tipCommit": branch.tipCommit,
                "committerDate": Int(branch.committerDate.timeIntervalSince1970),
            ]
            if let path = branch.worktreePath { document["worktreePath"] = path }
            return document
        }
        return ["kind": "branches", "branches": documents]
    }

    static func workingTreeSummaryDocument(_ summary: PickyReviewWorkingTreeSummary) -> [String: Any] {
        ["kind": "workingTreeSummary", "filesChanged": summary.filesChanged, "additions": summary.additions, "deletions": summary.deletions]
    }

    static func filesDocument(_ listing: PickyReviewFileListing) -> [String: Any] {
        ["kind": "files", "paths": bytewiseSorted(listing.paths), "isTruncated": listing.isTruncated]
    }

    static func fileDocument(_ content: PickyReviewFileContent) -> [String: Any] {
        switch content {
        case .text(let lines, let isTruncated): ["kind": "file", "state": "text", "lines": lines, "isTruncated": isTruncated]
        case .binary: ["kind": "file", "state": "binary"]
        case .missing: ["kind": "file", "state": "missing"]
        case .unreadable: ["kind": "file", "state": "unreadable"]
        }
    }

    static func commitDocument(_ commit: PickyReviewCommit) -> [String: Any] {
        [
            "hash": commit.hash,
            "shortHash": commit.shortHash,
            "subject": commit.subject,
            "author": commit.author,
            "date": Int(commit.date.timeIntervalSince1970),
            "isInBase": commit.isInBase,
            "filesChanged": commit.filesChanged,
            "additions": commit.additions,
            "deletions": commit.deletions,
        ]
    }

    static func bytewiseSorted(_ paths: [String]) -> [String] {
        paths.sorted { Array($0.utf8).lexicographicallyPrecedes(Array($1.utf8)) }
    }

    static func bytewiseSorted(_ documents: [[String: Any]], by key: String) -> [[String: Any]] {
        documents.sorted {
            Array(($0[key] as? String ?? "").utf8).lexicographicallyPrecedes(Array(($1[key] as? String ?? "").utf8))
        }
    }

    static func failure(_ kind: String, _ code: String) -> [String: Any] {
        ["kind": kind, "error": ["code": code]]
    }

    static func code(_ error: PickyReviewLoadError) -> String {
        switch error {
        case .notGitRepository: "notGitRepository"
        case .noBranchBase: "noBranchBase"
        case .gitFailed: "gitFailed"
        case .resultTooLarge: "resultTooLarge"
        case .hostUnavailable: "hostUnavailable"
        }
    }
}
