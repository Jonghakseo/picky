//
//  PickySessionViewModel+DockGroupCLI.swift
//  Picky
//
//  CLI group mutation orchestration over the Host's dock layout.
//

import Foundation

@MainActor
extension PickySessionListViewModel {
    func dockGroupsSnapshotForCLI() -> [PickyDockGroupPayload] {
        PickyDockGroupCLIPolicy.snapshot(for: dockLayout)
    }

    /// Applies main-agent group operations as intents to the Host, the same writer the dock's drags and menus use. Each
    /// reports success only once the Host's answer is on screen, which is after it has written the layout.
    func manageDockGroups(_ request: PickyDockGroupManagementRequest) async throws -> [PickyDockGroupPayload] {
        switch request.action {
        case .list:
            break
        case .create:
            let name = try PickyDockGroupCLIPolicy.validatedName(request.name)
            try PickyDockGroupCLIPolicy.validateKnownSessionIDs(
                request.sessionIds,
                activeSessionIDs: sessions.map(\.id),
                archivedSessionIDs: archivedSessions.map(\.id)
            )
            try await dockCoordinator.perform(.createGroup(groupID: UUID().uuidString, name: name, memberSessionIDs: request.sessionIds))
        case .addMembers:
            let group = try PickyDockGroupCLIPolicy.validatedGroup(id: request.groupId, in: dockLayout)
            try PickyDockGroupCLIPolicy.validateKnownSessionIDs(
                request.sessionIds,
                activeSessionIDs: sessions.map(\.id),
                archivedSessionIDs: archivedSessions.map(\.id)
            )
            guard !request.sessionIds.isEmpty else { throw PickyDockGroupManagementError.emptySessionIDs }
            try await dockCoordinator.perform(.addGroupMembers(groupID: group.id, sessionIDs: request.sessionIds))
        case .removeMembers:
            let group = try PickyDockGroupCLIPolicy.validatedGroup(id: request.groupId, in: dockLayout)
            try PickyDockGroupCLIPolicy.validateMembers(request.sessionIds, in: group)
            try await dockCoordinator.perform(.removeGroupMembers(sessionIDs: request.sessionIds))
        case .removeGroup:
            let group = try PickyDockGroupCLIPolicy.validatedGroup(id: request.groupId, in: dockLayout)
            try await dockCoordinator.perform(.removeGroup(groupID: group.id))
        case .archiveGroup:
            let group = try PickyDockGroupCLIPolicy.validatedGroup(id: request.groupId, in: dockLayout)
            beginDockStateMutation()
            defer { endDockStateMutation() }
            // Owner changes are not reversible by a failed layout change. Keep the group until every member has
            // settled; the archived members then keep the group's former slot, where restoring one puts it back.
            for sessionID in group.memberSessionIDs where !archivedSessions.contains(where: { $0.id == sessionID }) {
                try await archiveSessionConfirmed(sessionID: sessionID, mode: request.archiveMode)
            }
            try await dockCoordinator.perform(.removeGroup(groupID: group.id))
        }
        return dockGroupsSnapshotForCLI()
    }
}
