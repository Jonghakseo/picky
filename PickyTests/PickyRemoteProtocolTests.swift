//
//  PickyRemoteProtocolTests.swift
//  PickyTests
//
//  Wire-level contract between the hub in Picky.app and the gateway. The
//  example messages in `contracts/remote/hub/` are the shared source of truth,
//  so these tests fail the moment either side drifts.
//

import Foundation
import Speech
import Testing
@testable import Picky

struct PickyRemoteProtocolTests {
    @Test func everyGatewayExampleDecodes() throws {
        let urls = try fixtureURLs(in: "contracts/remote/hub/gateway-to-hub")
        #expect(urls.count >= 11)
        for url in urls {
            let decoded = try PickyRemoteProtocolCodec.decodeGatewayMessage(Data(contentsOf: url))
            // A silent default would let a contract change slip through, so
            // assert the example actually produced the case its name promises.
            switch (url.lastPathComponent, decoded) {
            case ("hello.json", .hello(let version, _, _)):
                #expect(version == PickyRemoteHubProtocol.version)
            case ("devices.json", .devices(let devices)):
                #expect(devices.count == 3)
                #expect(devices.first?.lastSeenAt != nil)
                #expect(devices[1].lastSeenAt == nil)
                #expect(devices[1].autoRevokeAt != nil)
                #expect(devices[0].autoRevokeAt == nil)
                #expect(devices.map(\.isLocal) == [false, false, true])
            case ("local-open.json", .localOpen(let url)):
                #expect(url.hasPrefix("http://127.0.0.1:17640/api/local-open?token="))
            case ("pairing.json", .pairing(let code, _, let url)):
                #expect(code == "K7QM-4XTR")
                #expect(url?.hasSuffix("#pair=K7QM-4XTR") == true)
            case ("pairing-no-url.json", .pairing(_, _, let url)):
                #expect(url == nil)
            case ("pairing-ended.json", .pairingEnded(let reason, let name)):
                #expect(reason == .paired)
                #expect(name != nil)
            case ("pairing-ended-expired.json", .pairingEnded(let reason, _)):
                #expect(reason == .expired)
            case ("pairing-ended-rejected.json", .pairingEnded(let reason, let name)):
                #expect(reason == .rejected)
                #expect(name == "Galaxy Z Fold")
            case ("pairing-ended-approval-expired.json", .pairingEnded(let reason, _)):
                #expect(reason == .approvalExpired)
            case ("pairing-ended-withdrawn.json", .pairingEnded(let reason, _)):
                #expect(reason == .withdrawn)
            case ("pairing-ended-unclaimed.json", .pairingEnded(let reason, _)):
                #expect(reason == .unclaimed)
            case ("pairing-approval.json", .pairingApproval(let request)):
                #expect(request.requestId == "pairreq_8f3a2c1d")
                #expect(request.deviceName == "Galaxy Z Fold")
                #expect(request.browser == "Chrome · Android")
                #expect(request.ingress == .tailscale)
                #expect(request.clientIp == "100.101.102.103")
                #expect(request.confirmCode == "47")
            case ("pairing-approval-contested.json", .pairingApproval(let request)):
                #expect(request.contested)
                #expect(request.ingress == .cloudflare)
            case ("pairing-approval-no-ingress.json", .pairingApproval(let request)):
                #expect(!request.contested)
                #expect(request.ingress == nil)
                #expect(request.confirmCode == "83")
            case ("request-main-send-reply.json", .request(_, _, .mainSend(_, nil, nil, let replyTo))):
                #expect(replyTo == PickyReplyReference(role: .assistant, text: "내일 오후 3시에 회의를 잡았어요."))
            case ("request-main-send-messenger.json", .request(_, let deviceId, .mainSend(_, let contextId, let channel, _))):
                #expect(deviceId == "messenger:telegram")
                #expect(channel == "telegram")
                #expect(contextId.flatMap(PickyRemoteMainAgentAdapter.validatedContextID) == contextId)
                #expect(contextId != nil)
            case ("request-dictation-messenger.json", .request(_, let deviceId, .dictationTranscribe(let filePath, let mime))):
                // A Telegram voice memo: the transcriber opens the OGG file the gateway saved.
                #expect(deviceId == "messenger:telegram")
                #expect(filePath.hasSuffix(".ogg"))
                #expect(mime == "audio/ogg")
            case ("request-main-new.json", .request(_, let deviceId, .mainNew)):
                #expect(deviceId == "messenger:telegram")
            case (let name, .request(_, let deviceId, let request)) where name.hasPrefix("request-"):
                #expect(Self.requestName(request) == name)
                // The gateway asks about the Mac for itself, not for a phone.
                #expect((deviceId == nil) == (request == .macPresence))
            case ("messenger-status-connected.json", .messengerStatus(let status)):
                #expect(status.state == .connected)
                #expect(status.owner?.name == "종학")
                #expect(status.account?.username == "my_picky_bot")
            case ("messenger-status-awaiting-owner.json", .messengerStatus(let status)):
                #expect(status.state == .awaitingOwner)
                #expect(status.candidates.map(\.name) == ["종학", "Someone"])
                #expect(status.candidates[1].username == nil)
            case ("messenger-status-reconnecting.json", .messengerStatus(let status)):
                #expect(status.state == .reconnecting)
                #expect(status.failure?.code == .rateLimited)
                #expect(status.failure?.retryAt != nil)
            case ("messenger-status-failed.json", .messengerStatus(let status)):
                #expect(status.state == .failed)
                #expect(status.failure?.code == .unauthorized)
            case ("messenger-approval.json", .messengerApproval(let channel, let result)):
                #expect(channel == .telegram)
                #expect(result == .wrongCode)
            case ("messenger-owner-link.json", .messengerOwnerLink(let channel, .link(let link))):
                #expect(channel == .telegram)
                #expect(link.url.hasPrefix("https://t.me/my_picky_bot?start=pk_"))
            case ("messenger-owner-link-unavailable.json", .messengerOwnerLink(_, let answer)):
                #expect(answer == .unavailable(.hasOwner))
            case (let name, .remoteLock) where name.hasPrefix("remote-lock-"):
                break // `theLockStateReadsWhoLockedItOrThatTheDetailsAreLost` reads each.
            default:
                Issue.record("\(url.lastPathComponent) decoded into an unexpected case: \(decoded)")
            }
        }
    }

