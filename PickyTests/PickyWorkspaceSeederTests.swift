//
//  PickyWorkspaceSeederTests.swift
//  PickyTests
//

import CryptoKit
import Foundation
import Testing
@testable import Picky

struct PickyWorkspaceSeederTests {
    private let historicalLegacyFixtures: [(filename: String, byteCount: Int, sha256: String)] = [
        ("legacy-default-70b88e29.md", 6051, "1b5b4c9e945550a12ff0ce69133b5fd9af0a26f7203319508658842adaf9450c"),
        ("legacy-default-0e45238b.md", 6154, "d2f0f0e3f7c0630a3280ea8a53f8a8baa15c39759fcf6afc5af788bdd05ec616"),
        ("legacy-default-238fd9b8.md", 6055, "9bf890b3ebbf4f9a2b845bbbd92f22895b05e7d5581e6c2030baf79d900f3a9b"),
        ("legacy-default-526c8e44.md", 6134, "a51cb73cc976670185eb0270eeb495920c00239a2d35c13b3a51a3e1df56933c"),
        // The strict Pickle-delegation default ("more than 4 tool calls") replaced by Task routing.
        ("legacy-default-b154e796.md", 6068, "eb764f2457de051cba5804b278b5ebd6b4479d174f1e31c93443905d39fa9ade"),
        ("legacy-default-before-agent-name.md", 5194, "4c5e336c32a0f6edffcd344045bf0829b6927e0ba12b84c7eed5fc7253bfe302"),
        // The Task-routing default that told the main agent to create Pickles with `picky pickle-create`.
        ("legacy-default-pickle-create-cli.md", 5272, "a15d22c311587b7ea9ecb3f6d05a02c7c59c43a1b42ef51192a0d70fa65b784a"),
        // The pickle_delegation default that told the main agent to run `git worktree add` itself.
        ("legacy-default-pickle-worktree-bash.md", 6002, "2d7be196dd3b294a25359713605caaa81b70579e84c3b7a7aa79f02e7c6c5a53"),
    ]

    @Test func defaultWorkspacePathLivesUnderAppSupport() {
        let root = URL(fileURLWithPath: "/tmp/picky-workspace-tests-\(UUID().uuidString)", isDirectory: true)
        let path = PickyWorkspaceSeeder.defaultWorkspacePath(appSupportRoot: root)
        #expect(path == root.appendingPathComponent("Workspace", isDirectory: true).path)
    }

    @Test func seedCreatesDirectoryAndAgentsMarkdown() throws {
        let root = scratchRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let workspacePath = PickyWorkspaceSeeder.seedDefaultWorkspace(
            appSupportRoot: root,
            log: { _ in }
        )

        let workspaceURL = URL(fileURLWithPath: workspacePath, isDirectory: true)
        var isDirectory: ObjCBool = false
        #expect(FileManager.default.fileExists(atPath: workspaceURL.path, isDirectory: &isDirectory))
        #expect(isDirectory.boolValue)

        let agentsURL = workspaceURL.appendingPathComponent(PickyWorkspaceSeeder.agentsMarkdownFilename)
        let body = try String(contentsOf: agentsURL, encoding: .utf8)
        #expect(body.contains("# Picky main agent"))
        // The main agent creates Pickles only through the tool; the CLI path is rejected for it.
        #expect(body.contains("`pickle_delegation`"))
        #expect(!body.contains("picky pickle-create <title>"))
        #expect(body.contains("picky pickle-list"))
        #expect(body.contains("picky pickle-archive"))
        #expect(!body.contains("picky pickle-remove"))
        #expect(!body.contains("picky pickle-delete"))
        #expect(body.contains("Never run `picky submit`"))
        // Work routing lives in agentd's runtime contract; the seed must not restore the old
        // default of handing any multi-step work to a Pickle.
        #expect(body.contains("## Work routing"))
        #expect(body.contains("run multi-step work as background Tasks"))
        #expect(!body.contains("4 tool calls"))
        #expect(!body.contains("prefer delegating real work to a Pickle"))
    }

    @Test func historicalLegacyFixturesMatchPublishedBytes() throws {
        for fixture in historicalLegacyFixtures {
            let data = try historicalFixtureData(named: fixture.filename)
            #expect(data.count == fixture.byteCount)
            #expect(sha256Hex(of: data) == fixture.sha256)
        }
    }

