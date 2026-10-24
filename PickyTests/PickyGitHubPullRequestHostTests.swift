//
//  PickyGitHubPullRequestHostTests.swift
//  PickyTests
//
//  The HUD's PR badge asks the Host (docs/multi-platform-plan.md, section 7, step 3a-6). What the user sees must not change: the
//  pull request the Host names is the badge, "none" clears it, and a Host that does not answer never blanks a badge that is
//  showing. Which pull request the Host chooses is pinned by contracts/repository/pull-requests.json, not here.
//

import Foundation
import Testing
@testable import Picky

struct PickyGitHubPullRequestHostTests {
    /// Answers the questions of one scripted Host: a document, or a failure of the command.
    private final class FakeHost: PickyRepositoryQuerying, @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [Result<String, Error>]
        private var questions: [(cwd: String, query: PickyRepositoryQuery)] = []

        init(_ answers: [Result<String, Error>]) { self.answers = answers }

        var asked: [(cwd: String, query: PickyRepositoryQuery)] { lock.withLock { questions } }

        func answer(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool, timeout: Duration) async throws -> PickyRepositoryRawAnswer {
            let next: Result<String, Error> = lock.withLock {
                questions.append((cwd, query))
                return answers.isEmpty ? .failure(PickyRepositoryQueryError.disconnected) : answers.removeFirst()
            }
            return PickyRepositoryRawAnswer(parts: [try next.get()], fingerprint: "f")
        }
    }

    private static let repository = URL(string: "https://github.com/acme/product")
    private static let artifact = URL(string: "https://github.com/acme/product/pull/7")!

    private static func document(state: String = "open") -> String {
        #"{"kind":"pullRequest","pullRequest":{"number":7,"state":"\#(state)","title":"Add partner sheets","url":"https://github.com/acme/product/pull/7"}}"#
    }

    private func load(_ host: FakeHost, cwd: String? = "/work/product", repositoryURL: URL? = repository, branch: String? = "feature/x") async -> PickyGitHubPullRequestStatus.LoadResult {
        await PickyGitHubPullRequestHostLoader.load(cwd: cwd, repositoryURL: repositoryURL, branch: branch, artifactURLs: [Self.artifact], queries: host)
    }

    /// What a load found, as text: `unavailable`, `none`, or the pull request's number, state, title and URL.
    private func describe(_ result: PickyGitHubPullRequestStatus.LoadResult) -> String {
        switch result {
        case .unavailable: "unavailable"
        case .status(nil): "none"
        case .status(let status?): "\(status.number) \(status.state.rawValue) \(status.title) \(status.url.absoluteString)"
        }
    }

    // MARK: - The loader

    @Test func theHostNamesThePullRequestTheBadgeShows() async {
        for state in ["draft", "open", "merged", "closed"] {
            let host = FakeHost([.success(Self.document(state: state))])
            #expect(describe(await load(host)) == "7 \(state) Add partner sheets https://github.com/acme/product/pull/7")
        }
    }

    @Test func theQuestionNamesTheSessionFolderTheChipsRepositoryAndBranchAndTheArtifactLinks() async {
        let host = FakeHost([.success(Self.document())])
        _ = await load(host, cwd: "  /work/product \n", branch: " feature/x ")
        #expect(host.asked.count == 1)
        #expect(host.asked.first?.cwd == "/work/product")
        #expect(host.asked.first?.query == .pullRequest(repositoryURL: "https://github.com/acme/product", branch: "feature/x", artifactURLs: ["https://github.com/acme/product/pull/7"]))
    }

    @Test func noPullRequestIsAnAnswerThatClearsTheBadge() async {
        #expect(describe(await load(FakeHost([.success(#"{"kind":"pullRequest"}"#)]))) == "none")
        // A folder that is gone has no badge either, as before.
        #expect(describe(await load(FakeHost([.success(#"{"kind":"pullRequest","error":{"code":"folderMissing"}}"#)]))) == "none")
    }

    @Test func aHostThatDoesNotAnswerSaysNothingAboutTheBranch() async {
        let failures: [Result<String, Error>] = [
            .failure(PickyRepositoryQueryError.disconnected),
            .failure(PickyRepositoryQueryError.timedOut(seconds: 60)),
            .failure(PickyRepositoryQueryError.hostRejected(code: "repositoryUnavailable", message: "worker died")),
            .failure(PickyRepositoryQueryError.sendFailed("closed")),
            .failure(CancellationError()),
            // The Host's worker refused the question or the answer cannot be read.
            .success(#"{"kind":"pullRequest","error":{"code":"gitFailed"}}"#),
            .success(#"{"kind":"pullRequest","error":{"code":"resultTooLarge"}}"#),
            .success("not json"),
            .success(""),
            .success(Self.document(state: "reopened")),
            .success(#"{"kind":"pullRequest","pullRequest":{"number":7}}"#),
        ]
        for failure in failures {
            #expect(describe(await load(FakeHost([failure]))) == "unavailable", "\(failure)")
        }
    }

    @Test func noFolderRepositoryOrBranchIsNoBadgeAndNothingIsAsked() async {
        let host = FakeHost([.success(Self.document())])
        let results = [
            await load(host, cwd: nil),
            await load(host, cwd: "relative/folder"),
            await load(host, repositoryURL: nil),
            await load(host, branch: nil),
            await load(host, branch: "   "),
        ]
        #expect(results.map(describe) == Array(repeating: "none", count: 5))
        #expect(host.asked.isEmpty)
    }

    // MARK: - The badge and its cache

    @Test func theBadgeKeepsItsValueWhenTheHostDoesNotAnswerAndClearsWhenTheHostSaysNone() async {
        let cwd = "/work/badge-\(UUID().uuidString)"
        func ask(_ host: FakeHost?) async -> String {
            describe(await PickyGitHubPullRequestStatus.load(cwd: cwd, repositoryURL: Self.repository, branch: "feature/x", artifactURLs: [], queries: host))
        }
        /// `nil`: nothing cached. `"none"`: the cache remembers there is no pull request. Else the cached number.
        func cached() -> String? {
            guard let entry = PickyGitHubPullRequestStatus.cached(cwd: cwd, repositoryURL: Self.repository, branch: "feature/x") else { return nil }
            return entry.status.map { "\($0.number)" } ?? "none"
        }
        #expect(cached() == nil, "nothing is cached before the first answer")

        #expect(await ask(FakeHost([.success(Self.document())])).hasPrefix("7 open"))
        #expect(cached() == "7")

        // The connection drops: the cache still holds the pull request, and the caller is told to leave the badge alone.
        #expect(await ask(FakeHost([.failure(PickyRepositoryQueryError.disconnected)])) == "unavailable")
        #expect(cached() == "7")
        // No connection at all (tests, previews) records nothing either.
        #expect(await ask(nil) == "unavailable")
        #expect(cached() == "7")

        // The branch has no pull request any more: the badge clears and the cache remembers that.
        #expect(await ask(FakeHost([.success(#"{"kind":"pullRequest"}"#)])) == "none")
        #expect(cached() == "none")
    }
}
