//
//  PickyRepositoryOracleDocuments.swift
//  PickyTests
//
//  Test support for the tests that replay the recorded repository answers (contracts/repository/scenarios) through the
//  app's models: the review window's and the chip's conversions. The recorded answers were written from the Swift git code
//  that step 3a-3c of docs/multi-platform-plan.md deleted; they are the spec now, and the TypeScript runner replays them.
//

import Foundation
@testable import Picky

/// The recorded answer documents of contracts/repository/README.md, built from the review models. The Host loader's
/// conversion tests read a recorded document into the models and write it back with these functions, so both directions
/// share one definition of the format.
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
            let ranges = hunk.ranges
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
