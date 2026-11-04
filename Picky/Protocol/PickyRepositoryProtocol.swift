//
//  PickyRepositoryProtocol.swift
//  Picky
//
//  Wire models for the repository queries the Host answers (docs/multi-platform-plan.md, section 7,
//  step 3a-3). The Host answers these itself and never forwards them to a daemon. A client opts in by
//  naming `repository` in `registerAppCapabilities`.
//
//  `queryRepository` asks one question about a folder. The answer is that question's JSON document, cut
//  into `repositoryResult` parts: the bodies joined in `part` order are the document, and the final
//  part carries the sha256 of the whole text. A failure of the question is inside the document (an
//  `error.code`); a failure of the command is an `error` event with the command's id. The contract is
//  `agentd/src/host/repository-protocol.ts`; the documents are in `contracts/repository/README.md`.
//
//  Every question but `summary` and `probe` carries what the client's own `probe` answered
//  (`PickyRepositoryFacts`), and its folder is that probe's `root`: the Host starts no git to find the
//  repository again.
//
//  `runRepositoryRemote` runs `git push` or `git pull` in a folder (step 3a-4) and is answered by one
//  `repositoryRemoteResult` (git's exit code and output). Nothing the client does cancels it; only the Host's
//  shutdown ends it.
//
//  Fixtures: contracts/repository-protocol/*.json.
//

import Foundation

// MARK: - Queries

/// What a client's `probe` answered, sent back with every other question so the Host does not look the repository up again.
nonisolated struct PickyRepositoryFacts: Codable, Hashable, Sendable {
    let isGitRepository: Bool
    let baseRef: String?
    let baseCommit: String?
}

/// What a client that takes only a small answer (the phone) asks a `diff` for: see `applyDiffLimits` in the Host. The Mac asks for
/// whole diffs and sends none; the type exists so the fixture in contracts/repository-protocol decodes.
nonisolated struct PickyRepositoryDiffLimits: Codable, Hashable, Sendable {
    let maxFileBytes: Int
    let maxTotalBytes: Int
    let maxFiles: Int
}

/// The question a `queryRepository` command asks. Encodes to the `query` object of the wire command.
nonisolated enum PickyRepositoryQuery: Codable, Hashable, Sendable {
    case summary
    case probe
    case diff(PickyRepositoryDiffScope, repository: PickyRepositoryFacts, limits: PickyRepositoryDiffLimits? = nil)
    /// `branch` is a local branch name; nil is `HEAD`.
    case commits(branch: String?, repository: PickyRepositoryFacts)
    case commitHashes(branch: String?, repository: PickyRepositoryFacts)
    case branches(repository: PickyRepositoryFacts)
    case workingTreeSummary(repository: PickyRepositoryFacts)
    /// `commit` is a full hash; nil is the working tree.
    case files(commit: String?, repository: PickyRepositoryFacts)
    case file(path: String, commit: String?, repository: PickyRepositoryFacts)
    /// The PR badge (step 3a-6). `repositoryURL` is the chip's remote web URL and `branch` its branch; the query's folder is the session's.
    /// It carries no `PickyRepositoryFacts`: the Host runs `gh`, not git.
    case pullRequest(repositoryURL: String, branch: String, artifactURLs: [String])

    /// The wire name, which the timing log also uses.
    var kindName: String {
        switch self {
        case .summary: "summary"
        case .probe: "probe"
        case .diff: "diff"
        case .commits: "commits"
        case .commitHashes: "commitHashes"
        case .branches: "branches"
        case .workingTreeSummary: "workingTreeSummary"
        case .files: "files"
        case .file: "file"
        case .pullRequest: "pullRequest"
        }
    }

    private enum CodingKeys: String, CodingKey { case kind, scope, branch, revision, path, repository, repositoryURL, artifactURLs, limits }
    private enum RevisionKeys: String, CodingKey { case kind, hash }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(kindName, forKey: .kind)
        switch self {
        case .summary, .probe: break
        case .branches(let repository), .workingTreeSummary(let repository): try container.encode(repository, forKey: .repository)
        case .diff(let scope, let repository, let limits):
            try container.encode(scope, forKey: .scope)
            try container.encode(repository, forKey: .repository)
            try container.encodeIfPresent(limits, forKey: .limits)
        case .commits(let branch, let repository), .commitHashes(let branch, let repository):
            try container.encodeIfPresent(branch, forKey: .branch)
            try container.encode(repository, forKey: .repository)
        case .files(let commit, let repository):
            try Self.encodeRevision(commit, in: &container)
            try container.encode(repository, forKey: .repository)
        case .file(let path, let commit, let repository):
            try container.encode(path, forKey: .path)
            try Self.encodeRevision(commit, in: &container)
            try container.encode(repository, forKey: .repository)
        case .pullRequest(let repositoryURL, let branch, let artifactURLs):
            try container.encode(repositoryURL, forKey: .repositoryURL)
            try container.encode(branch, forKey: .branch)
            try container.encode(artifactURLs, forKey: .artifactURLs)
        }
    }

    private static func encodeRevision(_ commit: String?, in container: inout KeyedEncodingContainer<CodingKeys>) throws {
        guard let commit else { return }
        var revision = container.nestedContainer(keyedBy: RevisionKeys.self, forKey: .revision)
        try revision.encode("commit", forKey: .kind)
        try revision.encode(commit, forKey: .hash)
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        func commit() throws -> String? {
            guard container.contains(.revision) else { return nil }
            return try container.nestedContainer(keyedBy: RevisionKeys.self, forKey: .revision).decode(String.self, forKey: .hash)
        }
        func repository() throws -> PickyRepositoryFacts { try container.decode(PickyRepositoryFacts.self, forKey: .repository) }
        switch kind {
        case "summary": self = .summary
        case "probe": self = .probe
        case "diff":
            self = .diff(
                try container.decode(PickyRepositoryDiffScope.self, forKey: .scope),
                repository: try repository(),
                limits: try container.decodeIfPresent(PickyRepositoryDiffLimits.self, forKey: .limits)
            )
        case "commits": self = .commits(branch: try container.decodeIfPresent(String.self, forKey: .branch), repository: try repository())
        case "commitHashes": self = .commitHashes(branch: try container.decodeIfPresent(String.self, forKey: .branch), repository: try repository())
        case "branches": self = .branches(repository: try repository())
        case "workingTreeSummary": self = .workingTreeSummary(repository: try repository())
        case "files": self = .files(commit: try commit(), repository: try repository())
        case "file": self = .file(path: try container.decode(String.self, forKey: .path), commit: try commit(), repository: try repository())
        case "pullRequest":
            self = .pullRequest(
                repositoryURL: try container.decode(String.self, forKey: .repositoryURL),
                branch: try container.decode(String.self, forKey: .branch),
                artifactURLs: try container.decode([String].self, forKey: .artifactURLs)
            )
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "unknown repository query \(kind)")
        }
    }
}

