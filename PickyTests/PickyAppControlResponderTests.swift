//
//  PickyAppControlResponderTests.swift
//  PickyTests
//
//  `picky open`, `picky stop`, and `picky main-new` as the app answers them:
//  which of the app's own controls each request reaches, and what the CLI hears.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyAppControlResponderTests {
    /// Records which control a request reached, with the closures answering as the test says.
    @MainActor
    final class Rig {
        var calls: [String] = []
        var pickles: [String: PickyAppControlPickleState] = [:]
        var stopSucceeds = true
        var newConversation: (started: Bool, error: String?) = (true, nil)
        var messengerOperations: [PickyAppControlMessengerOperation] = []
        var messengerResult: Result<PickyAppControlMessengerSnapshot, PickyAppControlFailure> = .success(
            PickyAppControlMessengerSnapshot(channel: "telegram", enabled: false, tokenSaved: false, state: .off)
        )
        private let replies: AsyncStream<PickyCommandEnvelope>
        private let continuation: AsyncStream<PickyCommandEnvelope>.Continuation
        private(set) var responder: PickyAppControlResponder!

        init() {
            (replies, continuation) = AsyncStream.makeStream(of: PickyCommandEnvelope.self)
            responder = PickyAppControlResponder(
                actions: PickyAppControlResponder.Actions(
                    showHub: { [unowned self] in self.calls.append("showHub") },
                    presentDeepLink: { [unowned self] in self.calls.append("deepLink \($0.tab)") },
                    pickleState: { [unowned self] in self.pickles[$0] ?? .missing },
                    focusPickle: { [unowned self] in self.calls.append("focusPickle \($0)") },
                    stopMain: { [unowned self] in
                        self.calls.append("stopMain")
                        return self.stopSucceeds
                    },
                    startNewMainConversation: { [unowned self] in
                        self.calls.append("newMainConversation")
                        return self.newConversation
                    },
                    messenger: { [unowned self] in
                        self.messengerOperations.append($0)
                        return self.messengerResult
                    }
                ),
                send: { [continuation] in continuation.yield($0) }
            )
        }

        func answer(_ action: String, target: String? = nil, messenger: [String: Any]? = nil) async throws -> PickyCommandEnvelope {
            var json: [String: Any] = [
                "id": "event-1", "protocolVersion": "2026-08-25", "timestamp": "2026-11-26T00:00:00.000Z",
                "type": "appControlRequested", "requestId": "app-control-1", "action": action,
            ]
            json["target"] = target
            json["messenger"] = messenger
            return try await answer(JSONSerialization.data(withJSONObject: json))
        }

        func answer(_ event: Data) async throws -> PickyCommandEnvelope {
            let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: event)
            guard case .appControlRequested(let request) = envelope.event else {
                throw CocoaError(.coderReadCorrupt)
            }
            responder.answer(request)
            var iterator = replies.makeAsyncIterator()
            let reply = try #require(await iterator.next())
            #expect(reply.type == .completeAppControl)
            #expect(reply.requestId.map { $0.hasPrefix("app-control-") } == true)
            return reply
        }
    }

    @Test func eachLinkFormOpensWhatItNames() async throws {
        let cases: [(target: String, call: String)] = [
            ("picky://hub", "showHub"),
            ("picky://hub/", "showHub"),
            ("picky://hub/integrations", "deepLink \(PickyDeepLink.Tab.hub(.integrations))"),
            ("picky://settings/accounts", "deepLink \(PickyDeepLink.Tab.settings)"),
            ("picky://inbox/item-1", "deepLink \(PickyDeepLink.Tab.hub(.inbox))"),
            ("picky://meeting/m-1?t=01:30", "deepLink \(PickyDeepLink.Tab.hub(.meetings))"),
            ("picky://panel/messages", "deepLink \(PickyDeepLink.Tab.messages)"),
            ("picky://pickle/session-0f9d3a52", "focusPickle session-0f9d3a52"),
        ]
        for testCase in cases {
            let rig = Rig()
            rig.pickles["session-0f9d3a52"] = .open
            let reply = try await rig.answer("open", target: testCase.target)
            #expect(reply.errorCode == nil, "\(testCase.target)")
            #expect(rig.calls == [testCase.call], "\(testCase.target)")
        }
    }

    @Test func aPickleThatIsArchivedOrGoneIsNotOpened() async throws {
        let archived = Rig()
        archived.pickles["session-1"] = .archived
        let archivedReply = try await archived.answer("open", target: "picky://pickle/session-1")
        #expect(archivedReply.errorCode == "APP_CONTROL_PICKLE_ARCHIVED")
        #expect(archivedReply.errorMessage?.contains("picky pickle-unarchive session-1") == true)
        #expect(archived.calls.isEmpty)

        let missing = Rig()
        let missingReply = try await missing.answer("open", target: "picky://pickle/session-1")
        #expect(missingReply.errorCode == "APP_CONTROL_TARGET_NOT_FOUND")
        #expect(missing.calls.isEmpty)
    }

    @Test func aLinkPickyDoesNotKnowIsRefusedWithTheFormsItTakes() async throws {
        for target in ["https://picky.day", "picky://hub/nowhere", "picky://settings/nowhere", "picky://pickle", "not a link"] {
            let rig = Rig()
            let reply = try await rig.answer("open", target: target)
            #expect(reply.errorCode == "APP_CONTROL_TARGET_UNKNOWN", "\(target)")
            #expect(reply.errorMessage?.contains("picky://pickle/<session id>") == true, "\(target)")
            #expect(rig.calls.isEmpty, "\(target)")
        }
    }

    /// A newer daemon may ask for something this app cannot do: it hears so instead of waiting 20 seconds.
    @Test func anActionThisAppDoesNotKnowIsAnsweredAndDoesNothing() async throws {
        let rig = Rig()
        let reply = try await rig.answer("rearrangeDesk")
        #expect(reply.errorCode == "APP_CONTROL_ACTION_UNKNOWN")
        #expect(rig.calls.isEmpty)
    }

    @Test func stopAndNewConversationRunTheirControlsAndReportAFailure() async throws {
        let rig = Rig()
        #expect(try await rig.answer("stopMain").errorCode == nil)
        #expect(try await rig.answer("newMainConversation").errorCode == nil)
        #expect(rig.calls == ["stopMain", "newMainConversation"])

        rig.stopSucceeds = false
        rig.newConversation = (false, "The daemon is not connected.")
        let stopReply = try await rig.answer("stopMain")
        #expect(stopReply.errorCode == "APP_CONTROL_FAILED")
        #expect(stopReply.errorMessage?.isEmpty == false)
        let newReply = try await rig.answer("newMainConversation")
        #expect(newReply.errorCode == "APP_CONTROL_FAILED")
        #expect(newReply.errorMessage == "The daemon is not connected.")
    }

    /// `picky telegram-connect`: the request the daemon sends and the answer the app gives are the shared fixtures.
    @Test func aMessengerActionAnswersWithTheChannelsSnapshotInTheFixturesShape() async throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        func fixture(_ name: String) throws -> Data { try Data(contentsOf: #require(urls.first { $0.lastPathComponent == name })) }
        let expected = try #require(
            JSONSerialization.jsonObject(with: fixture("complete-app-control-messenger.request.json")) as? [String: Any]
        )
        let rig = Rig()
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyCommandEnvelope.self, from: fixture("complete-app-control-messenger.request.json"))
        rig.messengerResult = .success(try #require(decoded.messenger))

        let reply = try await rig.answer(fixture("app-control-requested-messenger-connect.event.json"))
        #expect(rig.messengerOperations == [.connect(token: nil, fromClipboard: true, openLinkOnMac: true)])
        #expect(reply.requestId == expected["requestId"] as? String)
        #expect(reply.errorCode == nil)
        let encoded = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder.pickyAgentProtocolEncoder().encode(reply)) as? [String: Any]
        )
        #expect((encoded["messenger"] as? NSDictionary) == (expected["messenger"] as? NSDictionary))
    }

    @Test func eachMessengerActionReachesTheChannelAndABadRequestIsRefusedWithoutIt() async throws {
        let rig = Rig()
        _ = try await rig.answer("messengerStatus", messenger: ["channel": "telegram"])
        _ = try await rig.answer("messengerConnect", messenger: ["channel": "telegram", "token": "123:abc"])
        _ = try await rig.answer("messengerOwnerLink", messenger: ["channel": "telegram"])
        _ = try await rig.answer("messengerOff", messenger: ["channel": "telegram"])
        #expect(rig.messengerOperations == [.status, .connect(token: "123:abc", fromClipboard: false), .ownerLink(), .off])
        // `--open-here`: the link opens in Telegram on this Mac as well as in the Hub.
        _ = try await rig.answer("messengerOwnerLink", messenger: ["channel": "telegram", "openLinkOnMac": true])
        #expect(rig.messengerOperations.last == .ownerLink(openLinkOnMac: true))
        rig.messengerOperations.removeLast()

        let both = try await rig.answer("messengerConnect", messenger: ["channel": "telegram", "token": "123:abc", "tokenFromClipboard": true])
        #expect(both.errorCode == "MESSENGER_TOKEN_SOURCE")
        #expect(both.errorMessage?.contains("123:abc") == false)
        #expect(try await rig.answer("messengerStatus", messenger: ["channel": "slack"]).errorCode == "MESSENGER_CHANNEL_UNKNOWN")
        #expect(try await rig.answer("messengerStatus").errorCode == "APP_CONTROL_MESSENGER_REQUIRED")
        #expect(rig.messengerOperations.count == 4)

        rig.messengerResult = .failure(PickyAppControlFailure(code: "MESSENGER_NOT_CONFIRMED", message: "The user did not turn Telegram on."))
        let declined = try await rig.answer("messengerConnect", messenger: ["channel": "telegram", "tokenFromClipboard": true])
        #expect(declined.errorCode == "MESSENGER_NOT_CONFIRMED")
        #expect(declined.messenger == nil)
    }
}
