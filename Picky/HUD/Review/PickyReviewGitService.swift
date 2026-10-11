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
        let base: String
        switch scope {
        case .uncommitted:
            base = output(["rev-parse", "--verify", "--quiet", "HEAD"], cwd: repository.root) == nil ? emptyTreeHash : "HEAD"
        case .branch:
            guard let commit = repository.baseCommit else { throw PickyReviewLoadError.noBranchBase }
            base = commit
        }
        let patch = try run(
            ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--find-renames", base, "--"],
            cwd: repository.root
        )
        var files = PickyUnifiedDiffParser.parse(patch)
        let trackedPaths = Set(files.map(\.path))
        for path in untrackedPaths(root: repository.root) where !trackedPaths.contains(path) {
            files.append(untrackedFileDiff(root: repository.root, path: path))
        }
        files.sort { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
        return PickyReviewDiff(scope: scope, files: files)
    }

    private static func untrackedPaths(root: String) -> [String] {
        let raw = output(["ls-files", "--others", "--exclude-standard", "-z"], cwd: root) ?? ""
        return Array(PickyGitRepositoryStatus.parseNullSeparatedPaths(raw).prefix(maxUntrackedFiles))
    }

    private static func untrackedFileDiff(root: String, path: String) -> PickyReviewFileDiff {
        let url = URL(fileURLWithPath: root).appendingPathComponent(path)
        guard let read = readPrefix(url: url, limit: maxUntrackedFileBytes) else {
            return PickyReviewFileDiff(path: path, status: .added, hunks: [])
        }
        if read.data.prefix(8_000).contains(0) {
            return PickyReviewFileDiff(path: path, status: .added, isBinary: true, hunks: [])
        }
        return PickyUnifiedDiffParser.addedFileDiff(
            path: path,
            text: String(decoding: read.data, as: UTF8.self),
            isTruncated: read.isTruncated
        )
    }

    // MARK: - Files

    static func listFiles(repository: PickyReviewRepository) -> PickyReviewFileListing {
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

    /// Reads a file under `repository.root`. Paths that escape the root are refused.
    static func readFile(repository: PickyReviewRepository, path: String) -> PickyReviewFileContent {
        guard let url = resolvedURL(root: repository.root, relativePath: path) else { return .unreadable }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) else { return .missing }
        guard !isDirectory.boolValue, let read = readPrefix(url: url, limit: maxFileBytes) else { return .unreadable }
        if read.data.prefix(8_000).contains(0) { return .binary }
        var lines = String(decoding: read.data, as: UTF8.self).components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        return .text(
            lines: lines.map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 },
            isTruncated: read.isTruncated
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

    private static func run(_ arguments: [String], cwd: String) throws -> String {
        let process = Process()
        PickyGitRepositoryStatus.configureBackgroundGitProbeProcess(process, arguments: arguments, cwd: cwd)
        let outputPipe = Pipe()
        let errorPipe = Pipe()
        process.standardOutput = outputPipe
        process.standardError = errorPipe
        switch PickyGitRepositoryStatus.runProcessWithTimeout(process, timeout: commandTimeout, outputPipe: outputPipe, errorPipe: errorPipe) {
        case .failure(let message):
            throw PickyReviewLoadError.gitFailed(message)
        case .success(let exitCode, let stdout, let stderr):
            guard exitCode == 0 else {
                let message = stderr.trimmingCharacters(in: .whitespacesAndNewlines)
                throw PickyReviewLoadError.gitFailed(message.isEmpty ? "git exited with \(exitCode)" : message)
            }
            return stdout
        }
    }
}
