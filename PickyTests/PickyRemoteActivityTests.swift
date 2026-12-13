//
//  PickyRemoteActivityTests.swift
//  PickyTests
//
//  Hub > Remote access > Recent activity reads the gateway's audit log itself (`Remote/audit.jsonl` and its rotated
//  copies). The line format is pinned by `contracts/remote/audit/activity.jsonl`, which holds every kind the gateway writes.
//

import Foundation
import Testing
@testable import Picky

/// `contracts/remote/audit/activity.jsonl`, found from this file like the other contract fixtures (`fixtureURLs` lists JSON only).
enum PickyRemoteActivityFixture {
    static func url() throws -> URL {
        var directory = URL(fileURLWithPath: #filePath)
        while directory.pathComponents.count > 1 {
            directory.deleteLastPathComponent()
            let candidate = directory.appendingPathComponent("contracts/remote/audit/activity.jsonl")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
        }
        throw CocoaError(.fileNoSuchFile)
    }
}

@MainActor
struct PickyRemoteActivityTests {
    private func fixtureLines() throws -> [String] {
        let url = try PickyRemoteActivityFixture.url()
        return try String(contentsOf: url, encoding: .utf8).split(separator: "\n").map(String.init)
    }

    private func directory(_ files: [String: String]) throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyRemoteActivity-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        for (name, text) in files { try text.write(to: root.appendingPathComponent(name), atomically: true, encoding: .utf8) }
        return root
    }

    private static func line(_ index: Int, device: String = "dev_a", ip: String = "100.64.0.1", action: String = "push.preferences") -> String {
        let at = Date(timeIntervalSince1970: 1_797_000_000 + Double(index))
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return #"{"at":"\#(formatter.string(from: at))","action":"\#(action)","deviceId":"\#(device)","whileMacInUse":true,"ip":"\#(ip)","ingress":"tailscale"}"#
    }

