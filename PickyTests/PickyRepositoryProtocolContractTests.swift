//
//  PickyRepositoryProtocolContractTests.swift
//  PickyTests
//
//  The Host's repository messages are defined in agentd/src/host/repository-protocol.ts and pinned by one fixture
//  per message in contracts/repository-protocol/. The TypeScript half is agentd/src/host/repository-protocol.test.ts;
//  this is the Swift half: the bytes the app sends match the fixtures, and the result parts the Host sends decode.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "cancel-repository-query.command.json",
    "query-branches.command.json",
    "query-commit-hashes.command.json",
    "query-commits.command.json",
    "query-diff-branch.command.json",
    "query-diff-commit.command.json",
    "query-diff-limits.command.json",
    "query-diff-range.command.json",
    "query-diff-uncommitted.command.json",
    "query-file.command.json",
    "query-files.command.json",
    "query-fingerprint-only.command.json",
    "query-probe.command.json",
    "query-pull-request.command.json",
    "query-summary.command.json",
    "query-working-tree-summary.command.json",
    "run-repository-remote.command.json",
]
private let eventFixtures = [
    "repository-result-final.event.json",
    "repository-result-fingerprint-only.event.json",
    "repository-remote-result.event.json",
    "repository-result-part.event.json",
]

struct PickyRepositoryProtocolContractTests {
    private static let folder = "/Users/example/work"
    private static let commit = "0123456789abcdef0123456789abcdef01234567"

    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/repository-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot slip past the app.
    @Test func everyFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/repository-protocol").map(\.lastPathComponent)
        #expect(names == (commandFixtures + eventFixtures).sorted())
    }

    private func queries() -> [String: PickyCommandEnvelope] {
        let git = PickyRepositoryFacts(isGitRepository: true, baseRef: nil, baseCommit: nil)
        let based = PickyRepositoryFacts(isGitRepository: true, baseRef: "origin/main", baseCommit: Self.commit)
        func query(_ id: String, _ query: PickyRepositoryQuery, fingerprintOnly: Bool = false) -> PickyCommandEnvelope {
            .queryRepository(cwd: Self.folder, query: query, fingerprintOnly: fingerprintOnly, id: id)
        }
        return [
            "query-summary.command.json": query("repo-cmd-001", .summary),
            "query-probe.command.json": query("repo-cmd-002", .probe),
            "query-diff-uncommitted.command.json": query("repo-cmd-003", .diff(.uncommitted, repository: git)),
            "query-diff-branch.command.json": query("repo-cmd-004", .diff(.branch, repository: based)),
            "query-diff-commit.command.json": query("repo-cmd-005", .diff(.commit(Self.commit), repository: git)),
            "query-diff-range.command.json": query("repo-cmd-006", .diff(.range(from: Self.commit, to: "89abcdef0123456789abcdef0123456789abcdef"), repository: git)),
            "query-diff-limits.command.json": query("repo-cmd-015", .diff(.uncommitted, repository: git, limits: PickyRepositoryDiffLimits(maxFileBytes: 204_800, maxTotalBytes: 2_097_152, maxFiles: 200))),
            "query-commits.command.json": query("repo-cmd-007", .commits(branch: "feature/review", repository: based)),
            "query-commit-hashes.command.json": query("repo-cmd-008", .commitHashes(branch: nil, repository: git)),
            "query-branches.command.json": query("repo-cmd-009", .branches(repository: git)),
            "query-working-tree-summary.command.json": query("repo-cmd-010", .workingTreeSummary(repository: git)),
            "query-files.command.json": query("repo-cmd-011", .files(commit: Self.commit, repository: git)),
            "query-file.command.json": query("repo-cmd-012", .file(path: "src/main.swift", commit: nil, repository: git)),
            "query-fingerprint-only.command.json": query("repo-cmd-013", .workingTreeSummary(repository: git), fingerprintOnly: true),
            "query-pull-request.command.json": query("repo-cmd-014", .pullRequest(repositoryURL: "https://github.com/acme/product", branch: "feature/partner-sheet-sync", artifactURLs: ["https://github.com/acme/product/pull/42"])),
            "cancel-repository-query.command.json": .cancelRepositoryQuery(commandId: "repo-cmd-003", id: "repo-cmd-100"),
            "run-repository-remote.command.json": .runRepositoryRemote(cwd: Self.folder, action: .push, id: "repo-cmd-200"),
        ]
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let built = queries()
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    /// The fixture a client reads back is the command it built: nothing is dropped or renamed on the way in.
    @Test func everyCommandFixtureDecodesToTheCommandTheAppBuilds() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        for (name, command) in queries() {
            #expect(try decoder.decode(PickyCommandEnvelope.self, from: fixtureData(name)) == command, "\(name) did not decode to the built command")
        }
    }

    @Test func resultPartsCarryTheFixtureValues() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        func part(_ name: String) throws -> PickyRepositoryResultEvent {
            let envelope = try decoder.decode(PickyEventEnvelope.self, from: fixtureData(name))
            guard case .repositoryResult(let part) = envelope.event else {
                Issue.record("\(name) is not a repositoryResult")
                throw CancellationError()
            }
            return part
        }

        let first = try part("repository-result-part.event.json")
        #expect(first.commandId == "repo-cmd-003")
        #expect(first.part == 0)
        #expect(!first.final)
        #expect(first.fingerprint == nil)
        #expect(first.body.hasPrefix("{\"files\":[{"))

        let last = try part("repository-result-final.event.json")
        #expect(last.commandId == "repo-cmd-003")
        #expect(last.part == 1)
        #expect(last.final)
        #expect(last.fingerprint == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")

        // The two parts are one JSON document, which is what a caller decodes.
        let document = try #require(try JSONSerialization.jsonObject(with: Data((first.body + last.body).utf8)) as? [String: Any])
        #expect(document["kind"] as? String == "diff")
        #expect(document["oldSideCommit"] as? String == "4b825dc642cb6eb9a060e54bf8d69288fbee4904")

        let only = try part("repository-result-fingerprint-only.event.json")
        #expect(only.commandId == "repo-cmd-013")
        #expect(only.final)
        #expect(only.body.isEmpty)
        #expect(only.fingerprint == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    }

    @Test func theRemoteResultCarriesGitsExitCodeAndOutput() throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData("repository-remote-result.event.json"))
        guard case .repositoryRemoteResult(let result) = envelope.event else {
            Issue.record("not a repositoryRemoteResult")
            return
        }
        #expect(result.commandId == "repo-cmd-200")
        #expect(result.exitCode == 0)
        #expect(result.output == "To example.com:team/work.git\n   4b825dc..e3b0c44  main -> main")
    }

    /// The documents the Host's `pullRequest` query answers (agentd/src/host/repository/pull-request-query.ts): a pull request, or none.
    @Test func thePullRequestAnswerIsADocumentWithOrWithoutAPullRequest() throws {
        func decode(_ text: String) throws -> PickyRepositoryAnswer<PickyRepositoryPullRequestDocument> {
            try JSONDecoder().decode(PickyRepositoryAnswer<PickyRepositoryPullRequestDocument>.self, from: Data(text.utf8))
        }
        guard case .document(let found) = try decode(#"{"kind":"pullRequest","pullRequest":{"number":7,"state":"draft","title":"Add partner sheets","url":"https://github.com/acme/product/pull/7"}}"#) else {
            Issue.record("not a document")
            return
        }
        #expect(found.pullRequest == PickyRepositoryPullRequestDocument.PullRequest(number: 7, title: "Add partner sheets", url: "https://github.com/acme/product/pull/7", state: "draft"))
        guard case .document(let none) = try decode(#"{"kind":"pullRequest"}"#) else {
            Issue.record("not a document")
            return
        }
        #expect(none.pullRequest == nil)
        guard case .failure(let code) = try decode(#"{"kind":"pullRequest","error":{"code":"folderMissing"}}"#) else {
            Issue.record("not a failure")
            return
        }
        #expect(code == "folderMissing")
    }

    @Test func aFailureOfTheQuestionIsInsideTheDocument() throws {
        let text = #"{"kind":"diff","error":{"code":"resultTooLarge"}}"#
        let answer = try JSONDecoder().decode(PickyRepositoryAnswer<PickyRepositoryDiffDocument>.self, from: Data(text.utf8))
        guard case .failure(let code) = answer else { Issue.record("not a failure"); return }
        #expect(code == "resultTooLarge")
    }
}
