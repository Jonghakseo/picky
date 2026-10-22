//
//  PickyDockMoveAnchors.swift
//  Picky
//
//  Translates the dock's index-based drop targets into the id-anchored moves
//  the Host's layout accepts (docs/multi-platform-plan.md step 2e).
//
//  The HUD resolves a drop to an index measured against the snapshot it was
//  looking at. The Host can change the layout under the HUD (it appends new
//  Pickles), so an index sent over the socket could land in another slot. An
//  anchor names the neighbour instead. The translation happens in layout space,
//  hidden (archived) entries included, because that is the space the drop
//  targets are measured in: it removes the dragged entry from its container,
//  then anchors on the entry now sitting at the requested index.
//
//  The fixtures in `contracts/dock-layout/moves/` pin this against both the
//  Host's anchored moves and the drag preview (`PickyHUDDockRenderPolicy`), so
//  what the user sees while dragging is what the Host does on release.
//

import Foundation

/// Where a session or group lands relative to one sibling. Wire format of the
/// Host's `placement`.
enum PickyDockPlacement: Equatable, Codable {
    case before(anchorID: String)
    case after(anchorID: String)
    case end

    private enum Kind: String, Codable { case before, after, end }
    private enum CodingKeys: String, CodingKey { case kind, anchorId }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .before(let anchorID):
            try container.encode(Kind.before, forKey: .kind)
            try container.encode(anchorID, forKey: .anchorId)
        case .after(let anchorID):
            try container.encode(Kind.after, forKey: .kind)
            try container.encode(anchorID, forKey: .anchorId)
        case .end:
            try container.encode(Kind.end, forKey: .kind)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Kind.self, forKey: .kind) {
        case .before: self = .before(anchorID: try container.decode(String.self, forKey: .anchorId))
        case .after: self = .after(anchorID: try container.decode(String.self, forKey: .anchorId))
        case .end: self = .end
        }
    }
}

/// Where a session goes. At the top level an anchor is a sibling (an ungrouped
/// session's id or a group's id); inside a group it is a member's id.
enum PickyDockSessionDestination: Equatable, Codable {
    case topLevel(PickyDockPlacement)
    case group(id: String, placement: PickyDockPlacement)

    private enum Kind: String, Codable { case topLevel, group }
    private enum CodingKeys: String, CodingKey { case kind, groupId, placement }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .topLevel(let placement):
            try container.encode(Kind.topLevel, forKey: .kind)
            try container.encode(placement, forKey: .placement)
        case .group(let id, let placement):
            try container.encode(Kind.group, forKey: .kind)
            try container.encode(id, forKey: .groupId)
            try container.encode(placement, forKey: .placement)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let placement = try container.decode(PickyDockPlacement.self, forKey: .placement)
        switch try container.decode(Kind.self, forKey: .kind) {
        case .topLevel: self = .topLevel(placement)
        case .group: self = .group(id: try container.decode(String.self, forKey: .groupId), placement: placement)
        }
    }
}

enum PickyDockMoveAnchors {
    /// The anchored form of `PickyDockLayout.move(session:to:)`: the session leaves its container, and `destination`
    /// is the final index among what remains. `nil` when the destination group does not exist.
    static func sessionDestination(
        layout: PickyDockLayout,
        sessionID: String,
        destination: PickyDockContainer
    ) -> PickyDockSessionDestination? {
        switch destination {
        case .topLevel(let index):
            let remaining = layout.entries.compactMap { entry -> String? in
                switch entry {
                case .session(let id): id == sessionID ? nil : id
                case .group(let group): group.id
                }
            }
            return .topLevel(placement(atIndex: index, among: remaining))
        case .group(let groupID, let memberIndex):
            guard let group = layout.group(withID: groupID) else { return nil }
            let remaining = group.memberSessionIDs.filter { $0 != sessionID }
            return .group(id: groupID, placement: placement(atIndex: memberIndex, among: remaining))
        }
    }

    /// The anchored form of `PickyDockLayout.moveGroup(id:toTopLevelIndex:)`. `nil` when the group does not exist.
    static func groupPlacement(
        layout: PickyDockLayout,
        groupID: String,
        toTopLevelIndex target: Int
    ) -> PickyDockPlacement? {
        guard layout.group(withID: groupID) != nil else { return nil }
        let remaining = layout.entries.compactMap { entry -> String? in
            switch entry {
            case .session(let id): id
            case .group(let group): group.id == groupID ? nil : group.id
            }
        }
        return placement(atIndex: target, among: remaining)
    }

    /// Before the entry that now sits at `index` (clamped at the top), or the end when the index is past the last one.
    private static func placement(atIndex index: Int, among remaining: [String]) -> PickyDockPlacement {
        let clamped = max(0, index)
        guard clamped < remaining.count else { return .end }
        return .before(anchorID: remaining[clamped])
    }
}
