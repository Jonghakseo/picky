//
//  PickySessionViewModelDockGroupCLITests.swift
//  PickyTests
//
//  The dock's own group flows: a drop, and "delete group and archive its Pickles". The Host keeps the layout and is the only
//  writer: each change here is an intent sent to it, and succeeds only once the Host's answer is on screen, which is after it
//  has written the layout. The CLI's group commands and a Pickle created into a group are the Host's (agentd/src/host).
//

import Foundation
import Testing
@testable import Picky

private final class CLIGroupFakePickyAgentClient: PickyAgentClient {
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>
    /// Every dock command goes to the Host double.
    @MainActor var dockHost: DockHostDouble?

    init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { continuation.yield(.connected) }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "session-1", message: "sent")
    }

    var rejectedSessionID: String?
    private(set) var archivedSessionIDs: [String] = []
    func send(_ command: PickyCommandEnvelope) async throws {
        await MainActor.run { dockHost?.receive(command) }
    }
    func sendAwaitingError(_ command: PickyCommandEnvelope, timeout: TimeInterval, requireAcknowledgement: Bool) async throws -> PickyErrorEvent? {
        if command.sessionId == rejectedSessionID { throw PickyAsyncControlError.outcome(.blocked_cleanup, reason: "cleanup incomplete") }
        if command.type == .setSessionArchived, command.archived == true, let id = command.sessionId { archivedSessionIDs.append(id) }
        return nil
    }
    func disconnect() { continuation.yield(.disconnected) }
}

private final class CLIGroupArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

@MainActor
struct PickySessionViewModelDockGroupCLITests {
    private let events = PickyProjectionEventFixtures()

    private struct Harness {
        let viewModel: PickySessionListViewModel
        let host: DockHostDouble
        let client: CLIGroupFakePickyAgentClient
    }

    private func makeHarness(
        hostLayout: PickyDockLayout,
        archive: Bool = false,
        reply: @escaping (PickyCommandEnvelope) -> DockHostDouble.Reply = { _ in .silence }
    ) -> Harness {
        let client = CLIGroupFakePickyAgentClient()
        let host = DockHostDouble(layout: hostLayout)
        host.reply = reply
        client.dockHost = host
        let viewModel = PickySessionListViewModel(
            client: client,
            notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: CLIGroupArchiveStore(),
            archiveCommitDelayNanoseconds: archive ? 60_000_000_000 : PickyHUDArchiveUndoToastPolicy.durationNanoseconds
        )
        host.attach(viewModel)
        host.connect()
        return Harness(viewModel: viewModel, host: host, client: client)
    }

    private func group(_ id: String, _ name: String, _ members: [String], color: PickyDockGroupColor = .teal) -> PickyDockEntry {
        .group(PickyDockGroup(id: id, name: name, color: color, memberSessionIDs: members, isCollapsed: false))
    }

    /// Bootstraps the dock with one v2 projection snapshot per session, in the order the daemon sends them.
    private func applySessions(_ ids: [String], to viewModel: PickySessionListViewModel) {
        for (index, id) in ids.enumerated() {
            let session = PickyAgentSession(
                id: id,
                title: id.uppercased(),
                status: .running,
                createdAt: Date(timeIntervalSince1970: TimeInterval(1_800_000_000 + index)),
                updatedAt: Date(timeIntervalSince1970: TimeInterval(1_800_000_100 + index)),
                logs: [],
                tools: [],
                artifacts: [],
                changedFiles: []
            )
            viewModel.apply(.protocolEvent(events.snapshotEnvelope(id: "snapshot-group-management-\(id)", session: session)))
        }
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
    }

    @MainActor @Test func dockDropIntoAGroupIsSentAsAnAnchoredMoveAndDrawnFromTheHostsAnswer() async throws {
        let answer = PickyDockLayout(entries: [group("g", "G", ["b", "a"]), .session(id: "c")])
        let h = makeHarness(hostLayout: PickyDockLayout(entries: [.session(id: "a"), group("g", "G", ["b"]), .session(id: "c")])) { _ in .layout(answer) }
        applySessions(["c", "b", "a"], to: h.viewModel)

        h.viewModel.moveSessionInDock(sessionID: "a", to: .group(id: "g", memberIndex: 1))
        try await wait { h.viewModel.dockLayout == answer }

        let move = try #require(h.host.commands(ofType: .moveDockSession).first)
        #expect(move.sessionId == "a")
        #expect(move.destination == .group(id: "g", placement: .end))
        #expect(h.viewModel.dockLayout.testShape == ["g[b,a]", "c"])
    }