    /// Every kind of line the gateway writes reads as its own sentence, never the "Logged: <kind>" fallback.
    @Test func everyKindOfLineReadsAsASentence() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let entries = try fixtureLines().enumerated().map { index, line in
                try #require(PickyRemoteActivityEntry.parse(Data(line.utf8), id: "0:\(index)"))
            }
            let fallback = L10n.t("settings.remote.activity.unknown", "")
            for entry in entries {
                let sentence = PickyRemoteActivityPresentation.sentence(entry)
                #expect(!sentence.isEmpty)
                #expect(!sentence.hasPrefix(fallback.trimmingCharacters(in: .whitespaces)), "\(entry.action) has no sentence")
            }
            let rows = PickyRemoteActivityPresentation.rows(
                entries, deviceNames: ["dev_4mac7": "Chrome"], roomTitle: { $0 == "session-release" ? "Release notes" : nil }
            )
            let byAction = Dictionary(zip(entries.map(\.action), rows), uniquingKeysWith: { first, _ in first })
            // The masked opening of a `!` command, the file's name, and the room's title; never anything not logged.
            #expect(rows.contains { $0.sentence == "Ran a shell command: git status --short" })
            #expect(byAction["file.read"]?.sentence == "Opened a file: report.md")
            #expect(byAction["query"]?.sentence.contains("“Release notes”") == true)
            #expect(byAction["command"]?.origin == "Cloudflare Tunnel · 203.0.113.9")
            // A removed device is named from its own pairing line; a messenger line is Telegram's.
            #expect(byAction["command"]?.actor == "Galaxy Z Fold")
            #expect(byAction["messenger.command"]?.actor == "Telegram")
            #expect(byAction["remote.unlock"]?.actor == L10n.t("settings.remote.activity.actor.mac"))
        }
    }

    /// Only the line where a device first came from an address is marked, whatever else was loaded: a later page never
    /// changes the rows already shown, and the lines after it from the same address stay unmarked.
    @Test func onlyTheLineOfANewAddressIsMarked() throws {
        let entries = Array(try fixtureLines().enumerated().compactMap { index, line in
            PickyRemoteActivityEntry.parse(Data(line.utf8), id: "0:\(index)")
        }.reversed())
        let rows = PickyRemoteActivityPresentation.rows(entries, deviceNames: [:])
        #expect(rows.filter(\.newAddress).map(\.sentence) == [L10n.t("settings.remote.activity.newAddress")])
        // The newest page alone (before the older lines, the address's own line among them, were loaded) marks the same.
        let firstPage = PickyRemoteActivityPresentation.rows(Array(entries.prefix(10)), deviceNames: [:])
        #expect(zip(firstPage, rows).allSatisfy { $0.newAddress == $1.newAddress })
    }

    /// A message the bot did not take says why, in words the owner recognizes.
    @Test func ignoredMessengerInputSaysWhy() throws {
        func sentence(_ reason: String) -> String {
            let line = #"{"at":"2026-12-13T05:10:10.000Z","action":"messenger.drop","channel":"telegram","reason":"\#(reason)","userId":"1"}"#
            return PickyRemoteActivityPresentation.sentence(PickyRemoteActivityEntry.parse(Data(line.utf8), id: "0:0")!)
        }
        #expect(sentence("notOwner") == L10n.t("settings.remote.activity.messenger.drop.notOwner"))
        #expect(sentence("forwarded") == L10n.t("settings.remote.activity.messenger.drop.forwarded"))
        #expect(sentence("ownerOtherChat") == L10n.t("settings.remote.activity.messenger.drop.chat"))
        #expect(sentence("somethingNew") == L10n.t("settings.remote.activity.messenger.drop.other"))
    }

    /// Newest first, across the rotated files, a page at a time; a device filter keeps that device's lines only.
    @Test func pagesGoBackThroughTheRotatedFiles() throws {
        let current = (20..<30).map { Self.line($0) }.joined(separator: "\n") + "\n"
        let older = (10..<20).map { Self.line($0, device: $0 % 2 == 0 ? "dev_a" : "dev_b") }.joined(separator: "\n") + "\n"
        let oldest = (0..<10).map { Self.line($0) }.joined(separator: "\n") + "\n"
        let root = try directory(["audit.jsonl": current, "audit.jsonl.1": older, "audit.jsonl.3": oldest])
        defer { try? FileManager.default.removeItem(at: root) }
        let reader = PickyRemoteActivityReader(directory: root, chunkBytes: 300)

        var seen: [Date] = []
        var cursor: PickyRemoteActivityCursor?
        repeat {
            let page = reader.page(from: cursor, limit: 7)
            seen += page.entries.map(\.at)
            cursor = page.next
        } while cursor != nil
        #expect(seen.count == 30)
        #expect(seen == seen.sorted(by: >))

        let onlyB = reader.page(from: nil, limit: 100, deviceId: "dev_b")
        #expect(onlyB.entries.count == 5)
        #expect(onlyB.entries.allSatisfy { $0.deviceId == "dev_b" })
    }

    /// One page reads a bounded amount: a filter that matches nothing stops and offers more instead of reading every file.
    @Test func aPageStopsAfterItsReadLimit() throws {
        let lines = (0..<400).map { Self.line($0) }.joined(separator: "\n") + "\n"
        let root = try directory(["audit.jsonl": lines])
        defer { try? FileManager.default.removeItem(at: root) }
        var reader = PickyRemoteActivityReader(directory: root, chunkBytes: 1024)
        reader.maxScanBytes = 4096
        let page = reader.page(from: nil, limit: 10, deviceId: "dev_nobody")
        #expect(page.entries.isEmpty)
        #expect(page.next != nil)
        #expect((page.next?.offset ?? 0) > 0)
    }

    /// A half-written last line is skipped, not shown as garbage, and a missing log is simply empty.
    @Test func aBrokenOrMissingLogReadsAsWhatItHas() throws {
        let root = try directory(["audit.jsonl": Self.line(1) + "\n" + #"{"at":"2026-12-13T05:0"#])
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(PickyRemoteActivityReader(directory: root).page(from: nil, limit: 10).entries.count == 1)
        let empty = PickyRemoteActivityReader(directory: root.appendingPathComponent("missing")).page(from: nil, limit: 10)
        #expect(empty.entries.isEmpty && empty.next == nil)
    }
}
