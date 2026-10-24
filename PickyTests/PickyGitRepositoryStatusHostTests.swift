//
//  PickyGitRepositoryStatusHostTests.swift
//  PickyTests
//
//  The HUD chip asks the Host (docs/multi-platform-plan.md, section 7, step 3a-4).
//  What the user sees must not change: every summary the Host can answer (30 recorded from today's Swift git
//  code) reads into the same chip, and a Host that does not answer never blanks a chip.
//

import Foundation
import Testing
@testable import Picky

struct PickyGitRepositoryStatusHostTests {
    /// Answers the questions of one scripted Host: a document, or a failure of the command.
    private final class FakeHost: PickyRepositoryQuerying, @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [Result<String, Error>]
        private(set) var asked: [String] = []

        init(answers: [Result<String, Error>] = []) {
            self.answers = answers
        }

        func answer(cwd: String, query: PickyRepositoryQuery, fingerprintOnly: Bool, timeout: Duration) async throws -> PickyRepositoryRawAnswer {
            let next: Result<String, Error> = lock.withLock {
                asked.append(cwd)
                return answers.isEmpty ? .failure(PickyRepositoryQueryError.disconnected) : answers.removeFirst()
            }
            return PickyRepositoryRawAnswer(parts: [try next.get()], fingerprint: "f")
        }
    }

    private struct Recorded {
        let scenario: String
        let step: Int
        let document: [String: Any]
    }

    private func recordedSummaries() throws -> [Recorded] {
        var recorded: [Recorded] = []
        for url in try fixtureURLs(in: "contracts/repository/scenarios") {
            let scenario = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
            let steps = try #require(scenario["steps"] as? [[String: Any]])
            for (index, step) in steps.enumerated() {
                guard let query = step["query"] as? [String: Any], query["kind"] as? String == "summary",
                      let expect = step["expect"] as? [String: Any] else { continue }
                recorded.append(Recorded(scenario: url.deletingPathExtension().lastPathComponent, step: index, document: expect))
            }
        }
        return recorded
    }

    private func canonical(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }

    private func text(_ document: [String: Any]) throws -> String {
        try canonical(document)
    }

    private static func status(name: String = "work", branch: String = "main", ahead: Int = 0) -> PickyGitRepositoryStatus {
        PickyGitRepositoryStatus(
            repositoryName: name, branchName: branch, hasUncommittedChanges: false, insertions: 0, deletions: 0,
            branchDiff: nil, aheadCount: ahead, behindCount: 0, remoteWebURL: nil, branchWebURL: nil
        )
    }

    // MARK: - The chip

    /// Every recorded answer that holds a chip reads into one and writes back as recorded: a count, a link, or the branch total
    /// that the conversion drops or changes shows up here with no git and no Host involved.
    @Test func everyRecordedSummaryBecomesTheSameChip() async throws {
        var checked = 0
        for recorded in try recordedSummaries() where recorded.document["error"] == nil {
            let host = FakeHost(answers: [.success(try text(recorded.document))])
            let result = await PickyGitRepositoryStatusHostLoader.load(cwd: "/work", queries: host)
            guard case .status(let status?) = result else {
                Issue.record("\(recorded.scenario) step \(recorded.step) gave no chip")
                continue
            }
            #expect(try canonical(PickyRepositoryOracleDocuments.summaryDocument(status)) == canonical(recorded.document), "\(recorded.scenario) step \(recorded.step)")
            checked += 1
        }
        #expect(checked > 20)
    }

    @Test func aFolderThatIsNoRepositoryOrIsGoneHasNoChip() async throws {
        for code in ["notGitRepository", "folderMissing"] {
            let host = FakeHost(answers: [.success(try text(PickyRepositoryOracleDocuments.failure("summary", code)))])
            guard case .status(nil) = await PickyGitRepositoryStatusHostLoader.load(cwd: "/work", queries: host) else {
                Issue.record("\(code) should mean no chip")
                continue
            }
        }
    }

    @Test func aRelativeFolderIsNeverAskedAboutAndHasNoChip() async {
        let host = FakeHost()
        guard case .status(nil) = await PickyGitRepositoryStatusHostLoader.load(cwd: "work", queries: host) else {
            Issue.record("a relative folder has no chip")
            return
        }
        #expect(host.asked.isEmpty)
    }

    /// The chip survives a Host that does not answer: through the real refresh cache, the last value is kept and the next refresh asks again.
    @Test func aHostThatDoesNotAnswerKeepsTheLastChipAndTheNextRefreshAsksAgain() async throws {
        let first = Self.status(name: "first")
        let second = Self.status(name: "second")
        let host = FakeHost(answers: [
            .success(try text(PickyRepositoryOracleDocuments.summaryDocument(first))),
            .failure(PickyRepositoryQueryError.disconnected),
            .success("{ not the document"),
            .success(try text(PickyRepositoryOracleDocuments.failure("summary", "gitFailed"))),
            .success(try text(PickyRepositoryOracleDocuments.summaryDocument(second))),
        ])
        let clock = TestClock()
        let cache = PickyGitRepositoryStatusRefreshCache(clock: { clock.now }, resultLoader: { cwd in
            await PickyGitRepositoryStatusHostLoader.load(cwd: cwd, queries: host)
        })

        #expect(await cache.load(cwd: "/work", maximumAge: 5) == first)
        for _ in 0..<3 {
            clock.now += 6
            #expect(await cache.load(cwd: "/work", maximumAge: 5) == first, "a failed refresh keeps the chip")
            #expect(cache.cached(cwd: "/work") == first)
        }
        clock.now += 6
        #expect(await cache.load(cwd: "/work", maximumAge: 5) == second)
        #expect(host.asked.count == 5, "every refresh after the failures asked again")
    }

    @Test func aHostThatNeverAnsweredLeavesNoChipAndTheFolderIsAskedAgain() async throws {
        let status = Self.status()
        let host = FakeHost(answers: [.failure(PickyRepositoryQueryError.disconnected), .success(try text(PickyRepositoryOracleDocuments.summaryDocument(status)))])
        let cache = PickyGitRepositoryStatusRefreshCache(resultLoader: { cwd in
            await PickyGitRepositoryStatusHostLoader.load(cwd: cwd, queries: host)
        })
        #expect(await cache.load(cwd: "/work", maximumAge: .greatestFiniteMagnitude) == nil)
        #expect(await cache.load(cwd: "/work", maximumAge: .greatestFiniteMagnitude) == status, "the failure was not remembered as 'no chip'")
    }
}

private final class TestClock: @unchecked Sendable {
    var now: TimeInterval = 100
}