    @MainActor @Test func deletingAGroupWithItsPicklesArchivesTheMembersThenRemovesTheGroup() async throws {
        let h = makeHarness(hostLayout: PickyDockLayout(entries: [.session(id: "a"), group("g", "Research", ["b", "c"])]), archive: true) { command in
            // The members keep the group's former slot.
            command.type == .removeDockGroup ? .layout(PickyDockLayout(entries: [.session(id: "a"), .session(id: "b"), .session(id: "c")])) : .silence
        }
        applySessions(["c", "b", "a"], to: h.viewModel)

        try await h.viewModel.archiveDockGroup(id: "g")

        #expect(h.viewModel.sessions.map(\.id) == ["a"])
        #expect(Set(h.viewModel.archivedSessions.map(\.id)) == Set(["b", "c"]))
        #expect(h.host.commands.map(\.type) == [.removeDockGroup])
        #expect(h.viewModel.dockLayout.testShape == ["a", "b", "c"])
    }

    @MainActor @Test func aRefusedGroupRemovalAfterTheArchivesKeepsTheSettledOwnerChangesAndTheGroup() async {
        let h = makeHarness(hostLayout: PickyDockLayout(entries: [.session(id: "a"), group("g", "Research", ["b", "c"])]), archive: true) { _ in
            .reject(code: "dockGroupNotFound", message: "Dock group g does not exist.")
        }
        applySessions(["c", "b", "a"], to: h.viewModel)

        await #expect(throws: PickyDockGroupManagementError.layoutRejected("Dock group g does not exist.")) {
            try await h.viewModel.archiveDockGroup(id: "g")
        }

        #expect(Set(h.viewModel.archivedSessions.map(\.id)) == Set(["b", "c"]))
        #expect(h.viewModel.sessions.map(\.id) == ["a"])
        #expect(h.viewModel.dockLayout.testShape == ["a", "g[b,c]"])
    }

    @MainActor @Test func aMemberArchiveThatFailsSendsNoGroupRemovalAndKeepsTheGroup() async throws {
        let h = makeHarness(hostLayout: PickyDockLayout(entries: [group("g", "Research", ["b", "c"])]), archive: true) { command in
            command.type == .removeDockGroup ? .layout(PickyDockLayout(entries: [.session(id: "b"), .session(id: "c")])) : .silence
        }
        h.client.rejectedSessionID = "c"
        applySessions(["c", "b"], to: h.viewModel)

        await #expect(throws: PickyAsyncControlError.self) {
            try await h.viewModel.archiveDockGroup(id: "g")
        }
        #expect(h.viewModel.archivedSessions.map(\.id) == ["b"])
        #expect(h.viewModel.sessions.map(\.id) == ["c"])
        #expect(h.viewModel.dockLayout.group(withID: "g")?.memberSessionIDs == ["b", "c"])
        #expect(h.client.archivedSessionIDs == ["b"])
        #expect(h.host.commands.isEmpty)

        h.client.rejectedSessionID = nil
        try await h.viewModel.archiveDockGroup(id: "g")
        #expect(h.viewModel.dockLayout.group(withID: "g") == nil)
        #expect(h.client.archivedSessionIDs == ["b", "c"])
        #expect(h.host.commands.map(\.type) == [.removeDockGroup])
    }


    @MainActor @Test func aCommandTheHostNeverAnswersFailsAsUnavailable() async {
        let h = makeHarness(hostLayout: PickyDockLayout(entries: [group("g", "Research", [])]))
        h.viewModel.dockCoordinator.intentEchoTimeout = 0.05
        await #expect(throws: PickyDockGroupManagementError.layoutUnavailable) {
            try await h.viewModel.archiveDockGroup(id: "g")
        }
    }
}

/// Polls until `predicate` holds or the deadline passes; a timeout returns so the caller's `#expect` reports it.
@MainActor
private func wait(until predicate: () -> Bool, deadline: Duration = .milliseconds(1500), poll: Duration = .milliseconds(2)) async throws {
    let start = ContinuousClock.now
    while !predicate() {
        if ContinuousClock.now - start >= deadline { return }
        try await Task.sleep(for: poll)
    }
}
