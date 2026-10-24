//
//  PickyReviewHostDocuments.swift
//  Picky
//
//  Turns the Host's repository answers (PickyRepositoryProtocol.swift,
//  contracts/repository/README.md) into the models the review window shows.
//  Pure and off the main actor: a large diff is tens of megabytes of text.
//

import Foundation

nonisolated enum PickyReviewHostDocuments {
    // MARK: - Decoding

    /// The answer's JSON as bytes, without building one big `String` first.
    static func data(of answer: PickyRepositoryRawAnswer) -> Data {
        var data = Data()
        data.reserveCapacity(answer.byteCount)
        for part in answer.parts { data.append(contentsOf: part.utf8) }
        return data
    }

    /// An answer that is not the document it should be is the Host's fault, not the folder's.
    static func decode<Document: Decodable & Sendable>(_ type: Document.Type, from data: Data) throws -> PickyRepositoryAnswer<Document> {
        do {
            return try JSONDecoder().decode(PickyRepositoryAnswer<Document>.self, from: data)
        } catch {
            throw PickyReviewLoadError.gitFailed("the answer from Picky's background service could not be read")
        }
    }

    // MARK: - Failures of the question

    /// The question failed inside the document. `folderMissing` is not an error to the caller that asked it (`probe` answers nil).
    static func loadError(code: String) -> PickyReviewLoadError {
        switch code {
        case "notGitRepository": .notGitRepository
        case "noBranchBase": .noBranchBase
        case "resultTooLarge": .resultTooLarge
        case "folderMissing": .gitFailed("the folder no longer exists")
        default: .gitFailed("git could not answer")
        }
    }

    // MARK: - Documents to models

    static func repository(_ document: PickyRepositoryProbeDocument) -> PickyReviewRepository {
        PickyReviewRepository(
            root: document.root,
            isGitRepository: document.isGitRepository,
            branchName: document.branchName,
            baseRef: document.baseRef,
            baseCommit: document.baseCommit
        )
    }

    /// Goes through `PickyReviewDiff`'s own initializer, so the sidebar order and the merging of one path's entries stay as they were.
    static func diff(_ document: PickyRepositoryDiffDocument, scope: PickyReviewScope) throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: try document.files.map(fileDiff), oldSideCommit: document.oldSideCommit)
    }

    static func fileDiff(_ document: PickyRepositoryFileDiffDocument) throws -> PickyReviewFileDiff {
        guard let status = PickyReviewFileStatus(rawValue: document.status) else {
            throw PickyReviewLoadError.gitFailed("the answer from Picky's background service could not be read")
        }
        return PickyReviewFileDiff(
            path: document.path,
            previousPath: document.previousPath,
            status: status,
            isBinary: document.isBinary,
            isTruncated: document.isTruncated,
            isUnreadable: document.isUnreadable,
            oldMode: document.oldMode,
            newMode: document.newMode,
            hunks: document.hunks.map(hunk)
        )
    }

    /// Numbers the lines from the hunk's starts, by marker, as `PickyUnifiedDiffParser` does.
    static func hunk(_ document: PickyRepositoryHunkDocument) -> PickyReviewHunk {
        var oldNumber = document.oldStart
        var newNumber = document.newStart
        var lines: [PickyReviewDiffLine] = []
        lines.reserveCapacity(document.lines.count)
        for line in document.lines {
            // The marker is one ASCII byte, so cutting at the byte keeps a combining mark with the text it belongs to.
            let text = String(decoding: line.utf8.dropFirst(), as: UTF8.self)
            switch line.utf8.first {
            case UInt8(ascii: "+"):
                lines.append(PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: newNumber, text: text))
                newNumber += 1
            case UInt8(ascii: "-"):
                lines.append(PickyReviewDiffLine(kind: .deletion, oldNumber: oldNumber, newNumber: 0, text: text))
                oldNumber += 1
            default:
                lines.append(PickyReviewDiffLine(kind: .context, oldNumber: oldNumber, newNumber: newNumber, text: text))
                oldNumber += 1
                newNumber += 1
            }
        }
        return PickyReviewHunk(header: document.header, lines: lines)
    }

    static func commits(_ document: PickyRepositoryCommitsDocument) -> [PickyReviewCommit] {
        document.commits.map { commit in
            PickyReviewCommit(
                hash: commit.hash,
                shortHash: commit.shortHash,
                subject: commit.subject,
                author: commit.author,
                date: Date(timeIntervalSince1970: TimeInterval(commit.date)),
                isInBase: commit.isInBase,
                filesChanged: commit.filesChanged,
                additions: commit.additions,
                deletions: commit.deletions
            )
        }
    }

    static func branches(_ document: PickyRepositoryBranchesDocument) -> [PickyReviewBranch] {
        document.branches.map { branch in
            PickyReviewBranch(
                name: branch.name,
                tipCommit: branch.tipCommit,
                committerDate: Date(timeIntervalSince1970: TimeInterval(branch.committerDate)),
                worktreePath: branch.worktreePath
            )
        }
    }

    static func workingTreeSummary(_ document: PickyRepositoryWorkingTreeSummaryDocument) -> PickyReviewWorkingTreeSummary {
        PickyReviewWorkingTreeSummary(filesChanged: document.filesChanged, additions: document.additions, deletions: document.deletions)
    }

    static func listing(_ document: PickyRepositoryFilesDocument) -> PickyReviewFileListing {
        PickyReviewFileListing(paths: document.paths, isTruncated: document.isTruncated)
    }

    static func content(_ document: PickyRepositoryFileDocument) throws -> PickyReviewFileContent {
        switch document.state {
        case "text": .text(lines: document.lines ?? [], isTruncated: document.isTruncated ?? false)
        case "binary": .binary
        case "missing": .missing
        case "unreadable": .unreadable
        default: throw PickyReviewLoadError.gitFailed("the answer from Picky's background service could not be read")
        }
    }

    // MARK: - Wire names

    static func wireScope(_ scope: PickyReviewScope) -> PickyRepositoryDiffScope {
        switch scope {
        case .uncommitted: .uncommitted
        case .branch: .branch
        case .commit(let hash): .commit(hash)
        case .range(let from, let to): .range(from: from, to: to)
        }
    }

    static func wireCommit(_ revision: PickyReviewRevision) -> String? {
        if case .commit(let hash) = revision { return hash }
        return nil
    }
}