    @Test func everyHubExampleRoundTripsToTheSameJSON() throws {
        let urls = try fixtureURLs(in: "contracts/remote/hub/hub-to-gateway")
        #expect(urls.count >= 13)
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        for url in urls {
            let original = try Data(contentsOf: url)
            let message = try decoder.decode(PickyHubToGatewayMessage.self, from: original)
            let encoded = try PickyRemoteProtocolCodec.encodeHubMessage(message)
            #expect(
                try JSONSerialization.jsonObject(with: encoded) as? NSDictionary
                    == JSONSerialization.jsonObject(with: original) as? NSDictionary,
                "\(url.lastPathComponent) did not round-trip"
            )
        }
    }

    /// An entrance a newer gateway names does not drop the request; the Mac shows it as unknown.
    @Test func aPairingRequestFromAnUnknownEntranceStillShows() throws {
        let json = #"{"type":"gateway.pairing.approval","requestId":"r1","deviceName":"Fold","browser":"Chrome · Android","ingress":"wireguard","clientIp":"10.0.0.2","confirmCode":"12","expiresAt":"2026-12-13T05:05:00.000Z"}"#
        guard case .pairingApproval(let request) = try PickyRemoteProtocolCodec.decodeGatewayMessage(Data(json.utf8)) else {
            Issue.record("not a pairing request")
            return
        }
        #expect(request.ingress == nil)
        #expect(request.deviceName == "Fold")
    }

    /// The hello lists what the app can do only when it can do something; the decision carries the answer.
    @Test func helloFeaturesAndThePairingDecisionAreEncodedForTheGateway() throws {
        let hello = try JSONSerialization.jsonObject(with: PickyRemoteProtocolCodec.encodeHubMessage(
            .hello(protocolVersion: 3, appVersion: "1", macName: "Mac", features: ["pairingApproval"])
        )) as? [String: Any]
        #expect(hello?["features"] as? [String] == ["pairingApproval"])
        let plain = try JSONSerialization.jsonObject(with: PickyRemoteProtocolCodec.encodeHubMessage(
            .hello(protocolVersion: 3, appVersion: "1", macName: "Mac")
        )) as? [String: Any]
        #expect(plain?["features"] == nil)
        let decision = try JSONSerialization.jsonObject(with: PickyRemoteProtocolCodec.encodeHubMessage(
            .pairingDecision(requestId: "pairreq_1", approve: false)
        )) as? [String: Any]
        #expect(decision?["type"] as? String == "hub.pairing.decision")
        #expect(decision?["requestId"] as? String == "pairreq_1")
        #expect(decision?["approve"] as? Bool == false)
    }

    /// A token that is not in BotFather's shape never reaches the Keychain or the gateway.
    @Test func theLockStateReadsWhoLockedItOrThatTheDetailsAreLost() throws {
        func decode(_ name: String) throws -> PickyGatewayToHubMessage {
            let url = try #require(try fixtureURLs(in: "contracts/remote/hub/gateway-to-hub").first { $0.lastPathComponent == name })
            return try PickyRemoteProtocolCodec.decodeGatewayMessage(Data(contentsOf: url))
        }
        guard case .remoteLock(let device) = try decode("remote-lock-device.json"),
              case .remoteLock(let messenger) = try decode("remote-lock-messenger.json"),
              case .remoteLock(let unreadable) = try decode("remote-lock-unreadable.json"),
              case .remoteLock(let off) = try decode("remote-lock-off.json") else {
            Issue.record("a lock example did not decode as gateway.remoteLock")
            return
        }
        #expect(device.locked && device.by == .device(id: "dev_2kq9x", name: "Galaxy Z Fold", ingress: .tailscale, ip: "100.101.4.22"))
        #expect(device.lockedAt != nil)
        #expect(messenger.by == .messenger(channel: "telegram"))
        #expect(unreadable.locked && unreadable.unreadable && unreadable.by == nil && unreadable.lockedAt == nil)
        #expect(!off.locked && !off.unsaved)
        guard case .remoteLock(let unsaved) = try decode("remote-lock-unsaved.json"),
              case .remoteLock(let offUnsaved) = try decode("remote-lock-off-unsaved.json") else {
            Issue.record("an unsaved lock example did not decode")
            return
        }
        #expect(unsaved.locked && unsaved.unsaved)
        #expect(!offUnsaved.locked && offUnsaved.unsaved)
        let release = try JSONSerialization.jsonObject(with: PickyRemoteProtocolCodec.encodeHubMessage(.remoteLockRelease)) as? [String: String]
        #expect(release == ["type": "hub.remoteLock.release"])
    }

    @Test func telegramTokensAreCheckedForTheBotFatherShape() {
        #expect(PickyTelegramBotToken.isPlausible("123456789:AAH-example_token_not_real_000000"))
        #expect(!PickyTelegramBotToken.isPlausible("123456789"))
        #expect(!PickyTelegramBotToken.isPlausible("abc:AAH-example_token_not_real_000000"))
        #expect(!PickyTelegramBotToken.isPlausible("123456789:short"))
        #expect(!PickyTelegramBotToken.isPlausible("123456789:AAH example token with spaces 00"))
    }

    @Test func aContextIdIsKeptOnlyInTheGatewaysShape() {
        let kept = PickyRemoteMainAgentAdapter.remoteContext(transcript: "hi", id: "context-3f2b8c1e-9d4a")
        #expect(kept.id == "context-3f2b8c1e-9d4a")
        let replaced = PickyRemoteMainAgentAdapter.remoteContext(transcript: "hi", id: "../etc/passwd")
        #expect(replaced.id != "../etc/passwd")
        #expect(replaced.id.hasPrefix("context-"))
    }

    /// A messenger the gateway added before this app learned its name is still named in the prompt, not shown as the phone.
    @Test func aMessengerThisAppDoesNotKnowKeepsItsChannelName() throws {
        let message = Data(#"{"type":"gateway.request","requestId":"r1","deviceId":"messenger:line","request":{"type":"main.send","text":"hi","channel":"line"}}"#.utf8)
        guard case .request(_, _, .mainSend(_, _, let channel, _)) = try PickyRemoteProtocolCodec.decodeGatewayMessage(message) else {
            Issue.record("expected a main.send request")
            return
        }
        #expect(channel == "line")
        #expect(PickyRemoteMainAgentAdapter.remoteContext(transcript: "hi", channel: channel).warnings == ["remote=true", "channel=line"])
    }

    @Test func unknownMessageTypesAreRejected() {
        let gateway = Data(#"{"type":"gateway.somethingNew"}"#.utf8)
        #expect(throws: DecodingError.self) { try PickyRemoteProtocolCodec.decodeGatewayMessage(gateway) }
    }

    /// `available: true` carries no reason on the wire, so a stale reason must
    /// not leak back out when the hub re-encodes its own config.
    @Test func dictationAvailabilityDropsTheReasonWhenAvailable() throws {
        let availability = PickyRemoteDictationAvailability(available: true, reason: .macPermission)
        let encoded = try PickyRemoteProtocolCodec.encodeHubMessage(.config(publicUrl: nil, dictation: availability, mainAgentDisplayName: "Picky"))
        let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let dictation = try #require(object["dictation"] as? [String: Any])
        #expect(dictation["available"] as? Bool == true)
        #expect(dictation["reason"] == nil)
        #expect(object["publicUrl"] == nil)
    }

    @Test func aMalformedMainAgentNameDoesNotRejectTheRestOfTheConfig() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let malformed = Data(#"{"type":"hub.config","publicUrl":"https://mac.example","dictation":{"available":true},"mainAgentDisplayName":42}"#.utf8)
        guard case .config(let publicUrl, _, let name) = try decoder.decode(PickyHubToGatewayMessage.self, from: malformed) else {
            Issue.record("expected a config")
            return
        }
        #expect(publicUrl == "https://mac.example")
        #expect(name == nil)

        let encoded = try PickyRemoteProtocolCodec.encodeHubMessage(
            .config(publicUrl: nil, dictation: PickyRemoteDictationAvailability(available: true, reason: nil), mainAgentDisplayName: "  루미 ")
        )
        let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(object["mainAgentDisplayName"] as? String == "루미")
    }

    private static func requestName(_ request: PickyRemoteHubRequest) -> String {
        switch request {
        case .mainSend(_, nil, _, .some): "request-main-send-reply.json"
        case .mainSend(_, nil, _, nil): "request-main-send.json"
        case .mainSend: "request-main-send-messenger.json"
        case .mainAbort: "request-main-abort.json"
        case .mainNew: "request-main-new.json"
        case .mainAnswer: "request-main-answer.json"
        case .dictationTranscribe: "request-dictation.json"
        case .macPresence: "request-mac-presence.json"
        }
    }

    /// The gateway parses this reply with `HubMacPresenceSchema`; the example
    /// is the shape both sides agree on.
    @MainActor @Test func macPresenceAnswersInTheShapeTheGatewayReads() async throws {
        let handler = PickyRemoteHubRequestHandler(
            mainAgent: nil,
            dictation: nil,
            presence: { PickyRemoteMacPresence(idleSeconds: 42.5, locked: false) }
        )
        let response = await handler.handle(requestId: "req-009", request: .macPresence)
        let encoded = try PickyRemoteProtocolCodec.encodeHubMessage(.response(response))
        let example = try #require(try fixtureURLs(in: "contracts/remote/hub/hub-to-gateway")
            .first { $0.lastPathComponent == "response-mac-presence.json" })
        #expect(
            try JSONSerialization.jsonObject(with: encoded) as? NSDictionary
                == JSONSerialization.jsonObject(with: Data(contentsOf: example)) as? NSDictionary
        )
    }
}

