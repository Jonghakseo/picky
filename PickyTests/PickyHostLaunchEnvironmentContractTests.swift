//
//  PickyHostLaunchEnvironmentContractTests.swift
//  PickyTests
//
//  The primary's launch environment has two builders: the app's launcher, for a Host it starts, and a background Host, for itself
//  (agentd/src/host/background-environment.ts). Both read the cases in contracts/host-environment/launch-environment.json, so a
//  rule changed on one side only (PATH fallbacks, where Pi is found, a settings default) fails one of the two tests.
//

import Foundation
import Testing
@testable import Picky

private struct LaunchEnvironmentCases: Decodable {
    struct Case: Decodable {
        var name: String
        var env: [String: String]
        var settings: [String: JSONValue]
        var executables: [String]
        var expected: [String: String?]
    }
    var cases: [Case]
}

/// Enough of JSON to write a case's settings back out.
private enum JSONValue: Decodable {
    case string(String), bool(Bool), number(Double)
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else { self = .string(try container.decode(String.self)) }
    }
    func substituted(_ replace: (String) -> String) -> Any {
        switch self {
        case .string(let value): replace(value)
        case .bool(let value): value
        case .number(let value): value
        }
    }
}

@MainActor
struct PickyHostLaunchEnvironmentContractTests {
    @Test func theAppBuildsTheLaunchEnvironmentOfEverySharedCase() throws {
        let url = try #require(try fixtureURLs(in: "contracts/host-environment").first { $0.lastPathComponent == "launch-environment.json" })
        let cases = try JSONDecoder().decode(LaunchEnvironmentCases.self, from: Data(contentsOf: url)).cases
        #expect(!cases.isEmpty)
        for testCase in cases {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-launch-env-\(UUID().uuidString)", isDirectory: true)
            defer { try? FileManager.default.removeItem(at: root) }
            let home = root.appendingPathComponent("home", isDirectory: true).path
            let support = root.appendingPathComponent("support", isDirectory: true)
            func fill(_ text: String) -> String {
                text.replacingOccurrences(of: "${HOME}", with: home).replacingOccurrences(of: "${SUPPORT}", with: support.path)
            }
            for executable in testCase.executables.map(fill) {
                try FileManager.default.createDirectory(atPath: (executable as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
                FileManager.default.createFile(atPath: executable, contents: Data("#!/bin/sh\n".utf8), attributes: [.posixPermissions: 0o755])
            }
            let settingsFolder = support.appendingPathComponent("Settings", isDirectory: true)
            try FileManager.default.createDirectory(at: settingsFolder, withIntermediateDirectories: true)
            let settingsObject = testCase.settings.mapValues { $0.substituted(fill) }
            try JSONSerialization.data(withJSONObject: settingsObject).write(to: settingsFolder.appendingPathComponent("settings.json"))

            // What PickyApp does: the settings, normalized, into the configuration it launches the Host with.
            let settings = PickySettingsStore(appSupportRoot: support).load().normalizedPaths()
            var startEnvironment = testCase.env.mapValues(fill)
            startEnvironment["HOME"] = home
            var configuration = PickyAgentDaemonConfiguration.app(
                settings: settings, appSupportRoot: support, environment: startEnvironment, bundleResourceURL: nil
            )
            configuration.baseEnvironment = startEnvironment
            let environment = configuration.environment

            for (key, value) in testCase.expected {
                #expect(environment[key] == value.map(fill), "\(testCase.name): \(key)")
            }
        }
    }
}
