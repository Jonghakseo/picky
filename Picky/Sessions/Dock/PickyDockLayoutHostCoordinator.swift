//
//  PickyDockLayoutHostCoordinator.swift
//  Picky
//
//  The app's side of the dock layout. The Host keeps the layout and is the only
//  place its rules run (docs/multi-platform-plan.md step 2e): the app sends an
//  intent and draws the snapshot the Host sends back. Between a drop and the
//  Host's answer the dock shows the drop on top of the latest snapshot, so the
//  old order is never on screen for a frame.
//
//  Nothing here knows about a Mac: it needs a way to send a command, the
//  sessions the app knows, and a place to say "redraw".
//

import Foundation

@MainActor
final class PickyDockLayoutHostCoordinator {
#if compiler(>=6.2)
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}
#endif

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        /// Every session the app knows, active and archived.
        var knownSessions: () -> [(id: String, createdAt: Date)]
        /// The pre-grouping drag order, newest first, which the Host replays onto an empty layout once.
        var legacyManualOrder: () -> [String]
        /// The dock must be drawn again.
        var didChange: () -> Void
        var log: (String) -> Void
    }

    enum PendingGroupAssignment {
        case groupName(String)
        case groupID(String)
    }

    /// One drop that the Host has not answered yet, in the form the Host was sent.
    struct PendingMove: Equatable {
        enum Operation: Equatable {
            case session(id: String, destination: PickyDockSessionDestination)
            case group(id: String, placement: PickyDockPlacement)
        }
        let commandID: String
        let operation: Operation
    }

    /// The app's side of the Host's layout: the snapshot of this connection and the commands waiting for their echo.
    let link = PickyDockLayoutHostLink()
    /// The Host's layout. Until the Host holds the app's layout (it has not been handed over yet) it is the
    /// `settings.json` copy read at launch, so the dock shows what the user had.
    private(set) var layout: PickyDockLayout {
        didSet { environment.didChange() }
    }
    var pendingMoves: [PendingMove] = []
    var pendingAssignments: [String: PendingGroupAssignment] = [:]
    /// How long a drop stays drawn without the Host's answer before the dock goes back to the Host's layout.
    var moveEchoTimeout: TimeInterval = 2
    /// How long a CLI or main-agent group command waits for the Host's answer. It must stay under the daemon's wait for
    /// the app (`requestPickleBridgeFromApp`, 5 s, in `agentd/src/server.ts`), so the CLI gets this answer rather than a
    /// bridge timeout for a change the Host may still apply.
    var intentEchoTimeout: TimeInterval = 3

    private let store: PickyDockLayoutStoring
    private let environment: Environment
    /// The copy as the user last had it, read once. It is what the app hands the Host when the Host holds no layout yet.
    private let seedCopy: PickyDockLayout
    /// Whether the list dock's one-time "expand every group" migration is still owed. The Host applies it with the seed.
    private var needsExpandMigration: Bool
    /// The layout last written to the `settings.json` mirror, so an unchanged snapshot writes nothing.
    private var lastMirrored: PickyDockLayout?
    /// The seed was sent on this connection. A Host that keeps saying "unseeded" cannot make the app resend in a loop.
    private var seedAttemptedOnThisConnection = false
    /// Pickles being moved into a group right now, by the group they are headed to (display only, until the snapshot shows them there).
    private var inFlightAssignments: [String: String] = [:]
    /// Groups a name-based assignment is creating right now, so a second Pickle for the same name joins it.
    private var inFlightGroupsByName: [String: String] = [:]
    /// The last command handed to the connection. Commands go out one after the other in the order they were made, so
    /// the Host applies them in that order too (a rename and the color change after it).
    private var sendTail: Task<Void, Never> = Task {}

    init(store: PickyDockLayoutStoring, environment: Environment) {
        let copy = store.loadCopy()
        self.store = store
        self.environment = environment
        self.seedCopy = copy.layout
        self.needsExpandMigration = copy.needsExpandMigration
        self.layout = copy.needsExpandMigration ? copy.layout.expandingAllGroups() : copy.layout
    }

    // MARK: - Host connection and snapshots

    func connectionStarted() {
        link.connectionStarted()
        seedAttemptedOnThisConnection = false
    }

    /// With no connection the app has no layout writer: drops return to the last snapshot and CLI group commands fail.
    func connectionLost() {
        link.connectionLost()
    }

    /// Draws the Host's layout. Until the Host holds the app's layout, a snapshot says only that it has none, and the
    /// dock keeps showing the copy read at launch.
    func apply(_ snapshot: PickyDockLayoutSnapshot) {
        guard link.receive(snapshot) else { return }
        if snapshot.seeded {
            layout = snapshot.layout
            if lastMirrored != snapshot.layout {
                lastMirrored = snapshot.layout
                store.mirror(snapshot.layout)
            }
        }
        drainPendingAssignments()
        environment.didChange()
        // After the layout is drawn: whoever waited for this command goes on with the Host's layout on screen.
        if let commandID = snapshot.commandId { link.echoed(commandID: commandID) }
    }

    // MARK: - Seeding

    /// Hands the app's layout copy to a Host that holds none yet, once per connection, after membership is known: the
    /// copy plus what only the app knows. `appendOrder` lists every session the copy lacks, active and archived alike,
    /// oldest first so the newest lands last, as the old reconcile appended them.
    func seedIfNeeded() {
        guard link.isLinked, let snapshot = link.snapshot, !snapshot.seeded, !seedAttemptedOnThisConnection else { return }
        seedAttemptedOnThisConnection = true
        let known = seedCopy.allKnownSessionIDs
        let appendOrder = environment.knownSessions()
            .filter { !known.contains($0.id) }
            .sorted { lhs, rhs in lhs.createdAt != rhs.createdAt ? lhs.createdAt < rhs.createdAt : lhs.id < rhs.id }
            .map(\.id)
        let intent = PickyDockLayoutIntent.seed(
            layout: seedCopy,
            expandAllGroups: needsExpandMigration,
            legacyManualOrder: environment.legacyManualOrder(),
            appendOrder: appendOrder
        )
        Task { @MainActor [weak self] in
            guard let self else { return }
            let outcome = await self.send(intent, timeout: 10)
            if outcome == .echoed {
                self.needsExpandMigration = false
                self.store.markExpandMigrationDone()
            } else {
                self.environment.log("dock layout seed not accepted: \(outcome)")
            }
        }
    }

    // MARK: - Intents

    /// Sends an intent whether or not the layout can be changed (the seed is how it becomes changeable).
    func send(_ intent: PickyDockLayoutIntent, timeout: TimeInterval) async -> PickyDockEchoOutcome {
        let command = PickyCommandEnvelope.dockLayout(intent)
        return await link.perform(commandID: command.id, timeout: timeout) { [weak self] in try await self?.orderedSend(command) }
    }

    private func orderedSend(_ command: PickyCommandEnvelope) async throws {
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        try await work.value
    }

    /// Sends an intent and returns once the Host's answer is on screen. Throws when the Host cannot be asked (no
    /// connection, or it holds no layout yet), refused the command, or did not answer in time.
    func perform(_ intent: PickyDockLayoutIntent) async throws {
        guard link.canMutate else { throw PickyDockGroupManagementError.layoutUnavailable }
        switch await send(intent, timeout: intentEchoTimeout) {
        case .echoed:
            return
        case .rejected(_, let message):
            throw PickyDockGroupManagementError.layoutRejected(message)
        case .unavailable, .timedOut:
            throw PickyDockGroupManagementError.layoutUnavailable
        }
    }

    /// A change from the dock's own menus: nothing to wait for on screen, the snapshot redraws it.
    private func submit(_ intent: PickyDockLayoutIntent, label: String) {
        guard link.canMutate else {
            environment.log("dock layout \(label) refused: the Host holds no changeable layout right now")
            return
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            let outcome = await self.send(intent, timeout: 5)
            if outcome != .echoed { self.environment.log("dock layout \(label) not applied: \(outcome)") }
        }
    }

    // MARK: - Display layout

    /// What the dock draws: the Host's layout with the drops it has not answered yet, and the Pickles on their way into a
    /// group, placed where the Host will put them. Presentation only; nothing here is persisted.
    var displayLayout: PickyDockLayout {
        guard !pendingMoves.isEmpty || !pendingAssignments.isEmpty || !inFlightAssignments.isEmpty else { return layout }
        var next = layout
        for move in pendingMoves {
            switch move.operation {
            case .session(let id, let destination):
                next = PickyHUDDockRenderPolicy.placing(sessionID: id, destination: destination, in: next)
            case .group(let id, let placement):
                next = PickyHUDDockRenderPolicy.placing(groupID: id, placement: placement, in: next)
            }
        }
        for (sessionID, assignment) in pendingAssignments {
            guard let groupID = existingGroupID(for: assignment, in: next) else { continue }
            next = placingAtGroupEnd(sessionID: sessionID, groupID: groupID, in: next)
        }
        for (sessionID, groupID) in inFlightAssignments {
            next = placingAtGroupEnd(sessionID: sessionID, groupID: groupID, in: next)
        }
        return next
    }

    private func placingAtGroupEnd(sessionID: String, groupID: String, in layout: PickyDockLayout) -> PickyDockLayout {
        guard let group = layout.group(withID: groupID), !group.memberSessionIDs.contains(sessionID) else { return layout }
        return PickyHUDDockRenderPolicy.placing(sessionID: sessionID, destination: .group(id: groupID, placement: .end), in: layout)
    }

    private func existingGroupID(for assignment: PendingGroupAssignment, in layout: PickyDockLayout) -> String? {
        switch assignment {
        case .groupID(let groupID):
            return layout.group(withID: groupID) == nil ? nil : groupID
        case .groupName(let name):
            return groupID(named: name, in: layout)
        }
    }

    private func groupID(named name: String, in layout: PickyDockLayout) -> String? {
        let target = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !target.isEmpty else { return nil }
        if let existing = layout.groups.first(where: {
            $0.name.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare(target) == .orderedSame
        }) { return existing.id }
        if let creating = inFlightGroupsByName[target.lowercased()], layout.group(withID: creating) != nil { return creating }
        return nil
    }

    // MARK: - Pending group assignments

    func assign(sessionID: String, to assignment: PendingGroupAssignment) {
        pendingAssignments[sessionID] = assignment
        drainPendingAssignments()
        environment.didChange()
    }

    /// Runs whenever the session set changes and whenever a snapshot is applied. A Pickle the Host knows gets its
    /// add-members intent; until a snapshot shows it in the group the dock draws it there (`displayLayout`).
    func drainPendingAssignments() {
        for (sessionID, groupID) in inFlightAssignments where layout.group(withID: groupID)?.memberSessionIDs.contains(sessionID) == true {
            inFlightAssignments.removeValue(forKey: sessionID)
        }
        guard link.canMutate, !pendingAssignments.isEmpty else { return }
        let known = layout.allKnownSessionIDs
        for (sessionID, assignment) in Array(pendingAssignments) where known.contains(sessionID) {
            pendingAssignments.removeValue(forKey: sessionID)
            switch assignment {
            case .groupID(let groupID):
                // The user may delete the target group while the folder picker or child creation is in flight.
                // Keep the Pickle at top level rather than recreating a group the user explicitly removed.
                guard layout.group(withID: groupID) != nil else { continue }
                sendAssignment(sessionID: sessionID, groupID: groupID, intent: .addGroupMembers(groupID: groupID, sessionIDs: [sessionID]))
            case .groupName(let name):
                let target = name.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !target.isEmpty else { continue }
                if let groupID = groupID(named: target, in: layout) ?? inFlightGroupsByName[target.lowercased()] {
                    sendAssignment(sessionID: sessionID, groupID: groupID, intent: .addGroupMembers(groupID: groupID, sessionIDs: [sessionID]))
                } else {
                    let groupID = UUID().uuidString
                    inFlightGroupsByName[target.lowercased()] = groupID
                    sendAssignment(
                        sessionID: sessionID,
                        groupID: groupID,
                        intent: .createGroup(groupID: groupID, name: target, memberSessionIDs: [sessionID]),
                        creatingName: target.lowercased()
                    )
                }
            }
        }
    }

    private func sendAssignment(sessionID: String, groupID: String, intent: PickyDockLayoutIntent, creatingName: String? = nil) {
        inFlightAssignments[sessionID] = groupID
        Task { @MainActor [weak self] in
            guard let self else { return }
            let outcome = await self.send(intent, timeout: 5)
            if let creatingName { self.inFlightGroupsByName.removeValue(forKey: creatingName) }
            self.inFlightAssignments.removeValue(forKey: sessionID)
            if outcome != .echoed { self.environment.log("dock group assignment not applied session=\(sessionID): \(outcome)") }
            self.environment.didChange()
        }
    }

    // MARK: - Dock menus and drags

    /// The id is chosen here so the caller can focus a rename input on the new group; the group appears when the Host answers.
    func createGroup(name: String, memberSessionIDs: [String]) -> String {
        let groupID = UUID().uuidString
        submit(.createGroup(groupID: groupID, name: name, memberSessionIDs: memberSessionIDs), label: "create group")
        return groupID
    }

    func renameGroup(id: String, to name: String) { submit(.renameGroup(groupID: id, name: name), label: "rename group") }
    func setGroupColor(id: String, color: PickyDockGroupColor) { submit(.setGroupColor(groupID: id, colorRaw: color.rawValue), label: "group color") }
    func setGroupCollapsed(id: String, collapsed: Bool) { submit(.setGroupCollapsedDefault(groupID: id, isCollapsed: collapsed), label: "group collapse") }
    func ungroup(id: String) { submit(.removeGroup(groupID: id), label: "remove group") }

    /// The index is turned into the neighbour it names, measured against the layout the user was looking at, and the
    /// drop stays on screen until the Host answers.
    func moveSession(_ sessionID: String, to destination: PickyDockContainer) {
        guard link.canMutate else {
            environment.log("dock layout move refused: the Host holds no changeable layout right now")
            return
        }
        guard let anchored = PickyDockMoveAnchors.sessionDestination(layout: displayLayout, sessionID: sessionID, destination: destination) else { return }
        commit(intent: .moveSession(sessionID: sessionID, destination: anchored), operation: .session(id: sessionID, destination: anchored), label: "move session")
    }

    /// `target` is the post-removal index (0 = top of dock).
    func moveGroup(_ groupID: String, toTopLevelIndex target: Int) {
        guard link.canMutate else {
            environment.log("dock layout group move refused: the Host holds no changeable layout right now")
            return
        }
        guard let placement = PickyDockMoveAnchors.groupPlacement(layout: displayLayout, groupID: groupID, toTopLevelIndex: target) else { return }
        commit(intent: .moveGroup(groupID: groupID, placement: placement), operation: .group(id: groupID, placement: placement), label: "move group")
    }

    /// Sends the move and keeps it drawn until the snapshot carrying its id arrives, a refusal, the end of the
    /// connection, or the timeout. Then the dock shows the Host's latest snapshot, and a failure is logged.
    private func commit(intent: PickyDockLayoutIntent, operation: PendingMove.Operation, label: String) {
        let command = PickyCommandEnvelope.dockLayout(intent)
        pendingMoves.append(PendingMove(commandID: command.id, operation: operation))
        environment.didChange()
        Task { @MainActor [weak self] in
            guard let self else { return }
            let outcome = await self.link.perform(commandID: command.id, timeout: self.moveEchoTimeout) { [weak self] in try await self?.orderedSend(command) }
            self.pendingMoves.removeAll { $0.commandID == command.id }
            if outcome != .echoed { self.environment.log("dock layout \(label) not applied: \(outcome)") }
            self.environment.didChange()
        }
    }
}
