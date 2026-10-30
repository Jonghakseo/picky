import Foundation
import Testing
@testable import Picky

/// A phone-run device control `confirm` question is posed as the main agent's question and answered by anyone
/// who answers it: the presenter's routing and the broker's wait, against a fake connection.
@MainActor
struct PickyDeviceControlMainQuestionTests {
    final class FakeAsker: PickyDeviceControlMainQuestionAsking {
        private(set) var asked: [PickyExtensionUiRequest] = []
        private(set) var withdrawn: [String] = []
        var answer: JSONValue?
        private var held: CheckedContinuation<JSONValue, Never>?

        func ask(_ request: PickyExtensionUiRequest) async -> JSONValue {
            asked.append(request)
            if let answer { return answer }
            return await withCheckedContinuation { held = $0 }
        }

        func withdraw(requestID: String) {
            withdrawn.append(requestID)
            held?.resume(returning: PickyDeviceControlMainQuestionBroker.cancelled)
            held = nil
        }
    }

    private func answer(_ value: String) -> JSONValue {
        .object(["value": .object(["decision": .string(value)])])
    }

    private func approval(remote: Bool, timeout: TimeInterval = 110) -> PickyDeviceControlApprovalRequest {
        PickyDeviceControlApprovalRequest(kind: .confirm(label: "Press Sign up"), isRemote: remote, timeout: timeout)
    }

    // MARK: Presenter

    @Test func aPhoneRunApprovalIsAskedAsTheMainAgentsQuestionAndNotInTheLocalPanel() async throws {
        let asker = FakeAsker()
        asker.answer = answer("allow")
        // No local panel exists here: a local ask would be denied, so an allow proves the question went to the connection.
        let presenter = PickyDeviceControlApprovalPresenter(panel: { nil }, mainQuestions: asker)
        let decision = await presenter.requestApproval(approval(remote: true))
        #expect(decision == .allowOnce)
        let request = try #require(asker.asked.first)
        #expect(request.sessionId == "picky" && request.method == "askUserQuestion")
        #expect(request.questions?.first?.options?.map(\.value) == ["allow", "deny"])
    }

    @Test func everyAnswerThePhoneCanGiveMapsToTheMatchingDecision() async throws {
        let cases: [(JSONValue, PickyDeviceControlApprovalDecision)] = [
            (answer("allow"), .allowOnce),
            (answer("deny"), .deny),
            // The removed approval answers are no longer offered, so they are no.
            (answer("allowTask"), .deny),
            (answer("allowAlways"), .deny),
            (PickyDeviceControlMainQuestionBroker.cancelled, .deny),
            (answer("something else"), .deny),
        ]
        for (given, expected) in cases {
            let asker = FakeAsker()
            asker.answer = given
            let presenter = PickyDeviceControlApprovalPresenter(panel: { nil }, mainQuestions: asker)
            #expect(await presenter.requestApproval(approval(remote: true)) == expected)
        }
    }

    @Test func aPhoneRunApprovalWithoutAConnectionIsDenied() async throws {
        let presenter = PickyDeviceControlApprovalPresenter(panel: { nil }, mainQuestions: nil)
        #expect(await presenter.requestApproval(approval(remote: true)) == .deny)
    }

    @Test func aMacRunApprovalNeverGoesToTheMainQuestion() async throws {
        let asker = FakeAsker()
        asker.answer = answer("allow")
        let presenter = PickyDeviceControlApprovalPresenter(panel: { nil }, mainQuestions: asker)
        #expect(await presenter.requestApproval(approval(remote: false)) == .deny)
        #expect(asker.asked.isEmpty)
    }

    @Test func anUnansweredPhoneQuestionIsWithdrawnWhenTheWaitRunsOut() async throws {
        let asker = FakeAsker()
        let presenter = PickyDeviceControlApprovalPresenter(panel: { nil }, mainQuestions: asker)
        let decision = await presenter.requestApproval(approval(remote: true, timeout: 0.05))
        #expect(decision == .deny)
        let id = try #require(asker.asked.first?.id)
        #expect(asker.withdrawn == [id])
    }

