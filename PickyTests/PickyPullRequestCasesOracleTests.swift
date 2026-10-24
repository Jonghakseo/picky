//
//  PickyPullRequestCasesOracleTests.swift
//  PickyTests
//
//  TEMPORARY. Step 3a-6 of docs/multi-platform-plan.md moves the HUD's PR badge into the Host, in TypeScript. The cases in
//  contracts/repository/pull-requests.json record what today's Swift policy (PickyGitHubPullRequestStatus: listArguments,
//  parseCandidates, selectCandidate, mapState) does with the output of `gh pr list`, and this file replays them against that
//  Swift code. The TypeScript policy (agentd/src/domain/repository/pull-request.ts) passes the same file. This file is deleted
//  together with the Swift policy in step 3a-3c.
//
//  The Swift pipeline replayed here is what `loadSynchronously` does after gh ran: gh is never started without a repository and
//  a branch, unreadable output is no badge, and otherwise `selectCandidate` chooses. A new case is recorded by running it, then
//  reading the answer against the Swift source before committing it.
//

import Foundation
import Testing
@testable import Picky

struct PickyPullRequestCasesOracleTests {
    private func cases() throws -> [String: Any] {
        let url = try #require(try fixtureURLs(in: "contracts/repository").first { $0.lastPathComponent == "pull-requests.json" })
        return try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func expectedState(_ status: PickyGitHubPullRequestStatus.State) -> String {
        status.rawValue
    }

    @Test func listArgumentsMatchTheRecordedOnes() throws {
        let rows = try #require(try cases()["arguments"] as? [[String: Any]])
        #expect(!rows.isEmpty)
        for row in rows {
            let name = row["name"] as? String ?? "?"
            let arguments = PickyGitHubPullRequestStatus.listArguments(
                repositoryURL: URL(string: row["repositoryURL"] as? String ?? ""),
                branch: row["branch"] as? String
            )
            #expect(arguments == row["expect"] as? [String], "\(name)")
        }
    }

    @Test func theSelectedPullRequestMatchesTheRecordedOne() throws {
        let rows = try #require(try cases()["cases"] as? [[String: Any]])
        #expect(rows.count > 40)
        for row in rows {
            let name = row["name"] as? String ?? "?"
            let repositoryURL = URL(string: row["repositoryURL"] as? String ?? "")
            let branch = row["branch"] as? String
            let artifactURLs = (row["artifactURLs"] as? [String] ?? []).compactMap { URL(string: $0) }
            let output: String
            if let text = row["ghOutput"] as? String {
                output = text
            } else {
                output = String(decoding: try JSONSerialization.data(withJSONObject: row["ghOutput"] as Any, options: [.fragmentsAllowed]), as: UTF8.self)
            }

            var selected: PickyGitHubPullRequestStatus?
            if PickyGitHubPullRequestStatus.listArguments(repositoryURL: repositoryURL, branch: branch) != nil,
               let candidates = PickyGitHubPullRequestStatus.parseCandidates(json: output),
               let repository = PickyGitHubPullRequestStatus.RepositoryIdentity(url: repositoryURL) {
                selected = PickyGitHubPullRequestStatus.selectCandidate(candidates, repository: repository, branch: branch ?? "", artifactURLs: artifactURLs)
            }

            if let expected = row["expect"] as? [String: Any] {
                #expect(selected?.number == expected["number"] as? Int, "\(name): number")
                #expect(selected?.title == expected["title"] as? String, "\(name): title")
                #expect(selected?.url.absoluteString == expected["url"] as? String, "\(name): url")
                #expect(selected.map { expectedState($0.state) } == expected["state"] as? String, "\(name): state")
            } else {
                #expect(selected == nil, "\(name): expected no badge")
            }
        }
    }
}
