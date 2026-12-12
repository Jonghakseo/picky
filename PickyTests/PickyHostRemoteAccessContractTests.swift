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
            notificationChannel: .web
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