struct PickyRemoteAccessSettingsTests {
    /// Settings written before messengers existed keep the web switch as it was and
    /// leave Telegram off, and the token is never part of the file.
    @Test func olderRemoteAccessSettingsLeaveTelegramOffAndNeedNoGatewayForIt() throws {
        let settings = try JSONDecoder().decode(
            PickyRemoteAccessSettings.self,
            from: Data(#"{"enabled":true,"entrance":"cloudflare","port":17640}"#.utf8)
        )
        #expect(settings.enabled)
        #expect(settings.telegram == .defaults)
        #expect(settings.needsGateway)

        var messengerOnly = PickyRemoteAccessSettings.defaults
        messengerOnly.telegram.enabled = true
        #expect(messengerOnly.needsGateway)
        let encoded = String(decoding: try JSONEncoder().encode(messengerOnly), as: UTF8.self)
        #expect(encoded.contains("\"telegram\""))
        #expect(!encoded.lowercased().contains("token"))
        #expect(!PickyRemoteAccessSettings.defaults.needsGateway)
    }

    @Test func settingsFileWithoutRemoteAccessKeepsTheOffDefaults() throws {
        let settings = try JSONDecoder().decode(PickySettings.self, from: Data(#"{}"#.utf8))
        #expect(settings.remoteAccess == .defaults)
        #expect(settings.remoteAccess.enabled == false)
        #expect(settings.remoteAccess.entrance == .tailscale)
        #expect(settings.remoteAccess.port == 17640)
        #expect(settings.remoteAccess.keepAwake == false)
    }

    @Test func unknownEntranceFallsBackInsteadOfFailingTheWholeFile() throws {
        let json = Data(#"{"remoteAccess":{"enabled":true,"entrance":"carrierPigeon","port":70000}}"#.utf8)
        let settings = try JSONDecoder().decode(PickySettings.self, from: json)
        #expect(settings.remoteAccess.enabled)
        #expect(settings.remoteAccess.entrance == .tailscale)
        // An out-of-range port would make the gateway fail to bind.
        #expect(settings.remoteAccess.port == 17640)
    }

    @Test(arguments: [
        ("mac.tailnet-1234.ts.net", "https://mac.tailnet-1234.ts.net"),
        ("https://picky.example.com/", "https://picky.example.com"),
        ("https://picky.example.com:8443/app", "https://picky.example.com:8443/app"),
        ("http://picky.example.com", nil),
        ("   ", nil)
    ])
    func publicURLNormalizationAcceptsWhatPeoplePaste(raw: String, expected: String?) {
        #expect(PickyRemoteAccessSettings.normalizedPublicURL(raw) == expected)
    }

    @Test func entranceDecidesWhereThePhoneConnects() {
        var settings = PickyRemoteAccessSettings(enabled: true, entrance: .tailscale)
        #expect(settings.publicURL(tailscaleHostname: "mac.ts.net") == "https://mac.ts.net")
        #expect(settings.publicURL(tailscaleHostname: nil) == nil)
        settings.entrance = .cloudflare
        settings.cloudflareMode = .custom
        settings.cloudflareURL = "https://picky.example.com/"
        #expect(settings.publicURL(tailscaleHostname: "mac.ts.net") == "https://picky.example.com")
        settings.entrance = .localOnly
        #expect(settings.publicURL(tailscaleHostname: "mac.ts.net") == nil)
    }

    @Test func settingsSavedBeforeTheTemporaryAddressKeepTheTunnelTheUserTyped() throws {
        // Files written before `cloudflareMode` existed: a saved address means
        // the user runs their own tunnel, and must not be swapped for a
        // temporary one that changes on every restart.
        let withAddress = Data(#"{"remoteAccess":{"enabled":true,"entrance":"cloudflare","cloudflareURL":"https://picky.example.com"}}"#.utf8)
        let mine = try JSONDecoder().decode(PickySettings.self, from: withAddress).remoteAccess
        #expect(mine.cloudflareMode == .custom)
        #expect(mine.usesQuickTunnel == false)
        #expect(mine.publicURL(tailscaleHostname: nil, quickTunnelURL: "https://a-b.trycloudflare.com") == "https://picky.example.com")

        let withoutAddress = Data(#"{"remoteAccess":{"enabled":true,"entrance":"cloudflare"}}"#.utf8)
        let fresh = try JSONDecoder().decode(PickySettings.self, from: withoutAddress).remoteAccess
        #expect(fresh.cloudflareMode == .quick)
        #expect(fresh.usesQuickTunnel)
        #expect(fresh.publicURL(tailscaleHostname: nil) == nil)
        #expect(fresh.publicURL(tailscaleHostname: nil, quickTunnelURL: "https://a-b.trycloudflare.com") == "https://a-b.trycloudflare.com")
    }

    @Test func onlyAnEnabledCloudflareEntranceInTemporaryModeNeedsPickysTunnel() {
        #expect(PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .quick).usesQuickTunnel)
        #expect(!PickyRemoteAccessSettings(enabled: false, entrance: .cloudflare, cloudflareMode: .quick).usesQuickTunnel)
        #expect(!PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .custom).usesQuickTunnel)
        #expect(!PickyRemoteAccessSettings(enabled: true, entrance: .tailscale, cloudflareMode: .quick).usesQuickTunnel)
    }
}

struct PickyRemoteOverlayBuilderTests {
    @Test func archivedSessionsNeverAppearTwiceAndGroupsListOnlyKnownMembers() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .group(PickyDockGroup(id: "g1", name: "  ", color: .teal, memberSessionIDs: ["s1", "s1", "gone"]))
        ])
        let overlay = PickyRemoteOverlayBuilder.build(
            activeSessionIDs: ["s1", "s2", "s1"],
            archivedSessionIDs: ["s2", "s3"],
            dockLayout: layout,
            pinnedFolders: ["/a", "/a"],
            recentFolders: ["/b"],
            frequentFolders: ["/c", "/c"]
        )

        #expect(overlay.activeSessionIds == ["s1"])
        #expect(overlay.archivedSessionIds == ["s2", "s3"])
        #expect(overlay.folders == PickyRemoteOverlayFolders(pinned: ["/a"], recent: ["/b"], frequent: ["/c"]))
        let group = try? #require(overlay.groups.first)
        #expect(group?.memberIds == ["s1"])
        #expect(group?.name == "Untitled")
    }

    /// The phone list follows the Mac Dock so rows stay put while replies arrive:
    /// layout entries first (group members contiguous), then Pickles the layout
    /// has not reconciled yet in the registry order.
    @Test func activeSessionsFollowTheDockLayoutOrder() {
        let layout = PickyDockLayout(entries: [
            .session(id: "solo"),
            .group(PickyDockGroup(id: "g1", name: "G", color: .teal, memberSessionIDs: ["m2", "m1"])),
            .session(id: "last")
        ])
        let overlay = PickyRemoteOverlayBuilder.build(
            activeSessionIDs: ["new", "m1", "last", "solo", "m2"],
            archivedSessionIDs: [],
            dockLayout: layout,
            pinnedFolders: [],
            recentFolders: []
        )

        #expect(overlay.activeSessionIds == ["solo", "m2", "m1", "last", "new"])
    }

    /// The phone marks Pickles with a scheduled Cron run like the Mac dock: only
    /// active ones, with the rule left for the phone to word in its language.
    @Test func cronSchedulesGoOutForActivePicklesOnly() throws {
        let runAt = Date(timeIntervalSince1970: 1_793_000_000)
        let once = PickyCronSessionSchedule(id: "redeploy", name: "redeploy", nextRunAt: runAt, scheduleText: "One-time", once: true)
        let daily = PickyCronSessionSchedule(id: "daily", name: "daily", nextRunAt: runAt, scheduleText: "Daily", schedule: "0 9 * * *")
        let overlay = PickyRemoteOverlayBuilder.build(
            activeSessionIDs: ["live"],
            archivedSessionIDs: ["old"],
            dockLayout: PickyDockLayout(entries: [.session(id: "live")]),
            pinnedFolders: [],
            recentFolders: [],
            cronSchedules: ["live": [once, daily], "old": [daily]]
        )

        #expect(Array(overlay.cronSchedules.keys) == ["live"])
        let encoded = try PickyRemoteProtocolCodec.encodeHubMessage(.overlay(overlay))
        let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let runs = try #require((object["cronSchedules"] as? [String: Any])?["live"] as? [[String: Any]])
        #expect(runs.count == 2)
        #expect(runs[0]["once"] as? Bool == true)
        #expect(runs[0]["schedule"] == nil)
        #expect(runs[1]["schedule"] as? String == "0 9 * * *")
        #expect(runs[1]["once"] == nil)
        #expect((runs[0]["nextRunAt"] as? String).flatMap { try? Date($0, strategy: .iso8601) } == runAt)

        let empty = try PickyRemoteProtocolCodec.encodeHubMessage(.overlay(.empty))
        let emptyObject = try #require(try JSONSerialization.jsonObject(with: empty) as? [String: Any])
        #expect(emptyObject["cronSchedules"] == nil)
    }

    /// The gateway validates `hub.overlay` as a whole and drops the message when
    /// any array is too long, so one oversized list would stop every overlay
    /// update to the phone.
    @Test func oversizedListsAreClampedToWhatTheGatewayAccepts() {
        let archived = (0..<(PickyRemoteOverlayBuilder.Limits.archivedSessions + 50)).map { "a\($0)" }
        let active = (0..<(PickyRemoteOverlayBuilder.Limits.activeSessions + 50)).map { "s\($0)" }
        let longName = String(repeating: "n", count: PickyRemoteOverlayBuilder.Limits.groupNameCharacters + 40)
        let groups = (0..<(PickyRemoteOverlayBuilder.Limits.groups + 10)).map { index in
            PickyDockGroup(id: "g\(index)", name: longName, memberSessionIDs: active)
        }
        let folders = (0..<(PickyRemoteOverlayBuilder.Limits.folders + 20)).map { "/tmp/f\($0)" }

        let snapshot = PickyRemoteOverlayBuilder.build(
            activeSessionIDs: active,
            archivedSessionIDs: archived,
            dockLayout: PickyDockLayout(entries: groups.map { PickyDockEntry.group($0) }),
            pinnedFolders: folders,
            recentFolders: folders
        )

        #expect(snapshot.activeSessionIds.count == PickyRemoteOverlayBuilder.Limits.activeSessions)
        #expect(snapshot.archivedSessionIds.count == PickyRemoteOverlayBuilder.Limits.archivedSessions)
        #expect(snapshot.groups.count == PickyRemoteOverlayBuilder.Limits.groups)
        #expect(snapshot.groups.allSatisfy { $0.name.count == PickyRemoteOverlayBuilder.Limits.groupNameCharacters })
        #expect(snapshot.groups.allSatisfy { $0.memberIds.count <= PickyRemoteOverlayBuilder.Limits.groupMembers })
        #expect(snapshot.folders.pinned.count == PickyRemoteOverlayBuilder.Limits.folders)
        #expect(snapshot.folders.recent.count == PickyRemoteOverlayBuilder.Limits.folders)
    }
}

struct PickyRemotePairingTests {
    @Test func qrPayloadPrefersTheGatewayURLAndOtherwiseBuildsOne() {
        #expect(PickyRemotePairingSession.qrPayload(
            publicURL: "https://mac.ts.net",
            code: "K7QM-4XTR",
            gatewayURL: "https://mac.ts.net/#pair=K7QM4XTR"
        ) == "https://mac.ts.net/#pair=K7QM4XTR")
        #expect(PickyRemotePairingSession.qrPayload(
            publicURL: "https://mac.ts.net/",
            code: "k7qm-4xtr",
            gatewayURL: nil
        ) == "https://mac.ts.net/#pair=K7QM4XTR")
        #expect(PickyRemotePairingSession.qrPayload(publicURL: nil, code: "K7QM4XTR", gatewayURL: nil) == nil)
    }

    @Test func codeIsShownInTheShapeThePhoneAccepts() {
        #expect(PickyRemotePairingSession.formatted(code: "k7qm4xtr") == "K7QM-4XTR")
        #expect(PickyRemotePairingSession.formatted(code: "K7QM-4XTR") == "K7QM-4XTR")
        // Anything that is not eight characters is shown as-is rather than
        // silently mangled into a wrong-looking code.
        #expect(PickyRemotePairingSession.formatted(code: "ABC") == "ABC")
    }

    @Test func countdownNeverGoesNegative() {
        let session = PickyRemotePairingSession(code: "K7QM4XTR", expiresAt: Date(timeIntervalSince1970: 100), url: nil)
        #expect(session.secondsRemaining(now: Date(timeIntervalSince1970: 70)) == 30)
        #expect(session.secondsRemaining(now: Date(timeIntervalSince1970: 400)) == 0)
    }
}