nonisolated enum PickyRepositoryDiffScope: Codable, Hashable, Sendable {
    case uncommitted
    case branch
    case commit(String)
    /// No `to`: through the working tree.
    case range(from: String, to: String?)

    private enum CodingKeys: String, CodingKey { case kind, hash, from, to }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .uncommitted: try container.encode("uncommitted", forKey: .kind)
        case .branch: try container.encode("branch", forKey: .kind)
        case .commit(let hash):
            try container.encode("commit", forKey: .kind)
            try container.encode(hash, forKey: .hash)
        case .range(let from, let to):
            try container.encode("range", forKey: .kind)
            try container.encode(from, forKey: .from)
            try container.encodeIfPresent(to, forKey: .to)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "uncommitted": self = .uncommitted
        case "branch": self = .branch
        case "commit": self = .commit(try container.decode(String.self, forKey: .hash))
        case "range": self = .range(from: try container.decode(String.self, forKey: .from), to: try container.decodeIfPresent(String.self, forKey: .to))
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "unknown diff scope \(kind)")
        }
    }
}

extension PickyCommandEnvelope {
    static func queryRepository(
        cwd: String,
        query: PickyRepositoryQuery,
        fingerprintOnly: Bool = false,
        id: String = "cmd-\(UUID().uuidString)"
    ) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .queryRepository, cwd: cwd)
        command.query = .repository(query)
        command.fingerprintOnly = fingerprintOnly ? true : nil
        return command
    }

    /// Ends one of this client's queries. No acknowledgement comes back, and a query that already ended is not an error.
    static func cancelRepositoryQuery(commandId: String, id: String = "cmd-\(UUID().uuidString)") -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .cancelRepositoryQuery)
        command.commandId = commandId
        return command
    }

    /// `git push` or `git pull` in `cwd`, answered by one `repositoryRemoteResult`. Nothing cancels it but the Host's shutdown.
    static func runRepositoryRemote(cwd: String, action: PickyRepositoryRemoteAction, id: String = "cmd-\(UUID().uuidString)") -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .runRepositoryRemote, cwd: cwd)
        command.action = action.wire
        return command
    }
}

// MARK: - Result parts

/// One part of an answer, sent only to the client that asked.
nonisolated struct PickyRepositoryResultEvent: Decodable, Equatable, Sendable {
    let commandId: String
    /// From 0, in order.
    let part: Int
    let final: Bool
    let body: String
    /// On the final part: the sha256, in hex, of the whole document text.
    let fingerprint: String?
}

/// The end of a `runRepositoryRemote`, sent only to the client that asked. It is not one of the query parts: a push or pull has no document.
nonisolated struct PickyRepositoryRemoteResultEvent: Decodable, Equatable, Sendable {
    let commandId: String
    /// git's own exit status when git ran; -1 when git could not start, ran out of its 300 seconds, or was ended.
    let exitCode: Int
    /// git's stderr then stdout, trimmed. It can hold remote URLs: show or log it only deliberately.
    let output: String
}

