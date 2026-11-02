//
//  PickyGithubProtocolContractTests.swift
//  PickyTests
//
//  The GitHub connector's messages are defined in agentd/src/host/github/protocol.ts and pinned by one fixture per
//  message in contracts/github-protocol/. This is the Swift half: the bytes the app sends match the command fixtures,
//  and every connector state the Host can send decodes.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "github-add-scopes.command.json",
    "github-cancel-install.command.json",
    "github-cancel-login.command.json",
    "github-install.command.json",
    "github-login.command.json",
    "github-set-watching.command.json",
    "github-status-refresh.command.json",
    "github-status.command.json",
]
private let eventFixtures = [
    "github-connector-account-changed.event.json",
    "github-connector-connected-throttled.event.json",
    "github-connector-install-failed.event.json",
    "github-connector-installing.event.json",
    "github-connector-missing-scopes.event.json",
    "github-connector-not-installed.event.json",
    "github-connector-signing-in.event.json",
]

struct PickyGithubProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/github-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decodeUpdate(_ name: String) throws -> PickyGithubConnectorUpdate {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData(name))
        guard case .githubConnectorUpdated(let update) = envelope.event else { throw Failure.notAGithubEvent(name) }
        return update
    }

    private enum Failure: Error { case notAGithubEvent(String) }

    /// Every connector-card fixture in the folder is covered here, so a card state added on the TypeScript side cannot slip past
    /// the app. The folder also holds the pull-request messages (contracts/github-protocol/github-pull-request*, github-action*,
    /// ...), which the pull-request work covers; they are not this suite's business.
    @Test func everyConnectorFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/github-protocol").map(\.lastPathComponent)
        #expect(names.filter { $0.hasPrefix("github-connector-") } == eventFixtures)
        #expect(Set(commandFixtures).isSubset(of: names), "a connector command fixture was removed")
    }

    @Test func everyConnectorFixtureDecodesAsAConnectorUpdate() throws {
        for name in eventFixtures {
            _ = try decodeUpdate(name)
        }
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let built: [String: PickyCommandEnvelope] = [
            "github-status.command.json": .githubStatus(id: "github-cmd-status-001"),
            "github-status-refresh.command.json": .githubStatus(refresh: true, id: "github-cmd-status-002"),
            "github-install.command.json": .githubInstall(id: "github-cmd-install-001"),
            "github-cancel-install.command.json": .githubCancelInstall(id: "github-cmd-cancel-install-001"),
            "github-login.command.json": .githubLogin(id: "github-cmd-login-001"),
            "github-cancel-login.command.json": .githubCancelLogin(id: "github-cmd-cancel-login-001"),
            "github-add-scopes.command.json": .githubAddScopes(id: "github-cmd-scopes-001"),
            "github-set-watching.command.json": .githubSetWatching(false, id: "github-cmd-watching-001"),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func aStatusAnswerCarriesItsCommandId() throws {
        let update = try decodeUpdate("github-connector-not-installed.event.json")
        #expect(update.commandId == "github-cmd-status-001")
        #expect(update.state == .notInstalled)
        #expect(update.tool == nil)
        #expect(update.watching)
    }

    @Test func installProgressCarriesBytes() throws {
        let update = try decodeUpdate("github-connector-installing.event.json")
        #expect(update.state == .installing)
        #expect(update.install == PickyGithubInstallProgress(phase: .downloading, receivedBytes: 5_242_880, totalBytes: 14_680_064))
    }

    @Test func anInstallFailureCarriesItsCode() throws {
        let update = try decodeUpdate("github-connector-install-failed.event.json")
        #expect(update.state == .installFailed)
        #expect(update.failure?.kind == .install)
        #expect(update.failure?.code == .checksumMismatch)
    }

    @Test func aLoginInProgressCarriesTheCodeAndTheDevicePage() throws {
        let update = try decodeUpdate("github-connector-signing-in.event.json")
        #expect(update.state == .signingIn)
        #expect(update.tool == PickyGithubTool(source: .picky, version: "2.103.3"))
        let session = try #require(update.loginSession)
        #expect(session.purpose == .login)
        #expect(session.code == "ABCD-1234")
        #expect(session.url == URL(string: "https://github.com/login/device"))
        #expect(session.expiresAt == ISO8601DateFormatter().date(from: "2026-11-02T05:25:00Z"))
    }

    @Test func missingScopesNamesTheAccountAndItsScopes() throws {
        let update = try decodeUpdate("github-connector-missing-scopes.event.json")
        #expect(update.state == .missingScopes)
        #expect(update.login == "octocat")
        #expect(update.scopes == ["gist", "read:org"])
        #expect(update.tool == PickyGithubTool(source: .homebrew, version: "2.99.0"))
    }

    @Test func aConnectedStateCarriesTheThrottleEnd() throws {
        let update = try decodeUpdate("github-connector-connected-throttled.event.json")
        #expect(update.state == .connected)
        #expect(update.tool == PickyGithubTool(source: .path, version: nil))
        #expect(update.throttledUntil == ISO8601DateFormatter().date(from: "2026-11-02T05:32:00Z"))
        #expect(update.throttleMode == .slow)
        #expect(update.accountChanged == nil)
    }

    @Test func aNoticeThatTheAccountChangedNamesBothAccounts() throws {
        let update = try decodeUpdate("github-connector-account-changed.event.json")
        #expect(update.login == "monalisa")
        #expect(update.accountChanged == PickyGithubAccountChange(from: "octocat", to: "monalisa"))
        #expect(update.throttledUntil == nil && update.throttleMode == nil)
    }

    @Test func aFailureCodeThisAppDoesNotKnowStillDecodes() throws {
        let json = #"{"kind":"install","code":"someNewHostCode","message":"x"}"#
        let failure = try JSONDecoder().decode(PickyGithubFailure.self, from: Data(json.utf8))
        #expect(failure.code == .other)
    }
}
