//
//  PickyDockHostTestSupport.swift
//  PickyTests
//
//  Doubles for the two outside parties of the dock layout: the `settings.json` copy the app reads once and
//  mirrors to, and the Host that keeps the layout. The Host's own rules are tested in
//  agentd/src/host/dock-layout-*.test.ts; here a test says what the Host answers and checks what the app sends
//  and draws.
//

import Foundation
@testable import Picky

/// The `settings.json` copy: served once at launch, written to on every Host snapshot.
@MainActor
final class FakeDockLayoutCopyStore: PickyDockLayoutStoring {
    private let copy: PickyDockLayoutCopy
    private(set) var mirroredLayouts: [PickyDockLayout] = []
    private(set) var expandMigrationMarkedDone = false

    init(layout: PickyDockLayout = .empty, needsExpandMigration: Bool = false) {
        copy = PickyDockLayoutCopy(layout: layout, needsExpandMigration: needsExpandMigration)
    }

    func loadCopy() -> PickyDockLayoutCopy { copy }
    func mirror(_ layout: PickyDockLayout) { mirroredLayouts.append(layout) }
    func markExpandMigrationDone() { expandMigrationMarkedDone = true }
}

/// The Host as the app sees it over its one connection. It records the dock commands the app sends and answers them
/// as a test scripts: with the layout the Host would hold afterwards, with a refusal, or not at all.
@MainActor
final class DockHostDouble {
    enum Reply {
        /// The Host applied the command: this is its layout afterwards.
        case layout(PickyDockLayout)
        case reject(code: String, message: String)
        case silence
    }

    enum FoldersReply {
        /// The Host applied the command: these are its lists afterwards.
        case folders(pinned: [String], recent: [String])
        case silence
    }

    private(set) var commands: [PickyCommandEnvelope] = []
    /// The Pickle folder commands the app sent, kept apart from the dock layout ones.
    private(set) var folderCommands: [PickyCommandEnvelope] = []
    private(set) var folderRevision = 0
    private var folderState: (pinned: [String], recent: [String], seeded: Bool) = ([], [], true)
    private var foldersAnswer: (PickyCommandEnvelope) -> FoldersReply = { _ in .silence }
    private(set) var revision = 0
    private(set) var layout: PickyDockLayout
    private(set) var seeded: Bool
    /// Answers a command; by default the Host stays silent.
    var reply: (PickyCommandEnvelope) -> Reply = { _ in .silence }
    private weak var viewModel: PickySessionListViewModel?
    private var nextEventID = 0

    init(layout: PickyDockLayout = .empty, seeded: Bool = true) {
        self.layout = layout
        self.seeded = seeded
    }

    func attach(_ viewModel: PickySessionListViewModel) {
        self.viewModel = viewModel
    }

    /// Routes every command the view model sends through this Host.
    func install(on client: FakePickyAgentClient) {
        client.beforeSend = { [weak self] command in
            await MainActor.run { self?.receive(command) }
        }
    }

    /// The connection came up: the Host sends its layout and its folders before any session frame.
    func connect() {
        viewModel?.apply(.connected)
        sendSnapshot(commandId: nil)
        sendFoldersSnapshot(commandId: nil)
    }

    func setFolders(pinned: [String], recent: [String], seeded: Bool) {
        folderState = (pinned, recent, seeded)
    }

    func reply(folders answer: @escaping (PickyCommandEnvelope) -> FoldersReply) {
        foldersAnswer = answer
    }

    /// The Host's lists changed by themselves (another client recorded a folder).
    func publishFolders(pinned: [String], recent: [String]) {
        folderState = (pinned, recent, true)
        folderRevision += 1
        sendFoldersSnapshot(commandId: nil)
    }

    private func sendFoldersSnapshot(commandId: String?) {
        nextEventID += 1
        viewModel?.apply(.protocolEvent(PickyEventEnvelope(
            id: "folders-host-snapshot-\(nextEventID)",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(),
            event: .pickleFoldersSnapshot(PickyPickleFoldersSnapshot(
                revision: folderRevision, seeded: folderState.seeded, pinned: folderState.pinned, recent: folderState.recent, commandId: commandId
            ))
        )))
    }

    func disconnect() {
        viewModel?.apply(.disconnected)
    }

    /// The Host's layout changed by itself (it appended a new Pickle, another client moved something).
    func publish(_ next: PickyDockLayout) {
        layout = next
        revision += 1
        sendSnapshot(commandId: nil)
    }

    /// The Host answers a command it was sent earlier: its layout afterwards, carrying the command's id.
    func publishEcho(_ next: PickyDockLayout, for command: PickyCommandEnvelope) {
        layout = next
        revision += 1
        sendSnapshot(commandId: command.id)
    }

    /// Called by the client double for every command the app sends.
    func receive(_ command: PickyCommandEnvelope) {
        if Self.folderCommandTypes.contains(command.type) {
            folderCommands.append(command)
            if case .folders(let pinned, let recent) = foldersAnswer(command) {
                folderState = (pinned, recent, true)
                folderRevision += 1
                sendFoldersSnapshot(commandId: command.id)
            }
            return
        }
        guard Self.dockCommandTypes.contains(command.type) else { return }
        commands.append(command)
        switch reply(command) {
        case .layout(let next):
            layout = next
            if command.type == .seedDockLayout { seeded = true }
            revision += 1
            sendSnapshot(commandId: command.id)
        case .reject(let code, let message):
            nextEventID += 1
            viewModel?.apply(.protocolEvent(PickyEventEnvelope(
                id: "dock-host-error-\(nextEventID)",
                protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(),
                event: .error(PickyErrorEvent(code: code, message: message, commandId: command.id))
            )))
        case .silence:
            break
        }
    }

    func commands(ofType type: PickyCommandType) -> [PickyCommandEnvelope] {
        commands.filter { $0.type == type }
    }

    private func sendSnapshot(commandId: String?) {
        nextEventID += 1
        viewModel?.apply(.protocolEvent(PickyEventEnvelope(
            id: "dock-host-snapshot-\(nextEventID)",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(),
            event: .dockLayoutSnapshot(PickyDockLayoutSnapshot(revision: revision, seeded: seeded, layout: layout, commandId: commandId))
        )))
    }

    private static let folderCommandTypes: Set<PickyCommandType> = [
        .seedPickleFolders, .recordPickleFolder, .removeRecentPickleFolder, .pinPickleFolder, .unpinPickleFolder, .reorderPinnedPickleFolders,
    ]

    private static let dockCommandTypes: Set<PickyCommandType> = [
        .seedDockLayout, .createDockGroup, .renameDockGroup, .setDockGroupColor, .setDockGroupCollapsedDefault,
        .removeDockGroup, .addDockGroupMembers, .removeDockGroupMembers, .moveDockSession, .moveDockGroup,
    ]
}

extension PickyDockLayout {
    /// `a`, `G[b,c]`: top to bottom, a group with its members.
    var testShape: [String] {
        entries.map { entry in
            switch entry {
            case .session(let id): id
            case .group(let group): "\(group.id)[\(group.memberSessionIDs.joined(separator: ","))]"
            }
        }
    }
}
