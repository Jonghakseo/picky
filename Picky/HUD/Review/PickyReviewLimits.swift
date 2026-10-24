//
//  PickyReviewLimits.swift
//  Picky
//
//  What the review window's views still need to know about its reads now that the Host does them.
//  The limits are the Host's (agentd/src/host/repository); the window names them in notices and the
//  truncation checks, so each constant says which Host constant it mirrors.
//

import Foundation

/// Limits of the Host's review answers that the window words in its notices.
nonisolated enum PickyReviewLimits {
    /// `MAX_LISTED_FILES` (plain-files.ts): the file list is cut after this many paths.
    static let maxListedFiles = 50_000
    /// `MAX_FILE_BYTES` (plain-files.ts): a file viewed in the window is cut after this many bytes.
    static let maxFileBytes = 2 * 1024 * 1024
    /// `MAX_UNTRACKED_FILE_BYTES` (plain-files.ts): an untracked file's added lines are cut after this many bytes.
    static let maxUntrackedFileBytes = 1024 * 1024
    /// `MAX_LISTED_COMMITS` (review-queries.ts): the commit list reaches this far back from `HEAD`.
    static let maxListedCommits = 100
}

/// A file of the reviewed folder, as the window opens it in the default app.
nonisolated enum PickyReviewLocalFile {
    /// `relativePath` under `root`, or nil when it would leave the root. A path check only; nothing is read.
    static func resolvedURL(root: String, relativePath: String) -> URL? {
        let rootURL = URL(fileURLWithPath: root).standardizedFileURL
        let candidate = rootURL.appendingPathComponent(relativePath).standardizedFileURL
        guard candidate.path.hasPrefix(rootURL.path + "/") else { return nil }
        return candidate
    }
}