    @Test func seedMigratesEveryExactShippedLegacyDefaultAndIsIdempotent() throws {
        for fixture in historicalLegacyFixtures {
            let root = scratchRoot()
            defer { try? FileManager.default.removeItem(at: root) }

            let agentsURL = try makeAgentsURL(in: root)
            try historicalFixtureData(named: fixture.filename).write(to: agentsURL)

            _ = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })
            let migrated = try Data(contentsOf: agentsURL)
            #expect(migrated == Data(PickyWorkspaceSeeder.defaultAgentsMarkdown.utf8))

            _ = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })
            #expect(try Data(contentsOf: agentsURL) == migrated)
        }
    }

    @Test func seedPreservesOneCharacterModificationOfEveryShippedLegacyDefault() throws {
        for fixture in historicalLegacyFixtures {
            let root = scratchRoot()
            defer { try? FileManager.default.removeItem(at: root) }

            let agentsURL = try makeAgentsURL(in: root)
            var userModified = try historicalFixtureData(named: fixture.filename)
            userModified.append(UInt8(ascii: "!"))
            try userModified.write(to: agentsURL)

            _ = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })
            #expect(try Data(contentsOf: agentsURL) == userModified)
        }
    }

    @Test func seedPreservesCurrentAndUnknownAgentsMarkdown() throws {
        let contents = [
            Data(PickyWorkspaceSeeder.defaultAgentsMarkdown.utf8),
            Data("# a user-owned workspace\n".utf8),
        ]

        for content in contents {
            let root = scratchRoot()
            defer { try? FileManager.default.removeItem(at: root) }

            let agentsURL = try makeAgentsURL(in: root)
            try content.write(to: agentsURL)

            _ = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })
            #expect(try Data(contentsOf: agentsURL) == content)
        }
    }

    @Test func seedWritesCurrentDefaultWhenAgentsMarkdownIsMissing() throws {
        let root = scratchRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let workspacePath = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })
        let agentsURL = URL(fileURLWithPath: workspacePath, isDirectory: true)
            .appendingPathComponent(PickyWorkspaceSeeder.agentsMarkdownFilename)

        #expect(try Data(contentsOf: agentsURL) == Data(PickyWorkspaceSeeder.defaultAgentsMarkdown.utf8))
    }

    @Test func seedNeverOverwritesExistingAgentsMarkdown() throws {
        let root = scratchRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let workspaceURL = URL(fileURLWithPath: PickyWorkspaceSeeder.defaultWorkspacePath(appSupportRoot: root), isDirectory: true)
        try FileManager.default.createDirectory(at: workspaceURL, withIntermediateDirectories: true)
        let agentsURL = workspaceURL.appendingPathComponent(PickyWorkspaceSeeder.agentsMarkdownFilename)
        try Data("# user customized\n".utf8).write(to: agentsURL)

        _ = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })

        let body = try String(contentsOf: agentsURL, encoding: .utf8)
        #expect(body == "# user customized\n")
    }

    @Test func seedIsIdempotent() throws {
        let root = scratchRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let first = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })
        let second = PickyWorkspaceSeeder.seedDefaultWorkspace(appSupportRoot: root, log: { _ in })

        #expect(first == second)
        let agentsURL = URL(fileURLWithPath: first, isDirectory: true)
            .appendingPathComponent(PickyWorkspaceSeeder.agentsMarkdownFilename)
        #expect(FileManager.default.fileExists(atPath: agentsURL.path))
    }

    @Test func defaultsResolveCwdAndMainAgentCwdToSeededWorkspace() {
        let root = scratchRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let settings = PickySettings.defaults(appSupportRoot: root)
        let expected = PickyWorkspaceSeeder.defaultWorkspacePath(appSupportRoot: root)

        #expect(settings.defaultCwd == expected)
        #expect(settings.mainAgentCwd == expected)
        var isDirectory: ObjCBool = false
        #expect(FileManager.default.fileExists(atPath: expected, isDirectory: &isDirectory))
        #expect(isDirectory.boolValue)
    }

    private func historicalFixtureData(named filename: String) throws -> Data {
        let fixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("Fixtures/Workspace", isDirectory: true)
            .appendingPathComponent(filename, isDirectory: false)
        return try Data(contentsOf: fixtureURL)
    }

    private func makeAgentsURL(in root: URL) throws -> URL {
        let workspaceURL = URL(
            fileURLWithPath: PickyWorkspaceSeeder.defaultWorkspacePath(appSupportRoot: root),
            isDirectory: true
        )
        try FileManager.default.createDirectory(at: workspaceURL, withIntermediateDirectories: true)
        return workspaceURL.appendingPathComponent(PickyWorkspaceSeeder.agentsMarkdownFilename)
    }

    private func sha256Hex(of data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func scratchRoot() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("picky-workspace-\(UUID().uuidString)", isDirectory: true)
    }
}