    @Test func cancellingTheRunWithdrawsThePhoneQuestion() async throws {
        let asker = FakeAsker()
        let presenter = PickyDeviceControlApprovalPresenter(panel: { nil }, mainQuestions: asker)
        let pending = Task { await presenter.requestApproval(approval(remote: true)) }
        while asker.asked.isEmpty { await Task.yield() }
        presenter.cancelPending()
        #expect(await pending.value == .deny)
        #expect(asker.withdrawn == [asker.asked[0].id])
    }

    // MARK: Broker

    private final class Wire {
        var sent: [PickyCommandEnvelope] = []
        var failing = false
    }

    private func broker(_ wire: Wire) -> PickyDeviceControlMainQuestionBroker {
        PickyDeviceControlMainQuestionBroker(send: { command in
            if wire.failing { throw PickyAgentClientError.disconnected }
            wire.sent.append(command)
        })
    }

    private func question(_ id: String = "q-1") -> PickyExtensionUiRequest {
        PickyDeviceControlApprovalPresenter.request(
            for: approval(remote: true), id: id, sessionId: "picky"
        )
    }

    private func waitForSent(_ wire: Wire, _ count: Int) async {
        while wire.sent.count < count { await Task.yield() }
    }

    @Test func theBrokerSendsTheQuestionAndResumesWithTheAnswerOfThatCommand() async throws {
        let wire = Wire()
        let broker = broker(wire)
        let waiting = Task { await broker.ask(question()) }
        await waitForSent(wire, 1)
        let command = wire.sent[0]
        #expect(command.type == .askMainQuestion && command.request?.id == "q-1")
        #expect(command.id.hasPrefix(PickyDeviceControlMainQuestionBroker.commandIDPrefix))

        // Another command's answer is not ours.
        broker.receive(.init(commandId: "other", requestId: "q-1", value: answer("deny")))
        #expect(broker.pendingCount == 1)
        broker.receive(.init(commandId: command.id, requestId: "q-1", value: answer("allow")))
        #expect(await waiting.value == answer("allow"))
        #expect(broker.pendingCount == 0)
    }

    @Test func withdrawingEndsTheWaitAsCancelledAndTellsTheDaemon() async throws {
        let wire = Wire()
        let broker = broker(wire)
        let waiting = Task { await broker.ask(question()) }
        await waitForSent(wire, 1)
        broker.withdraw(requestID: "q-1")
        #expect(await waiting.value == PickyDeviceControlMainQuestionBroker.cancelled)
        await waitForSent(wire, 2)
        #expect(wire.sent[1].type == .withdrawMainQuestion && wire.sent[1].requestId == "q-1")
        // The daemon's late answer to the withdrawn ask has no listener and changes nothing.
        broker.receive(.init(commandId: wire.sent[0].id, requestId: "q-1", value: answer("allow")))
        #expect(broker.pendingCount == 0)
    }

    @Test func aRefusalALostConnectionOrAFailedSendAllEndTheWaitAsCancelled() async throws {
        let wire = Wire()
        let broker = broker(wire)
        let refused = Task { await broker.ask(question("q-1")) }
        await waitForSent(wire, 1)
        #expect(broker.rejected(commandID: wire.sent[0].id, code: "invalid_command"))
        #expect(await refused.value == PickyDeviceControlMainQuestionBroker.cancelled)
        // An error for a command that is not the broker's is left for others.
        #expect(!broker.rejected(commandID: "cmd-1", code: "invalid_command"))

        let dropped = Task { await broker.ask(question("q-2")) }
        await waitForSent(wire, 2)
        broker.connectionLost()
        #expect(await dropped.value == PickyDeviceControlMainQuestionBroker.cancelled)

        wire.failing = true
        #expect(await broker.ask(question("q-3")) == PickyDeviceControlMainQuestionBroker.cancelled)
        #expect(broker.pendingCount == 0)
    }
}
