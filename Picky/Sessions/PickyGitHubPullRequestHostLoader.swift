//
//  PickyGitHubPullRequestHostLoader.swift
//  Picky
//
//  The HUD's PR badge, answered by the Host instead of by a `gh` process of the app
//  (docs/multi-platform-plan.md, section 7, step 3a-6). The Host's `pullRequest` query runs `gh pr list` in the session folder and
//  applies the selection rules recorded in contracts/repository/pull-requests.json, so the badge shows what it always showed.
//
//  "No pull request" is an answer: the Host says so when `gh` is missing, fails, or runs out of time, as the app's own run did.
//  A Host that does not answer, or answers something unreadable, says nothing about the branch: the badge keeps what it shows
//  (`LoadResult.unavailable`) and the next refresh asks again.
//

import Foundation

extension PickyGitHubPullRequestStatus {
    /// What one load found. `unavailable` is a load that could not tell (the Host did not answer): the badge and the cache keep
    /// what they hold instead of recording that the branch has no pull request.
    enum LoadResult: Sendable {
        case status(PickyGitHubPullRequestStatus?)
        case unavailable
    }

    nonisolated init?(document: PickyRepositoryPullRequestDocument.PullRequest) {
        guard let url = URL(string: document.url), let state = State(rawValue: document.state) else { return nil }
        self.init(number: document.number, title: document.title, url: url, state: state)
    }
}

nonisolated enum PickyGitHubPullRequestHostLoader {
    /// A backstop for a Host that stops answering. The Host ends `gh` at its own six seconds, but the question waits in the same
    /// lane as the chip's git probes first.
    static let timeLimit: Duration = .seconds(60)

    static func load(
        cwd: String?,
        repositoryURL: URL?,
        branch: String?,
        artifactURLs: [URL],
        queries: any PickyRepositoryQuerying
    ) async -> PickyGitHubPullRequestStatus.LoadResult {
        let folder = cwd?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let head = branch?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // No folder, repository, or branch is no badge, as before. The Host reads a relative folder against its own, which is never
        // what a Pickle's folder means.
        guard folder.hasPrefix("/"), !head.isEmpty, let repositoryURL else { return .status(nil) }
        let raw: PickyRepositoryRawAnswer
        do {
            raw = try await queries.answer(
                cwd: folder,
                query: .pullRequest(repositoryURL: repositoryURL.absoluteString, branch: head, artifactURLs: artifactURLs.map(\.absoluteString)),
                fingerprintOnly: false,
                timeout: timeLimit
            )
        } catch {
            return .unavailable
        }
        guard let answer = try? JSONDecoder().decode(PickyRepositoryAnswer<PickyRepositoryPullRequestDocument>.self, from: PickyReviewHostDocuments.data(of: raw)) else {
            return .unavailable
        }
        switch answer {
        case .document(let document):
            guard let wire = document.pullRequest else { return .status(nil) }
            guard let status = PickyGitHubPullRequestStatus(document: wire) else { return .unavailable }
            return .status(status)
        case .failure(let code):
            return code == "folderMissing" ? .status(nil) : .unavailable
        }
    }
}