struct PickyRemoteTailscaleTests {
    @Test func magicDNSNameLosesTheTrailingDot() {
        let json = Data(#"{"Self":{"DNSName":"mac.tailnet-1234.ts.net."}}"#.utf8)
        #expect(PickyTailscaleParser.magicDNSName(fromStatusJSON: json) == "mac.tailnet-1234.ts.net")
        #expect(PickyTailscaleParser.magicDNSName(fromStatusJSON: Data(#"{}"#.utf8)) == nil)
    }

    @Test func serveStatusReportsWhetherTheLoopbackPortIsPublished() {
        let json = Data(#"""
        {"TCP":{"443":{"HTTPS":true}},"Web":{"mac.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:17640"}}}}}
        """#.utf8)
        let state = PickyTailscaleParser.serveState(fromServeStatusJSON: json)
        #expect(state.isServing)
        #expect(state.port == 17640)
        #expect(PickyTailscaleParser.serveState(fromServeStatusJSON: Data(#"{}"#.utf8)) == (false, nil))
    }

    /// The CLI's own advice (usually a link to enable HTTPS certificates) is
    /// the only thing that lets the user fix this, so it must survive.
    @Test func failureKeepsTheLinkTheCLIPrinted() {
        let message = PickyTailscaleParser.readableFailure(
            stdout: "",
            stderr: """
            Error: HTTPS is not enabled for this tailnet.

