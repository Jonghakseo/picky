//
//  PickyGitRepositoryStatus.swift
//  Picky
//
//  Lightweight git metadata used by the Pickle HUD cards.
//

import Foundation

struct PickyGitRepositoryStatus: Equatable {
    /// The chip's loader asks the Host once the app has wired its connection (`useHost`); without one (tests, previews,
    /// the moments before the connection is wired) it runs git here, as it always did.
    private static let refreshCache = PickyGitRepositoryStatusRefreshCache(resultLoader: { cwd in
        if let queries = PickyGitRepositoryStatusHostSource.shared.queries {
            return await PickyGitRepositoryStatusHostLoader.load(cwd: cwd, queries: queries)
        }
        return await withCheckedContinuation { continuation in
            subprocessQueue.addOperation {
                continuation.resume(returning: .status(loadSynchronously(cwd: cwd)))
            }
        }
    })

    /// Sends the chip's reads and the push and pull buttons to the Host (step 3a-4). Nil goes back to running git in the app.
    static func useHost(_ connection: (any PickyRepositoryQuerying & PickyRepositoryRemoteRunning)?) {
        PickyGitRepositoryStatusHostSource.shared.queries = connection
        PickyGitRepositoryStatusHostSource.shared.remote = connection
    }

    /// Dedicated queue for blocking *background* git/gh subprocess invocations
    /// (HUD status probes, prefetches). Keeping these off Swift's cooperative
    /// pool prevents `Process.waitUntilExit()` from starving the global async
    /// runtime when many Pickles refresh simultaneously. A 2025-05 spin sample
    /// caught 10 cooperative-pool threads stuck in `waitUntilExit`, blocking
    /// MainActor continuations and tripping the main-thread watchdog.
    /// `maxConcurrentOperationCount = 2` lets two repos refresh in parallel
    /// while leaving the cooperative pool free for SwiftUI and daemon I/O work;
    /// `PickyGitHubPullRequestStatus` shares this queue so the cap covers both
    /// `git` and `gh` metadata invocations.
    static let subprocessQueue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "com.jonghakseo.picky.git-subprocess"
        queue.qualityOfService = .utility
        queue.maxConcurrentOperationCount = 2
        return queue
    }()

    /// Dedicated queue for *user-initiated* git commands (push, pull, etc.).
    /// Kept separate from `subprocessQueue` so a deep prefetch backlog cannot
    /// delay something the user just clicked, and so the longer
    /// `userInitiatedSubprocessTimeout` cannot stall background status work.
    static let userInitiatedSubprocessQueue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "com.jonghakseo.picky.git-subprocess.user"
        queue.qualityOfService = .userInitiated
        queue.maxConcurrentOperationCount = 2
        return queue
    }()

    /// Per-subprocess wall-clock budget for *background metadata probes*.
    /// Anything longer is almost always a hung pre-commit hook, lfs lock, or
    /// filter that we should not block on. 5s gives slow monorepos / cold
    /// filesystem caches enough headroom to avoid false-negative HUD blanking
    /// while still bounding the queue-slot hold time.
    static let subprocessTimeout: TimeInterval = 5.0

    /// Per-subprocess wall-clock budget for *user-initiated* git commands like
    /// `git push` / `git pull`. These can legitimately take minutes on slow
    /// networks, initial pushes, LFS uploads, or large pulls, so the
    /// metadata-probe budget would falsely kill them. 5 minutes covers the
    /// realistic worst case while still preventing an infinitely-stuck SSH
    /// auth prompt or filter from pinning a queue slot forever.
    static let userInitiatedSubprocessTimeout: TimeInterval = 300.0

    /// Environment for background git metadata probes. Git documents
    /// `GIT_OPTIONAL_LOCKS=0` as the way for background processes to avoid
    /// optional lock-taking side effects, notably `git status` refreshing the
    /// index and contending with foreground git commands.
    static func backgroundGitProbeEnvironment(
        base: [String: String] = ProcessInfo.processInfo.environment
    ) -> [String: String] {
        var environment = base
        environment["GIT_OPTIONAL_LOCKS"] = "0"
        return environment
    }

    static func configureBackgroundGitProbeProcess(_ process: Process, arguments: [String], cwd: String) {
        configureGitProcess(process, arguments: arguments, cwd: cwd, disablesOptionalLocks: true)
    }

    private static func configureGitProcess(
        _ process: Process,
        arguments: [String],
        cwd: String,
        disablesOptionalLocks: Bool
    ) {
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git", "-C", cwd] + arguments
        if disablesOptionalLocks {
            process.environment = backgroundGitProbeEnvironment()
        }
    }

    /// Line counts for one diff range. `insertions`/`deletions` on the status
    /// itself stay the uncommitted pair every existing caller already reads.
    struct DiffStat: Equatable {
        let insertions: Int
        let deletions: Int

        var isEmpty: Bool { insertions == 0 && deletions == 0 }
    }

    let repositoryName: String
    let branchName: String
    let hasUncommittedChanges: Bool
    let insertions: Int
    let deletions: Int
    /// Everything this branch changed since it forked off the default branch,
    /// working tree included. `nil` when no origin remote or base ref resolves,
    /// which is the only honest answer for a detached or remote-less checkout.
    let branchDiff: DiffStat?
    let aheadCount: Int
    let behindCount: Int
    let remoteWebURL: URL?
    let branchWebURL: URL?

    var repositoryDisplayName: String {
        repositoryName
    }

    var branchDisplayName: String {
        hasUncommittedChanges ? "\(branchName)*" : branchName
    }

    var hasVisibleMetrics: Bool {
        insertions > 0 || deletions > 0 || aheadCount > 0 || behindCount > 0
    }

    static func cached(cwd: String?) -> PickyGitRepositoryStatus? {
        refreshCache.cached(cwd: cwd)
    }

    static func load(cwd: String?, maximumAge: TimeInterval = 0) async -> PickyGitRepositoryStatus? {
        await refreshCache.load(cwd: cwd, maximumAge: maximumAge)
    }

    /// The app's own git run. The Host answers the chip now (`useHost`); this stays for the field comparison, the oracle test,
    /// and the PR badge until step 3a-6, and a later step deletes it.
    static func loadSynchronously(cwd: String?) -> PickyGitRepositoryStatus? {
        let trimmedCwd = cwd?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmedCwd.isEmpty else { return nil }

        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: trimmedCwd, isDirectory: &isDirectory), isDirectory.boolValue else {
            return nil
        }

        guard git(["rev-parse", "--is-inside-work-tree"], cwd: trimmedCwd)?.trimmingCharacters(in: .whitespacesAndNewlines) == "true",
              let topLevel = git(["rev-parse", "--show-toplevel"], cwd: trimmedCwd)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !topLevel.isEmpty else {
            return nil
        }

        // Kept as the raw value so a non-web origin (local path, unusual host)
        // still counts as "has a remote" even when it cannot become a link.
        let originRemoteURL = originRemoteURL(cwd: trimmedCwd)
        let remoteWebURL = originRemoteURL.flatMap(convertRemoteURLToWeb)
        let repositoryName = remoteWebURL.flatMap(remoteRepositoryName(from:)) ?? URL(fileURLWithPath: topLevel).lastPathComponent
        let branchName = currentBranchName(cwd: trimmedCwd)
        let branchWebURL = remoteWebURL.flatMap { makeBranchWebURL(remoteWebURL: $0, branchName: branchName) }
        let statusOutput = git(["status", "--porcelain"], cwd: trimmedCwd) ?? ""
        let diffStats = parseNumstat(git(["diff", "--numstat", "HEAD", "--"], cwd: trimmedCwd, allowsFailure: true) ?? "")
        let untrackedInsertions = countUntrackedTextLines(cwd: trimmedCwd, topLevel: topLevel)
        let position = parseAheadBehind(git(["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], cwd: trimmedCwd, allowsFailure: true) ?? "")
        let branchDiff = loadBranchDiff(
            cwd: trimmedCwd,
            hasOrigin: originRemoteURL != nil,
            untrackedInsertions: untrackedInsertions
        )

        return PickyGitRepositoryStatus(
            repositoryName: repositoryName,
            branchName: branchName,
            hasUncommittedChanges: !statusOutput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            insertions: diffStats.insertions + untrackedInsertions,
            deletions: diffStats.deletions,
            branchDiff: branchDiff,
            aheadCount: position.ahead,
            behindCount: position.behind,
            remoteWebURL: remoteWebURL,
            branchWebURL: branchWebURL
        )
    }

    /// Refs tried, in order, to find where this branch forked from the default
    /// branch. `origin/HEAD` is what `git clone` sets up; the named fallbacks
    /// cover repos where nobody ever ran `git remote set-head`.
    static let branchBaseRefCandidates = ["origin/HEAD", "origin/main", "origin/master"]

    /// Two extra subprocesses per refresh in the common case, so it is skipped
    /// entirely when the repo has no origin rather than burning three failing
    /// `merge-base` calls on every HUD probe.
    private static func loadBranchDiff(cwd: String, hasOrigin: Bool, untrackedInsertions: Int) -> DiffStat? {
        guard hasOrigin, let base = branchBaseCommit(cwd: cwd) else { return nil }
        let stats = parseNumstat(git(["diff", "--numstat", base, "--"], cwd: cwd, allowsFailure: true) ?? "")
        return DiffStat(insertions: stats.insertions + untrackedInsertions, deletions: stats.deletions)
    }

    private static func branchBaseCommit(cwd: String) -> String? {
        branchBase(cwd: cwd)?.commit
    }

    /// The ref and merge-base commit the branch total is measured from. The
    /// review window uses the same lookup so its branch diff matches the chip.
    static func branchBase(cwd: String) -> (ref: String, commit: String)? {
        for ref in branchBaseRefCandidates {
            let base = git(["merge-base", ref, "HEAD"], cwd: cwd, allowsFailure: true)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !base.isEmpty { return (ref, base) }
        }
        return nil
    }

    /// Maximum number of untracked files to scan per `loadSynchronously` call. Above this we
    /// silently truncate so a worktree with thousands of stray build artifacts does not block
    /// the HUD git refresh.
    static let maxUntrackedFilesScanned = 500

    /// Cap each untracked file read at 1 MB. Anything larger is skipped — these are
    /// almost always generated/binary content and not what the +/- pill is trying to surface.
    static let maxUntrackedFileBytes = 1 * 1024 * 1024

    static func countUntrackedTextLines(cwd: String, topLevel: String) -> Int {
        let raw = git(["ls-files", "--others", "--exclude-standard", "-z"], cwd: cwd, allowsFailure: true) ?? ""
        let paths = parseNullSeparatedPaths(raw).prefix(maxUntrackedFilesScanned)
        var total = 0
        for relativePath in paths {
            let absolute = (topLevel as NSString).appendingPathComponent(relativePath)
            if let count = textFileLineCount(at: absolute) {
                total += count
            }
        }
        return total
    }

    static func parseNullSeparatedPaths(_ output: String) -> [String] {
        output.split(separator: "\0", omittingEmptySubsequences: true).map(String.init)
    }

    /// Git calls a file binary when its first 8,000 bytes hold a NUL.
    static let binaryProbeBytes = 8_000

    /// An untracked file as Git would add it. Shared by the HUD chip and the
    /// review window so both count the same lines.
    enum UntrackedFileContent: Equatable {
        /// The bytes Git would store: the file's first `maxUntrackedFileBytes`,
        /// or a symlink's target path. A symlink is never followed, so a link
        /// to a file outside the repository does not expose that file.
        case text(Data, isTruncated: Bool)
        case binary
        case unreadable
    }

    static func untrackedFileContent(at path: String) -> UntrackedFileContent {
        if let target = try? FileManager.default.destinationOfSymbolicLink(atPath: path) {
            return .text(Data(target.utf8), isTruncated: false)
        }
        guard let handle = try? FileHandle(forReadingFrom: URL(fileURLWithPath: path)) else { return .unreadable }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: maxUntrackedFileBytes + 1) else { return .text(Data(), isTruncated: false) }
        if data.prefix(binaryProbeBytes).contains(0) { return .binary }
        return data.count > maxUntrackedFileBytes
            ? .text(data.prefix(maxUntrackedFileBytes), isTruncated: true)
            : .text(data, isTruncated: false)
    }

    /// Returns the number of lines in `path` matching `git diff --numstat` semantics, or
    /// `nil` when the file is binary or unreadable. Only the first
    /// `maxUntrackedFileBytes` are counted.
    static func textFileLineCount(at path: String) -> Int? {
        guard case .text(let data, _) = untrackedFileContent(at: path) else { return nil }
        let newlineCount = data.reduce(0) { $0 + ($1 == 0x0A ? 1 : 0) }
        // Treat a trailing line without a newline as a line, matching how git counts
        // additions for files lacking a final newline.
        if let last = data.last, last != 0x0A { return newlineCount + 1 }
        return newlineCount
    }

    static func makeBranchWebURL(remoteWebURL: URL, branchName: String) -> URL? {
        let trimmedBranchName = branchName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedBranchName.isEmpty else { return nil }
        return remoteWebURL
            .appendingPathComponent("tree", isDirectory: true)
            .appendingPathComponent(trimmedBranchName, isDirectory: false)
    }

    private static func originRemoteURL(cwd: String) -> String? {
        let raw = git(["remote", "get-url", "origin"], cwd: cwd, allowsFailure: true)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return raw.isEmpty ? nil : raw
    }

    static func remoteRepositoryName(from url: URL) -> String? {
        let name = url.deletingPathExtension().lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? nil : name
    }

    static func convertRemoteURLToWeb(_ raw: String) -> URL? {
        var value = raw
        if value.hasSuffix("/") { value.removeLast() }
        if value.lowercased().hasSuffix(".git") { value.removeLast(4) }
        // SSH form: git@host:user/repo or git@host:user/repo.git
        if let atIndex = value.firstIndex(of: "@"), value.contains(":") {
            let prefix = value[..<atIndex]
            // git@ or any user@ — only treat as SSH if the segment after `@` has `:path` form,
            // not a port number. We detect SSH by `host:path` pattern (path starts with letter).
            if !prefix.isEmpty {
                let hostAndPath = value[value.index(after: atIndex)...]
                if let colonIndex = hostAndPath.firstIndex(of: ":") {
                    let host = String(hostAndPath[..<colonIndex])
                    let path = String(hostAndPath[hostAndPath.index(after: colonIndex)...])
                    let firstPathChar = path.first
                    if firstPathChar?.isLetter == true || firstPathChar == "_" || firstPathChar == "~" {
                        return URL(string: "https://\(host)/\(path)")
                    }
                }
            }
        }
        // ssh://git@host/path
        if value.lowercased().hasPrefix("ssh://") {
            let stripped = value.dropFirst("ssh://".count)
            let withoutUser = stripped.split(separator: "@", maxSplits: 1).last.map(String.init) ?? String(stripped)
            return URL(string: "https://\(withoutUser)")
        }
        // https://, http://, git://
        if let url = URL(string: value), let scheme = url.scheme?.lowercased() {
            if scheme == "https" || scheme == "http" {
                return url
            }
            if scheme == "git" {
                let stripped = value.dropFirst("git://".count)
                return URL(string: "https://\(stripped)")
            }
        }
        return nil
    }

    static func parseNumstat(_ output: String) -> (insertions: Int, deletions: Int) {
        output.split(whereSeparator: { $0.isNewline }).reduce(into: (insertions: 0, deletions: 0)) { result, line in
            let fields = line.split(separator: "\t", omittingEmptySubsequences: false)
            guard fields.count >= 2,
                  let insertions = Int(fields[0]),
                  let deletions = Int(fields[1]) else { return }
            result.insertions += insertions
            result.deletions += deletions
        }
    }

    static func parseAheadBehind(_ output: String) -> (ahead: Int, behind: Int) {
        let fields = output.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" })
        guard fields.count >= 2,
              let behind = Int(fields[0]),
              let ahead = Int(fields[1]) else {
            return (ahead: 0, behind: 0)
        }
        return (ahead: ahead, behind: behind)
    }

    private static func currentBranchName(cwd: String) -> String {
        let branch = git(["branch", "--show-current"], cwd: cwd)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !branch.isEmpty { return branch }
        let shortHash = git(["rev-parse", "--short", "HEAD"], cwd: cwd, allowsFailure: true)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return shortHash.isEmpty ? "detached" : shortHash
    }

    private static func git(_ arguments: [String], cwd: String, allowsFailure: Bool = false) -> String? {
        let result = runGitProcess(arguments, cwd: cwd)
        switch result {
        case .failure:
            return nil
        case .success(let exitCode, let stdout, _):
            guard exitCode == 0 || allowsFailure else { return nil }
            return stdout
        }
    }

    enum GitProcessResult {
        case success(exitCode: Int32, stdout: String, stderr: String)
        case failure(message: String)
    }

    /// Raw bytes for callers that must tell text from binary output.
    enum GitProcessDataResult {
        case success(exitCode: Int32, stdout: Data, stderr: Data)
        case failure(message: String)
    }

    private static func runGitProcess(
        _ arguments: [String],
        cwd: String,
        timeout: TimeInterval = subprocessTimeout,
        disablesOptionalLocks: Bool = true
    ) -> GitProcessResult {
        let process = Process()
        configureGitProcess(process, arguments: arguments, cwd: cwd, disablesOptionalLocks: disablesOptionalLocks)

        let outputPipe = Pipe()
        let errorPipe = Pipe()
        process.standardOutput = outputPipe
        process.standardError = errorPipe

        return runProcessWithTimeout(process, timeout: timeout, outputPipe: outputPipe, errorPipe: errorPipe)
    }

    /// Runs `process` with `terminationHandler`-driven completion and a wall-clock
    /// timeout. On timeout the child is sent `SIGTERM`, then `SIGKILL` if it does
    /// not exit promptly, so a hung subprocess cannot pin a queue slot.
    ///
    /// Pipes are drained concurrently on background queues so a child that
    /// produces more output than the pipe buffer (~64 KB) — e.g.
    /// `git status --porcelain` in a repo with thousands of dirty files — does
    /// not deadlock writing into a full buffer and falsely look like a timeout.
    ///
    /// Internal so `PickyGitHubPullRequestStatus.runGHProcess` can reuse the same
    /// timeout + drain semantics for `gh`.
    static func runProcessWithTimeout(_ process: Process, timeout: TimeInterval, outputPipe: Pipe, errorPipe: Pipe) -> GitProcessResult {
        switch runProcessWithTimeoutData(process, timeout: timeout, outputPipe: outputPipe, errorPipe: errorPipe) {
        case .failure(let message):
            return .failure(message: message)
        case .success(let exitCode, let stdout, let stderr):
            return .success(
                exitCode: exitCode,
                stdout: String(data: stdout, encoding: .utf8) ?? "",
                stderr: String(data: stderr, encoding: .utf8) ?? ""
            )
        }
    }

    /// `runProcessWithTimeout` without decoding stdout and stderr as UTF-8.
    static func runProcessWithTimeoutData(_ process: Process, timeout: TimeInterval, outputPipe: Pipe, errorPipe: Pipe) -> GitProcessDataResult {
        let semaphore = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in semaphore.signal() }

        do {
            try process.run()
        } catch {
            return .failure(message: error.localizedDescription)
        }

        // Drain stdout/stderr on background queues so the child cannot block
        // on a full pipe buffer waiting for us to read. Reads return EOF once
        // the child exits (or is killed) and the kernel closes the write-end.
        let drainGroup = DispatchGroup()
        var stdoutData = Data()
        var stderrData = Data()
        let readQueue = DispatchQueue.global(qos: .utility)
        drainGroup.enter()
        readQueue.async {
            stdoutData = outputPipe.fileHandleForReading.readDataToEndOfFile()
            drainGroup.leave()
        }
        drainGroup.enter()
        readQueue.async {
            stderrData = errorPipe.fileHandleForReading.readDataToEndOfFile()
            drainGroup.leave()
        }

        let waitResult = semaphore.wait(timeout: .now() + timeout)
        if waitResult == .timedOut {
            process.terminate()
            if semaphore.wait(timeout: .now() + 0.5) == .timedOut {
                kill(process.processIdentifier, SIGKILL)
                _ = semaphore.wait(timeout: .now() + 0.5)
            }
            // Give the drain reads a moment to observe EOF naturally after the
            // kernel closes the child's pipe write-end.
            if drainGroup.wait(timeout: .now() + 0.5) == .timedOut {
                // A grandchild (ssh helper, filter, hook daemon) may have
                // inherited stdout/stderr and is holding the write-end open,
                // so `readDataToEndOfFile` will never see EOF on its own.
                // Force-close our read-end to interrupt the blocked reads;
                // otherwise each timed-out subprocess leaks a GCD utility
                // thread + Pipe/Data heap and we eventually reproduce the
                // exact thread-exhaustion this patch is meant to prevent.
                try? outputPipe.fileHandleForReading.close()
                try? errorPipe.fileHandleForReading.close()
                _ = drainGroup.wait(timeout: .now() + 0.1)
            }
            let argsForMessage = (process.arguments ?? []).joined(separator: " ")
            return .failure(message: "subprocess timed out after \(timeout)s: \(argsForMessage)")
        }

        // Process exited cleanly — drain reads should resolve near-instantly
        // because the kernel has closed the write-end of both pipes.
        drainGroup.wait()
        return .success(exitCode: process.terminationStatus, stdout: stdoutData, stderr: stderrData)
    }

    struct GitCommandOutcome: Equatable {
        let exitCode: Int32
        let combinedOutput: String
        var isSuccess: Bool { exitCode == 0 }
    }

    static func runCommand(_ arguments: [String], cwd: String) async -> GitCommandOutcome {
        await withCheckedContinuation { continuation in
            userInitiatedSubprocessQueue.addOperation {
                let outcome: GitCommandOutcome
                switch runGitProcess(
                    arguments,
                    cwd: cwd,
                    timeout: userInitiatedSubprocessTimeout,
                    disablesOptionalLocks: false
                ) {
                case .failure(let message):
                    outcome = GitCommandOutcome(exitCode: -1, combinedOutput: message)
                case .success(let exitCode, let stdout, let stderr):
                    let combined = [stderr, stdout]
                        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .filter { !$0.isEmpty }
                        .joined(separator: "\n")
                    outcome = GitCommandOutcome(exitCode: exitCode, combinedOutput: combined)
                }
                continuation.resume(returning: outcome)
            }
        }
    }

    /// A push or pull the user asked for. The Host runs it once the app has wired its connection (`useHost`), otherwise git runs here.
    static func runRemote(_ action: PickyRepositoryRemoteAction, cwd: String) async -> PickyGitRemoteRunResult {
        if let remote = PickyGitRepositoryStatusHostSource.shared.remote {
            return await PickyGitRepositoryStatusHostLoader.runRemote(action: action, cwd: cwd, remote: remote)
        }
        return .finished(await runCommand(action == .push ? ["push"] : ["pull"], cwd: cwd))
    }

    /// Warm the cache for `cwd` so the HUD can render git context on the very first card paint.
    /// No-ops when the cache already has a value or an identical generation is in flight.
    static func prefetchIfNeeded(cwd: String?) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        refreshCache.prefetchIfNeeded(cwd: cwd)
    }

    static func invalidateCache(cwd: String?) {
        refreshCache.invalidate(cwd: cwd)
    }
}
