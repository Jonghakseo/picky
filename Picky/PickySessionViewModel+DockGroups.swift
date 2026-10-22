//
//  PickySessionViewModel+DockGroups.swift
//  Picky
//
//  The dock layout facade the HUD and the CLI call. The Host keeps the layout;
//  `PickyDockLayoutHostCoordinator` owns the conversation with it.
//

import Foundation

extension PickySessionListViewModel {
    /// Clear manual reorder for the dock so sessions fall back to creation
    /// time order. Useful as a "Reset order" menu action and from tests.
    func resetManualSessionOrder() {
        guard !manualOrder.isEmpty else { return }
        manualOrder = []
        manualOrderStore.manualOrder = []
        applyManualOrder()
    }

    /// What the dock draws: the Host's layout plus the drops it has not answered yet (`PickyDockLayoutHostCoordinator`).
    var dockDisplayLayout: PickyDockLayout { dockCoordinator.displayLayout }

    func drainPendingDockGroupAssignments() { dockCoordinator.drainPendingAssignments() }
    func assignSessionToDockGroup(sessionID: String, groupName: String) { dockCoordinator.assign(sessionID: sessionID, to: .groupName(groupName)) }

    /// Assign a newly-created Pickle to an exact dock group. Manual Pickle creation returns its session id before the
    /// Host necessarily knows that session, so the assignment waits until a snapshot shows the Pickle in the layout.
    func assignSessionToDockGroup(sessionID: String, groupID: String) { dockCoordinator.assign(sessionID: sessionID, to: .groupID(groupID)) }

    /// Create a new group at the bottom of the dock (just above the `+` slot). `memberSessionIDs` may include sessions
    /// that already live elsewhere in the layout: the Host takes them from their previous container, in the order given.
    @discardableResult
    func createDockGroup(name: String = "", withMemberIDs memberSessionIDs: [String] = []) -> String {
        dockCoordinator.createGroup(name: name, memberSessionIDs: memberSessionIDs)
    }

    func renameDockGroup(id: String, to name: String) { dockCoordinator.renameGroup(id: id, to: name) }
    func setDockGroupColor(id: String, color: PickyDockGroupColor) { dockCoordinator.setGroupColor(id: id, color: color) }
    func setDockGroupCollapsed(id: String, collapsed: Bool) { dockCoordinator.setGroupCollapsed(id: id, collapsed: collapsed) }
    func moveSessionInDock(sessionID: String, to destination: PickyDockContainer) { dockCoordinator.moveSession(sessionID, to: destination) }
    func moveDockGroup(id: String, toTopLevelIndex target: Int) { dockCoordinator.moveGroup(id, toTopLevelIndex: target) }

    /// Remove a group. When `keepMembers` is true, the members stay where the group was (the "Ungroup" action). When
    /// false, the group's Pickles are archived too ("Delete group + archive pickles"), then the group goes and the
    /// archived members keep its former slot.
    func removeDockGroup(id: String, keepMembers: Bool) {
        if keepMembers {
            dockCoordinator.ungroup(id: id)
        } else {
            Task { @MainActor in
                do {
                    _ = try await self.manageDockGroups(.init(action: .archiveGroup, groupId: id, name: nil, sessionIds: []))
                } catch { self.reportActionFailure(.archiveGroup, error: error) }
            }
        }
    }
}