            Enable it at https://login.tailscale.com/admin/dns
            """
        )
        #expect(message.contains("https://login.tailscale.com/admin/dns"))
        #expect(!message.contains("\n\n"))
        #expect(!PickyTailscaleParser.readableFailure(stdout: "", stderr: "  ").isEmpty)
    }
}

struct PickyRemoteDictationReadinessTests {
    @Test(arguments: [
        (true, true, SFSpeechRecognizerAuthorizationStatus.authorized, PickyRemoteDictationReadiness.ready),
        (true, false, SFSpeechRecognizerAuthorizationStatus.notDetermined, PickyRemoteDictationReadiness.ready),
        (true, true, SFSpeechRecognizerAuthorizationStatus.notDetermined, PickyRemoteDictationReadiness.needsPermission),
        (true, true, SFSpeechRecognizerAuthorizationStatus.denied, PickyRemoteDictationReadiness.needsPermission),
        (false, false, SFSpeechRecognizerAuthorizationStatus.authorized, PickyRemoteDictationReadiness.serviceNotConfigured)
    ])
    func readinessFollowsTheServiceAndItsPermission(
        isConfigured: Bool,
        requiresPermission: Bool,
        status: SFSpeechRecognizerAuthorizationStatus,
        expected: PickyRemoteDictationReadiness
    ) {
        #expect(PickyRemoteDictationReadiness.evaluate(
            isConfigured: isConfigured,
            requiresSpeechRecognitionPermission: requiresPermission,
            speechAuthorizationStatus: status
        ) == expected)
    }

    /// `notDetermined` must read as "needs permission", never as "ask now":
    /// prompting would raise a dialog on a Mac nobody is sitting at.
    @Test func readinessMapsOntoTheWireAndErrorCodes() {
        #expect(PickyRemoteDictationReadiness.ready.availability == .availableNow)
        #expect(PickyRemoteDictationReadiness.ready.errorCode == nil)
        #expect(PickyRemoteDictationReadiness.needsPermission.availability == .unavailable(.macPermission))
        #expect(PickyRemoteDictationReadiness.needsPermission.errorCode == PickyRemoteHubErrorCode.macPermission)
        #expect(PickyRemoteDictationReadiness.serviceNotConfigured.availability == .unavailable(.macService))
        #expect(PickyRemoteDictationReadiness.unavailable.errorCode == PickyRemoteHubErrorCode.macUnavailable)
    }
}

struct PickyRemoteContextOwnerTests {
    private let baseDate = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func remoteOwnerNeitherSpeaksNorPaintsTheCursor() {
        #expect(PickyContextOwner.remote.isVoiceOwned == false)
        #expect(PickyContextOwner.remote.usesCursorResponsePresentation == false)
    }

    /// The reply to a phone turn belongs on the phone. Registering the owner is
    /// the only thing standing between a remote turn and a desktop bubble.
    @Test func remoteTurnLeavesTheDesktopUntouchedWhenItsReplyArrives() throws {
        let context = PickyRemoteMainAgentAdapter.remoteContext(transcript: "ship it")
        let registered = reduce(PickyInteractionState(), .remoteContextCaptured(context: context))
        #expect(registered.state.contextOwnership[context.id] == .remote)
        #expect(registered.state.output == .idle)
        #expect(registered.effects.isEmpty)

        let replied = reduce(
            registered.state,
            .quickReply(contextID: context.id, text: "done", originSource: .text, replyKind: .main, sessionID: nil, inputID: nil)
        )
        #expect(replied.state.output == .idle)
        #expect(replied.state.lastDisplayMessage == nil)
        #expect(replied.effects.isEmpty)
    }

    /// Same reply shape with no remote registration still shows on the Mac, so
    /// the test above is measuring the owner and not an unrelated no-op.
    @Test func anOrdinaryTextTurnStillShowsItsReply() {
        let replied = reduce(
            PickyInteractionState(),
            .quickReply(contextID: "ctx-text", text: "done", originSource: .text, replyKind: .main, sessionID: nil, inputID: nil)
        )
        #expect(replied.state.lastDisplayMessage?.text == "done")
    }

    @Test func remoteEventSurvivesTheJournalRoundTrip() throws {
        let event = PickyInteractionEvent.remoteContextCaptured(
            context: PickyRemoteMainAgentAdapter.remoteContext(transcript: "ship it")
        )
        let data = try JSONEncoder().encode(event)
        #expect(try JSONDecoder().decode(PickyInteractionEvent.self, from: data) == event)
    }

    private func reduce(_ state: PickyInteractionState, _ event: PickyInteractionEvent) -> PickyInteractionTransition {
        PickyInteractionReducer.reduce(
            state: state,
            envelope: PickyInteractionEnvelope(
                id: UUID(),
                occurredAt: baseDate,
                event: event,
                correlation: PickyInteractionCorrelation(source: .system)
            )
        )
    }
}
