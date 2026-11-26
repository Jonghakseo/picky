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
                    }
                ),
                send: { [continuation] in continuation.yield($0) }
            )
        }

        func answer(_ action: String, target: String? = nil) async throws -> PickyCommandEnvelope {
            var json: [String: Any] = [
                "id": "event-1", "protocolVersion": "2026-08-25", "timestamp": "2026-11-26T00:00:00.000Z",
                "type": "appControlRequested", "requestId": "app-control-1", "action": action,
            ]
            json["target"] = target
            let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
                .decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: json))
            guard case .appControlRequested(let request) = envelope.event else {
                throw CocoaError(.coderReadCorrupt)
            }
            responder.answer(request)
            var iterator = replies.makeAsyncIterator()
            let reply = try #require(await iterator.next())
            #expect(reply.type == .completeAppControl)
            #expect(reply.requestId == "app-control-1")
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
}
