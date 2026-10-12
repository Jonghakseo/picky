//
//  PickyReviewGitService.swift
//  Picky
//
//  Reads what the review window shows straight from the Pickle's folder:
//  diffs, the file list, and file contents. It runs Git through the same
//  process helpers and base-ref lookup as the HUD git chip, so the window's
//  totals always match the chip. Every call blocks; run it off the main actor.
//

import Foundation

nonisolated enum PickyReviewLoadError: Error, Equatable, Sendable {
    case notGitRepository
    case noBranchBase
    case gitFailed(String)
}

nonisolated enum PickyReviewGitService {
    /// Review loads are user-initiated but still bounded: a hung hook or filter
    /// must not pin the window in a loading state forever.
    static let commandTimeout: TimeInterval = 30
    /// Matches the HUD chip, which counts at most this many untracked files.
    static let maxUntrackedFiles = PickyGitRepositoryStatus.maxUntrackedFilesScanned
    static let maxUntrackedFileBytes = PickyGitRepositoryStatus.maxUntrackedFileBytes
    static let maxListedFiles = 50_000
    static let maxFileBytes = 2 * 1024 * 1024
    /// A file at a commit larger than this is not read at all; smaller ones over
    /// `maxFileBytes` are read and cut, like a large working-tree file.
    static let maxCommittedFileBytes = 32 * 1024 * 1024
    /// The commit list reaches this far back from `HEAD`.
    static let maxListedCommits = 100
    /// Git's well-known empty tree, used as the base before the first commit.
    static let emptyTreeHash = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    /// Heavy folders skipped when listing a folder that is not a Git repository.
    static let skippedFolderNames: Set<String> = ["node_modules", ".build", "build", "DerivedData", "Pods", ".git"]

    // MARK: - Repository

    static func probe(cwd: String) -> PickyReviewRepository? {
        let folder = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        var isDirectory: ObjCBool = false
        guard !folder.isEmpty, FileManager.default.fileExists(atPath: folder, isDirectory: &isDirectory), isDirectory.boolValue else {
            return nil
        }
        guard let topLevel = output(["rev-parse", "--show-toplevel"], cwd: folder)?
            .trimmingCharacters(in: .whitespacesAndNewlines), !topLevel.isEmpty else {
            return PickyReviewRepository(root: folder, isGitRepository: false, branchName: nil, baseRef: nil, baseCommit: nil)
        }
        let branch = output(["branch", "--show-current"], cwd: topLevel)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let shortHead = output(["rev-parse", "--short", "HEAD"], cwd: topLevel)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = PickyGitRepositoryStatus.branchBase(cwd: topLevel)
        return PickyReviewRepository(
            root: topLevel,
            isGitRepository: true,
            branchName: (branch?.isEmpty == false ? branch : shortHead).flatMap { $0.isEmpty ? nil : $0 },
            baseRef: base.map { displayRef($0.ref, cwd: topLevel) },
            baseCommit: base?.commit
        )
    }

    /// `origin/HEAD` is a pointer; show the branch it points at.
    private static func displayRef(_ ref: String, cwd: String) -> String {
        guard ref == "origin/HEAD",
              let resolved = output(["rev-parse", "--abbrev-ref", ref], cwd: cwd)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !resolved.isEmpty, resolved != ref else { return ref }
        return resolved
    }

    // MARK: - Diff

    static func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) throws -> PickyReviewDiff {
        guard repository.isGitRepository else { throw PickyReviewLoadError.notGitRepository }
        // `target` nil compares against the working tree.
        let base: String
        var target: String?
        switch scope {
        case .uncommitted:
            base = output(["rev-parse", "--verify", "--quiet", "HEAD"], cwd: repository.root)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? emptyTreeHash
        case .branch:
            guard let commit = repository.baseCommit else { throw PickyReviewLoadError.noBranchBase }
            base = commit
        case .commit(let hash):
            // The first parent, so a merge shows what it brought in; a root commit starts from nothing.
            base = output(["rev-parse", "--verify", "--quiet", "\(hash)^"], cwd: repository.root)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? emptyTreeHash
            target = hash
        }
        let patch = try run(
            ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--find-renames", base] + (target.map { [$0] } ?? []) + ["--"],
            cwd: repository.root
        )
        var files = PickyUnifiedDiffParser.parse(patch)
        if target == nil {
            let trackedPaths = Set(files.map(\.path))
            for path in untrackedPaths(root: repository.root) where !trackedPaths.contains(path) {
                files.append(untrackedFileDiff(root: repository.root, path: path))
            }
        }
        files.sort { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
        // `base` is a resolved hash, so comments on removed lines keep naming
        // the commit they were written against after `HEAD` moves.
        return PickyReviewDiff(scope: scope, files: files, oldSideCommit: base)
    }

    // MARK: - Commits

    /// The most recent commits on `HEAD`, newest first. Commits the branch base
    /// already has are marked so the list can tell new work from history.
    static func listCommits(repository: PickyReviewRepository) throws -> [PickyReviewCommit] {
        guard repository.isGitRepository else { throw PickyReviewLoadError.notGitRepository }
        guard output(["rev-parse", "--verify", "--quiet", "HEAD"], cwd: repository.root) != nil else { return [] }
        let raw = try run(
            ["log", "--max-count=\(maxListedCommits)", "--no-color", "--format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1e", "HEAD", "--"],
            cwd: repository.root
        )
        var newOnBranch: Set<Substring>?
        if let base = repository.baseCommit {
            let ahead = output(["rev-list", "--max-count=\(maxListedCommits)", "\(base)..HEAD"], cwd: repository.root) ?? ""
            newOnBranch = Set(ahead.split(separator: "\n"))
        }
        return raw.split(separator: "\u{1e}").compactMap { record in
            let fields = record.trimmingCharacters(in: .newlines).split(separator: "\u{1f}", maxSplits: 4, omittingEmptySubsequences: false)
            guard fields.count == 5, !fields[0].isEmpty else { return nil }
            return PickyReviewCommit(
                hash: String(fields[0]),
                shortHash: String(fields[1]),
                subject: String(fields[4]),
                author: String(fields[2]),
                date: Date(timeIntervalSince1970: TimeInterval(fields[3]) ?? 0),
                isInBase: newOnBranch.map { !$0.contains(fields[0]) } ?? false
            )
        }
    }

    private static func untrackedPaths(root: String) -> [String] {
        let raw = output(["ls-files", "--others", "--exclude-standard", "-z"], cwd: root) ?? ""
        return Array(PickyGitRepositoryStatus.parseNullSeparatedPaths(raw).prefix(maxUntrackedFiles))
    }

    private static func untrackedFileDiff(root: String, path: String) -> PickyReviewFileDiff {
        let absolute = URL(fileURLWithPath: root).appendingPathComponent(path).path
        switch PickyGitRepositoryStatus.untrackedFileContent(at: absolute) {
        case .unreadable:
            return PickyReviewFileDiff(path: path, status: .added, hunks: [])
        case .binary:
            return PickyReviewFileDiff(path: path, status: .added, isBinary: true, hunks: [])
        case .text(let data, let isTruncated):
            return PickyUnifiedDiffParser.addedFileDiff(
                path: path,
                text: String(decoding: data, as: UTF8.self),
                isTruncated: isTruncated
            )
        }
    }

    // MARK: - Files

    static func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision = .workingTree) -> PickyReviewFileListing {
        if repository.isGitRepository, case .commit(let hash) = revision {
            let raw = output(["-c", "core.quotePath=false", "ls-tree", "-r", "-z", "--name-only", hash], cwd: repository.root) ?? ""
            let paths = PickyGitRepositoryStatus.parseNullSeparatedPaths(raw)
            let kept = Array(paths.prefix(maxListedFiles)).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            return PickyReviewFileListing(paths: kept, isTruncated: paths.count > maxListedFiles)
        }
        if repository.isGitRepository {
            let raw = output(["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd: repository.root) ?? ""
            var seen = Set<String>()
            var paths: [String] = []
            for path in PickyGitRepositoryStatus.parseNullSeparatedPaths(raw) where seen.insert(path).inserted {
                paths.append(path)
            }
            let isTruncated = paths.count > maxListedFiles
            let kept = Array(paths.prefix(maxListedFiles)).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            return PickyReviewFileListing(paths: kept, isTruncated: isTruncated)
        }
        return listFolder(root: repository.root)
    }

    private static func listFolder(root: String) -> PickyReviewFileListing {
        let rootURL = URL(fileURLWithPath: root).standardizedFileURL
        guard let enumerator = FileManager.default.enumerator(
            at: rootURL,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles, .skipsPackageDescendants]
        ) else {
            return PickyReviewFileListing(paths: [], isTruncated: false)
        }
        var paths: [String] = []
        var isTruncated = false
        let prefixLength = rootURL.path.count + 1
        for case let url as URL in enumerator {
            let isDirectory = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            if isDirectory {
                if skippedFolderNames.contains(url.lastPathComponent) { enumerator.skipDescendants() }
                continue
            }
            guard paths.count < maxListedFiles else {
                isTruncated = true
                break
            }
            let path = url.standardizedFileURL.path
            guard path.count > prefixLength else { continue }
            paths.append(String(path.dropFirst(prefixLength)))
        }
        return PickyReviewFileListing(paths: paths.sorted { $0.localizedStandardCompare($1) == .orderedAscending }, isTruncated: isTruncated)
    }

    /// Reads a file under `repository.root`, from the working tree or as it was
    /// in a commit. Paths that escape the root are refused.
    static func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision = .workingTree) -> PickyReviewFileContent {
        guard resolvedURL(root: repository.root, relativePath: path) != nil else { return .unreadable }
        if case .commit(let hash) = revision {
            return readCommittedFile(root: repository.root, hash: hash, path: path)
        }
        guard let url = resolvedURL(root: repository.root, relativePath: path) else { return .unreadable }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) else { return .missing }
        // The name stays inside the root, but a symlink on the way may not.
        guard isInside(root: repository.root, path: url.path) else { return .unreadable }
        guard !isDirectory.boolValue, let read = readPrefix(url: url, limit: maxFileBytes) else { return .unreadable }
        return textContent(read.data, isTruncated: read.isTruncated)
    }

    /// Whether the existing file at `path` is inside `root` once every
    /// symlink is followed.
    private static func isInside(root: String, path: String) -> Bool {
        guard let realRoot = realPath(root), let real = realPath(path) else { return false }
        return real == realRoot || real.hasPrefix(realRoot.hasSuffix("/") ? realRoot : realRoot + "/")
    }

    private static func realPath(_ path: String) -> String? {
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }

    private static func readCommittedFile(root: String, hash: String, path: String) -> PickyReviewFileContent {
        let object = "\(hash):\(path)"
        guard output(["cat-file", "-t", object], cwd: root)?.trimmingCharacters(in: .whitespacesAndNewlines) == "blob" else {
            return .missing
        }
        guard let size = output(["cat-file", "-s", object], cwd: root).flatMap({ Int($0.trimmingCharacters(in: .whitespacesAndNewlines)) }),
              size <= maxCommittedFileBytes,
              let data = try? runData(["cat-file", "blob", object], cwd: root) else {
            return .unreadable
        }
        return textContent(data.prefix(maxFileBytes), isTruncated: data.count > maxFileBytes)
    }

    private static func textContent(_ data: Data, isTruncated: Bool) -> PickyReviewFileContent {
        if data.prefix(8_000).contains(0) { return .binary }
        var lines = String(decoding: data, as: UTF8.self).components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        return .text(
            lines: lines.map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 },
            isTruncated: isTruncated
        )
    }

    static func resolvedURL(root: String, relativePath: String) -> URL? {
        let rootURL = URL(fileURLWithPath: root).standardizedFileURL
        let candidate = rootURL.appendingPathComponent(relativePath).standardizedFileURL
        guard candidate.path.hasPrefix(rootURL.path + "/") else { return nil }
        return candidate
    }

    private static func readPrefix(url: URL, limit: Int) -> (data: Data, isTruncated: Bool)? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: limit + 1) else { return (Data(), false) }
        return data.count > limit ? (data.prefix(limit), true) : (data, false)
    }

    // MARK: - Git

    private static func output(_ arguments: [String], cwd: String) -> String? {
        try? run(arguments, cwd: cwd)
    }

    private static func runData(_ arguments: [String], cwd: String) throws -> Data {
        let process = Process()
        PickyGitRepositoryStatus.configureBackgroundGitProbeProcess(process, arguments: arguments, cwd: cwd)
        let outputPipe = Pipe()
        let errorPipe = Pipe()
        process.standardOutput = outputPipe
        process.standardError = errorPipe
        switch PickyGitRepositoryStatus.runProcessWithTimeoutData(process, timeout: commandTimeout, outputPipe: outputPipe, errorPipe: errorPipe) {
        case .failure(let message):
            throw PickyReviewLoadError.gitFailed(message)
        case .success(let exitCode, let stdout, let stderr):
            guard exitCode == 0 else {
                let message = String(decoding: stderr, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                throw PickyReviewLoadError.gitFailed(message.isEmpty ? "git exited with \(exitCode)" : message)
            }
            return stdout
        }
    }

    /// Git prints file contents and names as they are on disk. Bytes that are
    /// not UTF-8 become U+FFFD instead of emptying the whole output.
    private static func run(_ arguments: [String], cwd: String) throws -> String {
        String(decoding: try runData(arguments, cwd: cwd), as: UTF8.self)
    }
}
