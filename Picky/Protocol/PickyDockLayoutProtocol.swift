//
//  PickyDockLayoutProtocol.swift
//  Picky
//
//  Wire models for the dock layout the Host keeps (docs/multi-platform-plan.md
//  step 2e). The Host answers these commands itself and never forwards them to a
//  daemon. A client opts in by naming `dockLayout` in `registerAppCapabilities`;
//  the Host then sends `dockLayoutSnapshot` before any session frame of the
//  bootstrap and again after every change. The snapshot that answers a command
//  carries its id, followed by the command's `ack`.
//
//  Fixtures: contracts/dock-layout-protocol/*.json. The layout inside them has
//  the format of contracts/dock-layout/.
//

import Foundation

/// The Host's stored layout. `seeded` is false until the app hands over its own
/// copy; an empty layout with `seeded: true` is a dock the user emptied.
/// `commandId` names the command this answers, also when it changed nothing.
nonisolated struct PickyDockLayoutSnapshot: Decodable, Equatable {
    let revision: Int
    let seeded: Bool
    let layout: PickyDockLayout
    let commandId: String?

    init(revision: Int, seeded: Bool, layout: PickyDockLayout, commandId: String? = nil) {
        self.revision = revision
        self.seeded = seeded
        self.layout = layout
        self.commandId = commandId
    }

    private enum CodingKeys: String, CodingKey { case revision, seeded, layout, commandId }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        revision = try container.decode(Int.self, forKey: .revision)
        seeded = try container.decode(Bool.self, forKey: .seeded)
        layout = try container.decode(PickyDockLayout.self, forKey: .layout)
        commandId = try container.decodeIfPresent(String.self, forKey: .commandId)
    }
}

/// What the app asks the Host to do to the layout. Moves name a neighbour, never an index.
enum PickyDockLayoutIntent: Equatable {
    /// Hands the app's copy over once. `appendOrder` is every session the app knows that the copy lacks, in the order
    /// they should join at the bottom; only the app knows creation times.
    case seed(layout: PickyDockLayout, expandAllGroups: Bool, legacyManualOrder: [String], appendOrder: [String])
    /// `colorRaw` is the color the creator showed; nil lets the Host pick one.
    case createGroup(groupID: String, name: String, memberSessionIDs: [String], colorRaw: Int? = nil)
    case renameGroup(groupID: String, name: String)
    case setGroupColor(groupID: String, colorRaw: Int)
    case setGroupCollapsedDefault(groupID: String, isCollapsed: Bool)
    /// The members return to the top level at the group's slot.
    case removeGroup(groupID: String)
    case addGroupMembers(groupID: String, sessionIDs: [String])
    case removeGroupMembers(sessionIDs: [String])
    case moveSession(sessionID: String, destination: PickyDockSessionDestination)
    case moveGroup(groupID: String, placement: PickyDockPlacement)
}

extension PickyCommandEnvelope {
    static func dockLayout(_ intent: PickyDockLayoutIntent, id: String = "cmd-\(UUID().uuidString)") -> PickyCommandEnvelope {
        switch intent {
        case .seed(let layout, let expandAllGroups, let legacyManualOrder, let appendOrder):
            var command = PickyCommandEnvelope(id: id, type: .seedDockLayout)
            command.layout = layout
            command.expandAllGroups = expandAllGroups ? true : nil
            command.legacyManualOrder = legacyManualOrder.isEmpty ? nil : legacyManualOrder
            command.appendOrder = appendOrder.isEmpty ? nil : appendOrder
            return command
        case .createGroup(let groupID, let name, let memberSessionIDs, let colorRaw):
            var command = PickyCommandEnvelope(id: id, type: .createDockGroup, groupId: groupID, name: name)
            command.memberSessionIds = memberSessionIDs.isEmpty ? nil : memberSessionIDs
            command.colorRaw = colorRaw
            return command
        case .renameGroup(let groupID, let name):
            return PickyCommandEnvelope(id: id, type: .renameDockGroup, groupId: groupID, name: name)
        case .setGroupColor(let groupID, let colorRaw):
            var command = PickyCommandEnvelope(id: id, type: .setDockGroupColor, groupId: groupID)
            command.colorRaw = colorRaw
            return command
        case .setGroupCollapsedDefault(let groupID, let isCollapsed):
            var command = PickyCommandEnvelope(id: id, type: .setDockGroupCollapsedDefault, groupId: groupID)
            command.isCollapsed = isCollapsed
            return command
        case .removeGroup(let groupID):
            return PickyCommandEnvelope(id: id, type: .removeDockGroup, groupId: groupID)
        case .addGroupMembers(let groupID, let sessionIDs):
            return PickyCommandEnvelope(id: id, type: .addDockGroupMembers, groupId: groupID, sessionIds: sessionIDs)
        case .removeGroupMembers(let sessionIDs):
            return PickyCommandEnvelope(id: id, type: .removeDockGroupMembers, sessionIds: sessionIDs)
        case .moveSession(let sessionID, let destination):
            var command = PickyCommandEnvelope(id: id, type: .moveDockSession, sessionId: sessionID)
            command.destination = destination
            return command
        case .moveGroup(let groupID, let placement):
            var command = PickyCommandEnvelope(id: id, type: .moveDockGroup, groupId: groupID)
            command.placement = placement
            return command
        }
    }
}
