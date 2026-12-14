//
//  PickyHostRemoteAccessContractTests.swift
//  PickyTests
//
//  The files the app and a background Host share for remote access are fixed across versions
//  (contracts/host-remote-access/README.md): a new app and an older Host read each other's. This is the app's half;
//  agentd/src/host/remote-access/contracts.test.ts is agentd's.
//

import Foundation
import Testing
@testable import Picky

struct PickyHostRemoteAccessContractTests {
    private func fixtureDirectory(filePath: String = #filePath) throws -> URL {
        var directory = URL(fileURLWithPath: filePath)
        while directory.pathComponents.count > 1 {
            directory.deleteLastPathComponent()
            let candidate = directory.appendingPathComponent("contracts/host-remote-access", isDirectory: true)
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
        }
        throw CocoaError(.fileNoSuchFile)
    }

    @Test @MainActor func theAppUsesTheHostsTunnelRestartFile() throws {
        let directory = try fixtureDirectory()
        let files = PickyHostRemoteAccessFiles(appSupportRoot: directory)
        let name = files.quickTunnelRestartRequestURL.lastPathComponent
        #expect(name == "quick-tunnel-restart-request")
        #expect(try !Data(contentsOf: directory.appendingPathComponent(name)).isEmpty)
    }

    /// The Host reads exactly what the app writes for `remoteAccess`.
    @Test func theAppWritesTheSettingsTheHostReads() throws {
        let settings = PickyRemoteAccessSettings(
            enabled: true,
            entrance: .cloudflare,
            cloudflareMode: .quick,
            cloudflareURL: "",
            port: 17640,
            keepAwake: true,
            telegram: PickyRemoteMessengerSettings(enabled: true, notifyPickles: true, notifyWhileMacInUse: false),
            notificationChannel: .web,
            trustedNetworkPairing: true,
            webVaultAlwaysAllow: true
        )
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? NSDictionary
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: fixtureDirectory().appendingPathComponent("settings.json"))) as? NSDictionary
        #expect(encoded == fixture?["remoteAccess"] as? NSDictionary)
    }

    /// A value a newer build wrote reads as the default, as the gateway reads it (`readRemoteNotificationChannel`).
    @Test @MainActor func anUnknownNotificationChannelReadsAsBoth() throws {
        let json = #"{"enabled":true,"notificationChannel":"pager","telegram":{"enabled":true}}"#
        let settings = try JSONDecoder().decode(PickyRemoteAccessSettings.self, from: Data(json.utf8))
        #expect(settings.notificationChannel == .both)
        #expect(settings.enabled)
        #expect(settings.telegram.enabled)
        let missing = try JSONDecoder().decode(PickyRemoteAccessSettings.self, from: Data(#"{"enabled":true}"#.utf8))
        #expect(missing.notificationChannel == .both)
    }

    /// The trusted network switch is off unless the file says exactly true, as the gateway reads it
    /// (`readRemoteEntrance`), and turning it on keeps every other remote access value.
    @Test func theTrustedNetworkSwitchIsOffUnlessSavedOnAndKeepsTheRest() throws {
        for json in [#"{"enabled":true}"#, #"{"enabled":true,"trustedNetworkPairing":"true"}"#, #"{"enabled":true,"trustedNetworkPairing":1}"#] {
            let settings = try JSONDecoder().decode(PickyRemoteAccessSettings.self, from: Data(json.utf8))
            #expect(!settings.trustedNetworkPairing, "\(json)")
            #expect(settings.enabled)
        }
        let fixture = try Data(contentsOf: fixtureDirectory().appendingPathComponent("settings.json"))
        let file = try JSONSerialization.jsonObject(with: fixture) as? [String: Any]
        let section = try JSONSerialization.data(withJSONObject: try #require(file?["remoteAccess"]))
        var settings = try JSONDecoder().decode(PickyRemoteAccessSettings.self, from: section)
        #expect(settings.trustedNetworkPairing)
        settings.trustedNetworkPairing = false
        let saved = try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? NSMutableDictionary
        let original = try JSONSerialization.jsonObject(with: section) as? NSMutableDictionary
        original?["trustedNetworkPairing"] = false
        #expect(saved == original)
    }

    /// The phone's Vault "Always allow" switch is off unless the file says exactly true, as the gateway reads it
    /// (`readRemoteEntrance`); missing, damaged or another type is off, and saving it keeps every other remote access value.
    @Test @MainActor func theVaultAlwaysAllowSwitchIsOffUnlessSavedOnAndKeepsTheRest() throws {
        for json in [#"{"enabled":true}"#, #"{"enabled":true,"webVaultAlwaysAllow":"true"}"#, #"{"enabled":true,"webVaultAlwaysAllow":1}"#, #"{"enabled":true,"webVaultAlwaysAllow":null}"#] {
            let settings = try JSONDecoder().decode(PickyRemoteAccessSettings.self, from: Data(json.utf8))
            #expect(!settings.webVaultAlwaysAllow, "\(json)")
            #expect(settings.enabled)
        }
        #expect(!PickyRemoteAccessSettings.defaults.webVaultAlwaysAllow)
        let fixture = try Data(contentsOf: fixtureDirectory().appendingPathComponent("settings.json"))
        let file = try JSONSerialization.jsonObject(with: fixture) as? [String: Any]
        let section = try JSONSerialization.data(withJSONObject: try #require(file?["remoteAccess"]))
        var settings = try JSONDecoder().decode(PickyRemoteAccessSettings.self, from: section)
        #expect(settings.webVaultAlwaysAllow)
        settings.webVaultAlwaysAllow = false
        let saved = try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? NSMutableDictionary
        let original = try JSONSerialization.jsonObject(with: section) as? NSMutableDictionary
        original?["webVaultAlwaysAllow"] = false
        #expect(saved == original)
    }

    /// The Hub's switch lands where the gateway reads it: `remoteAccess.webVaultAlwaysAllow` in `Settings/settings.json`,
    /// exactly `true`, and loads back on.
    @Test @MainActor func savingTheVaultAlwaysAllowSwitchWritesWhatTheGatewayReads() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyVaultSwitch-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root)
        #expect(!settings.remoteAccess.webVaultAlwaysAllow)
        settings.remoteAccess.webVaultAlwaysAllow = true
        try store.save(settings)

        let file = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("Settings/settings.json"))) as? [String: Any]
        let section = file?["remoteAccess"] as? [String: Any]
        #expect(section?["webVaultAlwaysAllow"] as? Bool == true)
        #expect(store.load().remoteAccess.webVaultAlwaysAllow)
    }

    @Test func theAppReadsEveryStateTheHostWrites() throws {
        let directory = try fixtureDirectory()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyRemoteContract-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root.appendingPathComponent("Remote"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        var files = PickyHostRemoteAccessFiles(appSupportRoot: root)
        files.isProcessAlive = { _ in true }
        let expected: [String: (PickyRemoteGatewayState, PickyQuickTunnelState)] = [
            "state-running.json": (.running(port: 17640), .running(url: "https://calm-river-words.trycloudflare.com")),
            "state-failed.json": (.failed(L10n.t("settings.remote.error.portInUse", "17640")), .notInstalled),
            "state-stopped.json": (.stopped, .stopped),
        ]
        for (name, states) in expected {
            try? FileManager.default.removeItem(at: files.stateURL)
            try FileManager.default.copyItem(at: directory.appendingPathComponent(name), to: files.stateURL)
            let state = try #require(files.readState(), "\(name) did not decode")
            #expect(state.gatewayState == states.0, "\(name)")
            #expect(state.quickTunnelState == states.1, "\(name)")
        }
        try FileManager.default.copyItem(at: directory.appendingPathComponent("hub-token"), to: files.hubTokenURL)
        #expect(files.readHubToken() == "Qm9vZ2llLXBpY2t5LWh1Yi10b2tlbi1maXh0dXJlLTEyMzQ1Njc4OQ")
    }
}
