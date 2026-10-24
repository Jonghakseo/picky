//
//  PickyReviewHostLoader.swift
//  Picky
//
//  The review window's reads, answered by the Host instead of by git processes of the app
//  (docs/multi-platform-plan.md, section 7, step 3a-3). Each `PickyReviewLoading` method is one
//  repository query; the answer's document becomes today's models (`PickyReviewHostDocuments`).
//
//  Every question after the probe names the repository by the probe's answer (its root as the folder, `PickyRepositoryFacts`
//  for the rest), so the Host starts no git to find it again. The window's open sequence asks seven questions in a row.
//
//  The 10 second change check asks the Host for fingerprints instead of whole documents. The loader
//  remembers the fingerprint of each full answer it returned, together with the value it built from
//  it, so a fingerprint is trusted only for the very value the window shows. One loader serves one
//  review store.
//

import Foundation

nonisolated final class PickyReviewHostLoader: PickyReviewLoading, @unchecked Sendable {
    /// How long the app waits for one query before it gives up and tells the Host to stop.
    ///
    /// The Host ends every git command at its own 30 second limit (`REVIEW_TIMEOUT_MS`) and answers `gitFailed`, and it answers
    /// `repositoryUnavailable` when its worker dies, so these are backstops for a Host that stops answering, not budgets for slow
    /// git. A query is a few git commands in a row: the small kinds run at most a couple of long ones, so twice the Host's limit;
    /// a diff also reads up to 500 untracked files and moves up to 64 MiB, so four times.
    enum TimeLimit {
        static let small: Duration = .seconds(60)
        static let large: Duration = .seconds(120)
    }

    private struct Key: Hashable {
        let root: String
        let query: PickyRepositoryQuery
    }

    /// A full answer's fingerprint and the value built from it.
    private struct Remembered<Value: Equatable & Sendable>: Sendable {
        let fingerprint: String
        let value: Value
    }

    /// The latest full answer of each kind, which is all the window shows at once. Older ones could never be trusted again, and
    /// keeping them would grow with every scope, revision, and file the reviewer opened.
    private struct Memory {
        var diff: (key: Key, answer: Remembered<PickyReviewDiff>)?
        var listing: (key: Key, answer: Remembered<PickyReviewFileListing>)?
        var file: (key: Key, answer: Remembered<PickyReviewFileContent>)?
    }

    private let queries: any PickyRepositoryQuerying
    private let timings: PickyReviewHostTimings
    private let lock = NSLock()
    private var memory = Memory()

    init(queries: any PickyRepositoryQuerying, log: @escaping @Sendable (String) -> Void = { _ in }) {
        self.queries = queries
        self.timings = PickyReviewHostTimings(log: log)
    }

    // MARK: - PickyReviewLoading

    func probe(cwd: String) async throws -> PickyReviewRepository? {
        try await probe(cwd: cwd, tag: .load)
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        try await loadDiff(repository: repository, scope: scope, tag: .load)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] {
        try await listCommits(repository: repository, branch: nil)
    }

    func listCommits(repository: PickyReviewRepository, branch: String?) async throws -> [PickyReviewCommit] {
        let answer = try await ask(PickyRepositoryCommitsDocument.self, cwd: repository.root, query: .commits(branch: branch, repository: repository.facts), tag: .load, limit: TimeLimit.small)
        return PickyReviewHostDocuments.commits(answer.document)
    }

    func listCommitHashes(repository: PickyReviewRepository, branch: String?) async throws -> [String] {
        try await listCommitHashes(repository: repository, branch: branch, tag: .load)
    }

    func listBranches(repository: PickyReviewRepository) async -> [PickyReviewBranch] {
        guard let answer = try? await ask(PickyRepositoryBranchesDocument.self, cwd: repository.root, query: .branches(repository: repository.facts), tag: .load, limit: TimeLimit.small) else {
            return []
        }
        return PickyReviewHostDocuments.branches(answer.document)
    }

    func workingTreeSummary(repository: PickyReviewRepository) async -> PickyReviewWorkingTreeSummary? {
        guard let answer = try? await ask(
            PickyRepositoryWorkingTreeSummaryDocument.self, cwd: repository.root, query: .workingTreeSummary(repository: repository.facts), tag: .load, limit: TimeLimit.small
        ) else { return nil }
        return PickyReviewHostDocuments.workingTreeSummary(answer.document)
    }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        await listFiles(repository: repository, revision: revision, tag: .load)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        await readFile(repository: repository, path: path, revision: revision, tag: .load)
    }

    func loadSequenceFinished() {
        timings.flush(.load)
    }

    func releaseRememberedAnswers() {
        withLock { memory = Memory() }
    }

    // MARK: - Change check

    /// Same five things as `PickyReviewChangeCheck.differs`, but the three large ones are compared by fingerprint when this
    /// loader remembers the answer behind what the window shows. Without that (nothing remembered, or the window shows something
    /// else) it loads the whole answer and compares values, as the default check does.
    func hasChanges(since shown: PickyReviewShownContent, cwd: String) async -> Bool {
        let changed = await checkForChanges(since: shown, cwd: cwd)
        timings.flush(.check, result: changed ? "changed" : "same")
        return changed
    }

    private func checkForChanges(since shown: PickyReviewShownContent, cwd: String) async -> Bool {
        let probed: PickyReviewRepository?
        do { probed = try await probe(cwd: cwd, tag: .check) } catch { return false } // not knowing is not a change
        guard let repository = probed else { return true }
        if repository != shown.repository { return true }
        if repository.isGitRepository {
            // Commits' changes are fixed; new or rewritten history is not. The hashes are small, so they are compared by value.
            if let commits = shown.commits,
               let current = try? await listCommitHashes(repository: repository, branch: shown.branch, tag: .check),
               current != commits.map(\.hash) {
                return true
            }
            if shown.scope.revision == .workingTree, let diff = shown.diff, await diffChanged(shown: diff, repository: repository, scope: shown.scope) {
                return true
            }
        }
        let revision = shown.filesRevision
        if let listing = shown.listing, await listingChanged(shown: listing, repository: repository, revision: revision) { return true }
        if let file = shown.openFile, await fileChanged(shown: file, repository: repository, revision: revision) { return true }
        return false
    }

    private func diffChanged(shown: PickyReviewDiff, repository: PickyReviewRepository, scope: PickyReviewScope) async -> Bool {
        let query = PickyRepositoryQuery.diff(PickyReviewHostDocuments.wireScope(scope), repository: repository.facts)
        let key = Key(root: repository.root, query: query)
        if let remembered = withLock({ memory.diff.flatMap { $0.key == key ? $0.answer : nil } }), remembered.value == shown {
            guard let fingerprint = await fingerprint(cwd: repository.root, query: query, limit: TimeLimit.large) else { return false }
            return fingerprint != remembered.fingerprint
        }
        guard let current = try? await loadDiff(repository: repository, scope: scope, tag: .check) else { return false }
        return current != shown
    }

    private func listingChanged(shown: PickyReviewFileListing, repository: PickyReviewRepository, revision: PickyReviewRevision) async -> Bool {
        let query = PickyRepositoryQuery.files(commit: PickyReviewHostDocuments.wireCommit(revision), repository: repository.facts)
        let key = Key(root: repository.root, query: query)
        if let remembered = withLock({ memory.listing.flatMap { $0.key == key ? $0.answer : nil } }), remembered.value == shown {
            guard let fingerprint = await fingerprint(cwd: repository.root, query: query, limit: TimeLimit.large) else { return false }
            return fingerprint != remembered.fingerprint
        }
        return await listFiles(repository: repository, revision: revision, tag: .check) != shown
    }

    private func fileChanged(shown: PickyReviewShownFile, repository: PickyReviewRepository, revision: PickyReviewRevision) async -> Bool {
        let query = PickyRepositoryQuery.file(path: shown.path, commit: PickyReviewHostDocuments.wireCommit(revision), repository: repository.facts)
        let key = Key(root: repository.root, query: query)
        if let remembered = withLock({ memory.file.flatMap { $0.key == key ? $0.answer : nil } }), remembered.value == shown.content {
            guard let fingerprint = await fingerprint(cwd: repository.root, query: query, limit: TimeLimit.large) else { return false }
            return fingerprint != remembered.fingerprint
        }
        return await readFile(repository: repository, path: shown.path, revision: revision, tag: .check) != shown.content
    }

    /// The Host's fingerprint of an answer, without the answer. Nil when it could not be had: the caller reports no change then.
    private func fingerprint(cwd: String, query: PickyRepositoryQuery, limit: Duration) async -> String? {
        let started = ContinuousClock.now
        do {
            let raw = try await queries.answer(cwd: cwd, query: query, fingerprintOnly: true, timeout: limit)
            timings.record(.check, name: "\(query.kindName).fingerprint", asked: started.duration(to: .now), decoded: .zero, bytes: raw.byteCount)
            return raw.fingerprint
        } catch {
            timings.failed(.check, name: "\(query.kindName).fingerprint", error: error)
            return nil
        }
    }

    // MARK: - Reads shared by the load sequence and the change check

    private func probe(cwd: String, tag: PickyReviewHostTimings.Tag) async throws -> PickyReviewRepository? {
        let folder = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        // The Host reads a relative folder against its own, which is never what a Pickle's folder means.
        guard folder.hasPrefix("/") else { return nil }
        timings.noteFolder(folder)
        let answer = try await ask(PickyRepositoryProbeDocument.self, cwd: folder, query: .probe, tag: tag, limit: TimeLimit.small, folderMissingIsAnswer: true)
        guard let document = answer.documentIfPresent else { return nil }
        return PickyReviewHostDocuments.repository(document)
    }

    private func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope, tag: PickyReviewHostTimings.Tag) async throws -> PickyReviewDiff {
        let query = PickyRepositoryQuery.diff(PickyReviewHostDocuments.wireScope(scope), repository: repository.facts)
        let answer = try await ask(PickyRepositoryDiffDocument.self, cwd: repository.root, query: query, tag: tag, limit: TimeLimit.large)
        let diff = try PickyReviewHostDocuments.diff(answer.document, scope: scope)
        if let fingerprint = answer.fingerprint {
            withLock { memory.diff = (Key(root: repository.root, query: query), Remembered(fingerprint: fingerprint, value: diff)) }
        }
        return diff
    }

    private func listCommitHashes(repository: PickyReviewRepository, branch: String?, tag: PickyReviewHostTimings.Tag) async throws -> [String] {
        try await ask(
            PickyRepositoryCommitHashesDocument.self, cwd: repository.root, query: .commitHashes(branch: branch, repository: repository.facts), tag: tag, limit: TimeLimit.small
        ).document.hashes
    }

    private func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision, tag: PickyReviewHostTimings.Tag) async -> PickyReviewFileListing {
        let query = PickyRepositoryQuery.files(commit: PickyReviewHostDocuments.wireCommit(revision), repository: repository.facts)
        guard let answer = try? await ask(PickyRepositoryFilesDocument.self, cwd: repository.root, query: query, tag: tag, limit: TimeLimit.large) else {
            return PickyReviewFileListing(paths: [], isTruncated: false)
        }
        let listing = PickyReviewHostDocuments.listing(answer.document)
        if let fingerprint = answer.fingerprint {
            withLock { memory.listing = (Key(root: repository.root, query: query), Remembered(fingerprint: fingerprint, value: listing)) }
        }
        return listing
    }

    private func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision, tag: PickyReviewHostTimings.Tag) async -> PickyReviewFileContent {
        let query = PickyRepositoryQuery.file(path: path, commit: PickyReviewHostDocuments.wireCommit(revision), repository: repository.facts)
        guard let answer = try? await ask(PickyRepositoryFileDocument.self, cwd: repository.root, query: query, tag: tag, limit: TimeLimit.large),
              let content = try? PickyReviewHostDocuments.content(answer.document) else { return .unreadable }
        if let fingerprint = answer.fingerprint {
            withLock { memory.file = (Key(root: repository.root, query: query), Remembered(fingerprint: fingerprint, value: content)) }
        }
        return content
    }

    // MARK: - One query

    private struct Answered<Document: Decodable & Sendable> {
        /// Nil when the folder does not exist and the caller asked to treat that as an answer.
        let documentIfPresent: Document?
        let fingerprint: String?

        var document: Document { documentIfPresent! }
    }

    /// Asks one question and decodes its document. A failure of the question becomes a `PickyReviewLoadError`, and so does a failure
    /// of the command (the Host refused it, the connection dropped, the time limit passed): `hostUnavailable`, so no internal
    /// error type reaches the window. A cancelled question stays a `CancellationError`: the window replaced it or went away, so
    /// there is nothing to show.
    private func ask<Document: Decodable & Sendable>(
        _ type: Document.Type,
        cwd: String,
        query: PickyRepositoryQuery,
        tag: PickyReviewHostTimings.Tag,
        limit: Duration,
        folderMissingIsAnswer: Bool = false
    ) async throws -> Answered<Document> {
        let started = ContinuousClock.now
        let raw: PickyRepositoryRawAnswer
        do {
            raw = try await queries.answer(cwd: cwd, query: query, fingerprintOnly: false, timeout: limit)
        } catch {
            timings.failed(tag, name: query.kindName, error: error)
            if error is CancellationError || error is PickyReviewLoadError { throw error }
            throw PickyReviewLoadError.hostUnavailable
        }
        let asked = started.duration(to: .now)
        let decodeStarted = ContinuousClock.now
        let answer = try PickyReviewHostDocuments.decode(Document.self, from: PickyReviewHostDocuments.data(of: raw))
        timings.record(tag, name: query.kindName, asked: asked, decoded: decodeStarted.duration(to: .now), bytes: raw.byteCount)
        switch answer {
        case .document(let document):
            return Answered(documentIfPresent: document, fingerprint: raw.fingerprint)
        case .failure(let code):
            if folderMissingIsAnswer, code == "folderMissing" { return Answered(documentIfPresent: nil, fingerprint: nil) }
            throw PickyReviewHostDocuments.loadError(code: code)
        }
    }

    private func withLock<Result>(_ body: () -> Result) -> Result {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }
}