nonisolated enum PickyRepositoryRemoteAction: Hashable, Sendable {
    case push, pull

    var wire: PickyCommandAction { self == .push ? .push : .pull }
}

/// The codes of an `error` event that answers a repository command.
nonisolated enum PickyRepositoryCommandErrorCode {
    static let notRegistered = "repositoryNotRegistered"
    static let invalidCommand = "invalidCommand"
    static let unavailable = "repositoryUnavailable"
}

// MARK: - Answer documents

/// An answer is its document or the failure of the question: `{ "kind", "error": { "code" } }`.
nonisolated enum PickyRepositoryAnswer<Document: Decodable & Sendable>: Decodable, Sendable {
    case document(Document)
    case failure(code: String)

    private enum CodingKeys: String, CodingKey { case error }
    private struct Failure: Decodable { let code: String }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if let failure = try container.decodeIfPresent(Failure.self, forKey: .error) {
            self = .failure(code: failure.code)
        } else {
            self = .document(try Document(from: decoder))
        }
    }
}

/// The HUD chip's git summary (`PickyGitRepositoryStatus`).
nonisolated struct PickyRepositorySummaryDocument: Decodable, Equatable, Sendable {
    struct DiffStat: Decodable, Equatable, Sendable {
        let insertions: Int
        let deletions: Int
    }

    let repositoryName: String
    let branchName: String
    let hasUncommittedChanges: Bool
    let insertions: Int
    let deletions: Int
    let aheadCount: Int
    let behindCount: Int
    let branchDiff: DiffStat?
    let remoteWebURL: String?
    let branchWebURL: String?
}

/// The PR badge's answer (`PickyGitHubPullRequestStatus`): the pull request of the branch, absent when there is none.
nonisolated struct PickyRepositoryPullRequestDocument: Decodable, Equatable, Sendable {
    struct PullRequest: Decodable, Equatable, Sendable {
        let number: Int
        let title: String
        let url: String
        /// `draft`, `open`, `merged`, or `closed`.
        let state: String
    }

    let pullRequest: PullRequest?
}

nonisolated struct PickyRepositoryProbeDocument: Decodable, Equatable, Sendable {
    let root: String
    let isGitRepository: Bool
    let branchName: String?
    let baseRef: String?
    let baseCommit: String?
}

nonisolated struct PickyRepositoryDiffDocument: Decodable, Equatable, Sendable {
    let oldSideCommit: String
    let files: [PickyRepositoryFileDiffDocument]
}

nonisolated struct PickyRepositoryFileDiffDocument: Decodable, Equatable, Sendable {
    let path: String
    let previousPath: String?
    let status: String
    let isBinary: Bool
    let isTruncated: Bool
    let isUnreadable: Bool
    let oldMode: String?
    let newMode: String?
    let hunks: [PickyRepositoryHunkDocument]
}

nonisolated struct PickyRepositoryHunkDocument: Decodable, Equatable, Sendable {
    let header: String
    let oldStart: Int
    let newStart: Int
    /// Each line carries its marker: `+`, `-`, or a space for context.
    let lines: [String]
}

nonisolated struct PickyRepositoryCommitsDocument: Decodable, Equatable, Sendable {
    let commits: [PickyRepositoryCommitDocument]
}

nonisolated struct PickyRepositoryCommitDocument: Decodable, Equatable, Sendable {
    let hash: String
    let shortHash: String
    let subject: String
    let author: String
    /// Unix seconds.
    let date: Int
    let isInBase: Bool
    let filesChanged: Int
    let additions: Int
    let deletions: Int
}

nonisolated struct PickyRepositoryCommitHashesDocument: Decodable, Equatable, Sendable {
    let hashes: [String]
}

nonisolated struct PickyRepositoryBranchesDocument: Decodable, Equatable, Sendable {
    let branches: [PickyRepositoryBranchDocument]
}

nonisolated struct PickyRepositoryBranchDocument: Decodable, Equatable, Sendable {
    let name: String
    let tipCommit: String
    /// Unix seconds.
    let committerDate: Int
    let worktreePath: String?
}

nonisolated struct PickyRepositoryWorkingTreeSummaryDocument: Decodable, Equatable, Sendable {
    let filesChanged: Int
    let additions: Int
    let deletions: Int
}

nonisolated struct PickyRepositoryFilesDocument: Decodable, Equatable, Sendable {
    let paths: [String]
    let isTruncated: Bool
}

nonisolated struct PickyRepositoryFileDocument: Decodable, Equatable, Sendable {
    /// `text`, `binary`, `missing`, or `unreadable`.
    let state: String
    let lines: [String]?
    let isTruncated: Bool?
}
