//
//  PickyRepositoryQueryBrokerTests.swift
//  PickyTests
//
//  The broker sits between a caller that waits for an answer and a connection that delivers it in parts, or never
//  does: the Host answers neither a cancelled query nor one whose client disconnected. What a caller can rely on:
//  the parts come back in order, and every other way a query can end (an error for its id, a dropped connection,
//  the time limit, the caller's own cancel) ends the wait instead of leaving it hanging.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyRepositoryQueryBrokerTests {
    @MainActor
    private final class Connection {
        var sent: [PickyCommandEnvelope] = []
        var failure: Error?
        lazy var broker = PickyRepositoryQueryBroker(send: { [unowned self] command in
            if let failure = self.failure { throw failure }
            self.sent.append(command)
        })

        var queries: [PickyCommandEnvelope] { sent.filter { $0.type == .queryRepository } }
        var cancels: [PickyCommandEnvelope] { sent.filter { $0.type == .cancelRepositoryQuery } }
    }

    private struct SendRefused: Error {}

    private func part(_ id: String, _ number: Int, final: Bool, body: String, fingerprint: String? = nil) -> PickyRepositoryResultEvent {
        PickyRepositoryResultEvent(commandId: id, part: number, final: final, body: body, fingerprint: fingerprint)
    }

    private func ask(_ connection: Connection, timeout: Duration = .seconds(30)) -> Task<PickyRepositoryRawAnswer, Error> {
        Task { try await connection.broker.ask(cwd: "/work", query: .probe, timeout: timeout) }
    }

    /// Waits for what a Task or a send needs a few turns of the main actor to do.
    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<400 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        Issue.record("condition not met in time")
    }

    private func failure(of task: Task<PickyRepositoryRawAnswer, Error>) async -> Error? {
        if case .failure(let error) = await task.result { return error }
        return nil
    }

    @Test func partsComeBackInOrderWithTheFinalFingerprint() async throws {
        let connection = Connection()
        let task = ask(connection)
        try await eventually { connection.queries.count == 1 }
        let id = try #require(connection.queries.first?.id)
        #expect(connection.queries.first?.cwd == "/work")
        #expect(connection.queries.first?.query == .probe)

        connection.broker.receive(part(id, 1, final: false, body: "B"))
        connection.broker.receive(part(id, 0, final: false, body: "A"))
        connection.broker.receive(part(id, 2, final: true, body: "C", fingerprint: "abc123"))

        let answer = try await task.value
        #expect(answer.parts == ["A", "B", "C"])
        #expect(answer.joined() == "ABC")
        #expect(answer.fingerprint == "abc123")
        #expect(connection.broker.pendingCount == 0)
    }

    @Test func aFinalPartWithAnEarlierPartMissingIsNotAnAnswer() async throws {
        let connection = Connection()
        let task = ask(connection)
        try await eventually { connection.queries.count == 1 }
        let id = try #require(connection.queries.first?.id)
        connection.broker.receive(part(id, 0, final: false, body: "A"))
        connection.broker.receive(part(id, 2, final: true, body: "C", fingerprint: "f"))
        guard case .malformedAnswer = await failure(of: task) as? PickyRepositoryQueryError else {
            Issue.record("expected malformedAnswer")
            return
        }
    }

    @Test func twoQueriesInFlightGetTheirOwnParts() async throws {
        let connection = Connection()
        let first = ask(connection)
        let second = ask(connection)
        try await eventually { connection.queries.count == 2 }
        let ids = connection.queries.map(\.id)

        connection.broker.receive(part(ids[1], 0, final: true, body: "second", fingerprint: "2"))
        connection.broker.receive(part(ids[0], 0, final: true, body: "first", fingerprint: "1"))
        #expect(try await first.value.joined() == "first")
        #expect(try await second.value.joined() == "second")
    }

    @Test func anErrorForTheQueryEndsItAndAnErrorForAnotherCommandIsLeftAlone() async throws {
        let connection = Connection()
        let task = ask(connection)
        try await eventually { connection.queries.count == 1 }
        let id = try #require(connection.queries.first?.id)

        #expect(!connection.broker.rejected(commandID: "someone-elses", code: "invalidCommand", message: "no"))
        #expect(!connection.broker.rejected(commandID: nil, code: "invalidCommand", message: "no"))
        #expect(connection.broker.pendingCount == 1)

        #expect(connection.broker.rejected(commandID: id, code: "repositoryUnavailable", message: "The repository worker stopped."))
        #expect(await failure(of: task) as? PickyRepositoryQueryError == .hostRejected(code: "repositoryUnavailable", message: "The repository worker stopped."))
    }

    @Test func everyCommandItSendsIsRecognisableByItsIdAndALateErrorIsStillItsOwn() async throws {
        let connection = Connection()
        let task = ask(connection, timeout: .milliseconds(40))
        try await eventually { connection.queries.count == 1 }
        let id = try #require(connection.queries.first?.id)
        guard case .timedOut = await failure(of: task) as? PickyRepositoryQueryError else {
            Issue.record("expected timedOut")
            return
        }
        try await eventually { connection.cancels.count == 1 }

        // Queries and cancels carry the prefix the router keys on.
        #expect(connection.sent.allSatisfy { $0.id.hasPrefix(PickyRepositoryQueryBroker.commandIDPrefix) })
        // The Host's refusal arrives after the broker stopped waiting: still the broker's, so nobody else reads it.
        #expect(connection.broker.rejected(commandID: id, code: "repositoryUnavailable", message: "The repository worker stopped."))
        #expect(connection.broker.rejected(commandID: connection.cancels.first?.id, code: "invalidCommand", message: "no"))
        #expect(!connection.broker.rejected(commandID: "cmd-\(UUID().uuidString)", code: "invalidCommand", message: "no"))
    }

    @Test func aDroppedConnectionFailsEveryWaitingQuery() async throws {
        let connection = Connection()
        let first = ask(connection)
        let second = ask(connection)
        try await eventually { connection.queries.count == 2 }

        connection.broker.connectionLost()

        #expect(await failure(of: first) as? PickyRepositoryQueryError == .disconnected)
        #expect(await failure(of: second) as? PickyRepositoryQueryError == .disconnected)
        #expect(connection.broker.pendingCount == 0)
        // Nothing to cancel: the Host forgets a client's queries when its connection ends.
        #expect(connection.cancels.isEmpty)
    }

    @Test func theTimeLimitEndsAQueryTheHostNeverAnswersAndTellsTheHostToStop() async throws {
        let connection = Connection()
        let task = ask(connection, timeout: .milliseconds(40))
        try await eventually { connection.queries.count == 1 }
        let id = try #require(connection.queries.first?.id)

        guard case .timedOut = await failure(of: task) as? PickyRepositoryQueryError else {
            Issue.record("expected timedOut")
            return
        }
        try await eventually { connection.cancels.count == 1 }
        #expect(connection.cancels.first?.commandId == id)
        // A part that arrives after the limit has no listener and is dropped.
        connection.broker.receive(part(id, 0, final: true, body: "late", fingerprint: "f"))
        #expect(connection.broker.pendingCount == 0)
    }

    @Test func aCancelledCallerSendsCancelRepositoryQueryAndIgnoresLateParts() async throws {
        let connection = Connection()
        let task = ask(connection)
        try await eventually { connection.queries.count == 1 }
        let id = try #require(connection.queries.first?.id)

        task.cancel()

        #expect(await failure(of: task) is CancellationError)
        try await eventually { connection.cancels.count == 1 }
        #expect(connection.cancels.first?.commandId == id)
        // The cancel follows the query on the connection, never the other way around.
        #expect(connection.sent.map(\.type) == [.queryRepository, .cancelRepositoryQuery])

        connection.broker.receive(part(id, 0, final: true, body: "late", fingerprint: "f"))
        #expect(connection.broker.pendingCount == 0)
        // The next question is not mistaken for the cancelled one.
        let next = ask(connection)
        try await eventually { connection.queries.count == 2 }
        let nextID = try #require(connection.queries.last?.id)
        connection.broker.receive(part(nextID, 0, final: true, body: "fresh", fingerprint: "f"))
        #expect(try await next.value.joined() == "fresh")
    }

    @Test func aQueryThatCouldNotBeSentFailsRightAway() async throws {
        let connection = Connection()
        connection.failure = SendRefused()
        let task = ask(connection)
        guard case .sendFailed = await failure(of: task) as? PickyRepositoryQueryError else {
            Issue.record("expected sendFailed")
            return
        }
        #expect(connection.broker.pendingCount == 0)
    }

    @Test func aFingerprintOnlyQueryIsAskedAsOne() async throws {
        let connection = Connection()
        let task = Task { try await connection.broker.ask(cwd: "/work", query: .workingTreeSummary(repository: PickyRepositoryFacts(isGitRepository: true, baseRef: nil, baseCommit: nil)), fingerprintOnly: true, timeout: .seconds(30)) }
        try await eventually { connection.queries.count == 1 }
        #expect(connection.queries.first?.fingerprintOnly == true)
        let id = try #require(connection.queries.first?.id)
        connection.broker.receive(part(id, 0, final: true, body: "", fingerprint: "ff"))
        let answer = try await task.value
        #expect(answer.joined().isEmpty)
        #expect(answer.fingerprint == "ff")
    }
}
