//
//  PickySessionViewModel+DockGroupCLI.swift
//  Picky
//
//  "Delete group and archive its Pickles" from the dock's own menu. The CLI's group commands are answered by the Host from
//  its layout (`agentd/src/host/session-relay.ts`); this is the HUD's own flow, which also schedules the undo window and the
//  child release for each archived member.
//

import Foundation

extension PickySessionListViewModel {
    /// Archives every member of the group that is not archived yet, each confirmed by its owner, and then removes the group.
    /// Owner changes are not reversible by a failed layout change, so the group is kept until every member has settled; the
    /// archived members then keep the group's former slot, where restoring one puts it back.
    func archiveDockGroup(id groupID: String) async throws {
        guard let group = dockLayout.group(withID: groupID) else { throw PickyDockGroupManagementError.groupNotFound(groupID) }
        beginDockStateMutation()
        defer { endDockStateMutation() }
        for sessionID in group.memberSessionIDs where !archivedSessions.contains(where: { $0.id == sessionID }) {
            try await archiveSessionConfirmed(sessionID: sessionID, mode: nil)
        }
        try await dockCoordinator.perform(.removeGroup(groupID: group.id))
    }
}
