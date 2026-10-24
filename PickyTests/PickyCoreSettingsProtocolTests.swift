//
//  PickyCoreSettingsProtocolTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyCoreSettingsProtocolTests {
    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name }))
    }

    @Test func decodesTheDaemonSnapshotWithEveryKeyTheDaemonOwns() throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixture("core-settings-snapshot.event.json"))
        guard case .coreSettingsSnapshot(let snapshot) = envelope.event else {
            Issue.record("coreSettingsSnapshot did not decode")
            return
        }
        #expect(snapshot.revision == 3)
        #expect(Set(snapshot.settings.keys) == Set(PickyCoreSettingKey.allCases.map(\.rawValue)))
        #expect(snapshot.settings[PickyCoreSettingKey.mainAgentThinkingLevel.rawValue] == .string("high"))
        #expect(snapshot.unsetKeys.isEmpty)
        #expect(snapshot.commandId == "cmd-update-core-settings-001")
    }

    @Test func decodesAFreshDaemonSnapshotWithEveryKeyUnsetAndItsDefaults() throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixture("core-settings-snapshot-fresh.event.json"))
        guard case .coreSettingsSnapshot(let snapshot) = envelope.event else {
            Issue.record("coreSettingsSnapshot did not decode")
            return
        }
        let everyKey = Set(PickyCoreSettingKey.allCases.map(\.rawValue))
        #expect(snapshot.revision == 0)
        #expect(Set(snapshot.unsetKeys) == everyKey)
        #expect(Set(snapshot.settings.keys) == everyKey)
    }

    /// The daemon holds its defaults until the app hands over its copy. If the
    /// app's defaults differed, a fresh install would flip those values when it
    /// connects. `contracts/core-settings/defaults.json` is generated from the
    /// daemon's defaults (`pnpm --dir agentd run gen:contracts`).
    @Test func appDefaultsMatchTheDaemonDefaults() throws {
        struct Contract: Decodable {
            let appSupportDir: String
            let settings: [String: JSONValue]
        }
        let url = try #require(fixtureURLs(in: "contracts/core-settings").first { $0.lastPathComponent == "defaults.json" })
        let contract = try JSONDecoder().decode(Contract.self, from: Data(contentsOf: url))
        let appDefaults = PickySettings.defaults(
            appSupportRoot: URL(fileURLWithPath: contract.appSupportDir, isDirectory: true),
            seedDefaultWorkspace: false
        )
        #expect(PickyCoreSettingsMapping.values(from: appDefaults) == contract.settings)
    }

    /// The daemon gives a new user the bundle of their first account
    /// (`agentd/src/domain/model-bundles.ts`); the settings screen must show that
    /// as the same preset, not as a custom setup.
    @Test func modelBundlesMatchTheDaemonBundles() throws {
        let url = try #require(fixtureURLs(in: "contracts/core-settings").first { $0.lastPathComponent == "model-bundles.json" })
        let contract = try JSONDecoder().decode([String: [String: JSONValue]].self, from: Data(contentsOf: url))
        let bundles: [String: PickyModelBundle] = ["claudeSubscription": .claudeSubscription, "openAISubscription": .openAISubscription]
        #expect(Set(contract.keys) == Set(bundles.keys))
        for (name, daemonValues) in contract {
            var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
            let bundle = try #require(bundles[name])
            try #require(bundle.choices).apply(to: &settings)
            let appValues = PickyCoreSettingsMapping.values(from: settings)
            for (key, value) in daemonValues {
                #expect(appValues[key] == value, "\(name) \(key)")
            }
            PickyCoreSettingsMapping.apply(daemonValues, to: &settings)
            #expect(PickyModelChoices(settings).bundle == bundle, "\(name)")
        }
    }

    @Test(arguments: ["seed-core-settings.request.json", "update-core-settings.request.json"])
    func coreSettingsCommandsEncodeTheShapeTheDaemonParses(name: String) throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let wire = try decoder.decode(PickyCommandEnvelope.self, from: fixture(name))
        guard case .object(let values) = try #require(wire.value) else {
            Issue.record("\(name) has no settings object")
            return
        }
        let built: PickyCommandEnvelope = wire.type == .seedCoreSettings ? .seedCoreSettings(values) : .updateCoreSettings(values)
        let encoded = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(built)) as? [String: Any])
        let expected = try #require(try JSONSerialization.jsonObject(with: fixture(name)) as? [String: Any])
        #expect(encoded["type"] as? String == expected["type"] as? String)
        #expect(NSDictionary(dictionary: encoded["value"] as? [String: Any] ?? [:]) == NSDictionary(dictionary: expected["value"] as? [String: Any] ?? [:]))
    }
}
