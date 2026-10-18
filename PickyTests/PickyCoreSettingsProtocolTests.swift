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
        #expect(Set(snapshot.settings?.keys.map { $0 } ?? []) == Set(PickyCoreSettingKey.allCases.map(\.rawValue)))
        #expect(snapshot.settings?[PickyCoreSettingKey.mainAgentThinkingLevel.rawValue] == .string("high"))
    }

    @Test func decodesAnUnseededSnapshotWithoutSettings() throws {
        let json = #"{"id":"e","protocolVersion":"\#(pickyAgentProtocolVersion)","timestamp":"2026-10-18T12:00:00.000Z","type":"coreSettingsSnapshot","revision":0}"#
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        #expect(envelope.event == .coreSettingsSnapshot(PickyCoreSettingsSnapshot(revision: 0, settings: nil)))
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