private extension PickyReviewRepository {
    /// What the probe found, sent back with every later question so the Host does not look the repository up again.
    var facts: PickyRepositoryFacts {
        PickyRepositoryFacts(isGitRepository: isGitRepository, baseRef: baseRef, baseCommit: baseCommit)
    }
}

/// How long each query of a load sequence or a change check took, for the field comparison with the old Swift git code.
/// One line per sequence: the kind, the milliseconds to get the answer (plus the milliseconds to decode it), and its size.
/// It names the repository folder and nothing else of the Mac: no other path, no content.
nonisolated final class PickyReviewHostTimings: @unchecked Sendable {
    enum Tag: Hashable { case load, check }

    private struct Entry {
        let name: String
        let asked: Duration
        let decoded: Duration
        let bytes: Int
        let failure: String?
    }

    private let log: @Sendable (String) -> Void
    private let lock = NSLock()
    private var entries: [Tag: [Entry]] = [:]
    private var started: [Tag: ContinuousClock.Instant] = [:]
    private var folder = ""

    init(log: @escaping @Sendable (String) -> Void) {
        self.log = log
    }

    func noteFolder(_ path: String) {
        lock.lock()
        folder = (path as NSString).lastPathComponent
        lock.unlock()
    }

    func record(_ tag: Tag, name: String, asked: Duration, decoded: Duration, bytes: Int) {
        append(tag, Entry(name: name, asked: asked, decoded: decoded, bytes: bytes, failure: nil))
    }

    func failed(_ tag: Tag, name: String, error: Error) {
        append(tag, Entry(name: name, asked: .zero, decoded: .zero, bytes: 0, failure: String(describing: type(of: error))))
    }

    private func append(_ tag: Tag, _ entry: Entry) {
        lock.lock()
        if started[tag] == nil { started[tag] = .now - entry.asked - entry.decoded }
        entries[tag, default: []].append(entry)
        lock.unlock()
    }

    /// Writes the line for what was recorded since the last flush, and starts over. Nothing recorded, nothing written.
    func flush(_ tag: Tag, result: String? = nil) {
        lock.lock()
        let taken = entries.removeValue(forKey: tag) ?? []
        let began = started.removeValue(forKey: tag)
        let folder = folder
        lock.unlock()
        guard !taken.isEmpty, let began else { return }
        let total = began.duration(to: .now)
        let parts = taken.map { entry -> String in
            if let failure = entry.failure { return "\(entry.name)=failed(\(failure))" }
            return "\(entry.name)=\(Self.milliseconds(entry.asked))+\(Self.milliseconds(entry.decoded))ms/\(entry.bytes)B"
        }
        let kind = tag == .load ? "load" : "check"
        log("review \(kind) folder=\(folder) total=\(Self.milliseconds(total))ms queries=\(taken.count) \(parts.joined(separator: " "))" + (result.map { " result=\($0)" } ?? ""))
    }

    private static func milliseconds(_ duration: Duration) -> Int {
        let parts = duration.components
        return Int(parts.seconds * 1000 + parts.attoseconds / 1_000_000_000_000_000)
    }
}
