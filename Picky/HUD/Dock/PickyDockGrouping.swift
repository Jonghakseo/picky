//
//  PickyDockGrouping.swift
//  Picky
//
//  Render projection and drag-drop resolution for the dock rail.
//
//  The persisted layout model (`PickyDockLayout`, `PickyDockGroup`,
//  `PickyDockEntry`, `PickyDockGroupColor`) lives in
//  `Picky/Sessions/Dock/PickyDockLayout.swift`. This file projects that layout
//  through `visibleSessions` (which agentd authorities own) into the rendered
//  dock tree, and resolves drag-drop targets back onto the layout.
//

import Foundation

/// Logical address of an icon (or icon slot) inside the dock layout.
/// `.topLevel(index)` means "ungrouped slot at top-level position `index`".
/// `.group(id, memberIndex)` means "inside group `id` at member position".
enum PickyDockContainer: Equatable {
    case topLevel(index: Int)
    case group(id: String, memberIndex: Int)
}

// MARK: - Render projection

/// One top-level entry rendered in the dock rail. A group renders as a header
/// row; its visible members follow inline when the group is expanded.
enum PickyDockRenderItem: Equatable {
    case session(id: String)
    case group(PickyDockGroup)

    /// Stable SwiftUI identity. Top-level moves must not replace the view that
    /// owns an in-flight drag or completion animation.
    var stableID: String {
        switch self {
        case .session(let id): "session:\(id)"
        case .group(let group): "group:\(group.id)"
        }
    }
}

/// A drag target in the rendered list. A group header never borrows one of
/// its members' identity or shortcut number.
enum PickyDockSlotTarget: Equatable {
    case session(id: String, container: PickyDockContainer)
    case group(id: String)
}

/// Per-row position record for drag hit-testing. Group headers and every
/// visible session row (top-level or inside an expanded group) own one slot.
struct PickyDockSlot: Equatable {
    let target: PickyDockSlotTarget
    /// 0-based position among rendered rows, headers included.
    let visibleIndex: Int

    var sessionID: String? {
        guard case let .session(id, _) = target else { return nil }
        return id
    }

    var groupID: String? {
        guard case let .group(id) = target else { return nil }
        return id
    }

    var container: PickyDockContainer? {
        guard case let .session(_, container) = target else { return nil }
        return container
    }
}

/// Result of projecting the persisted layout against the currently-visible
/// session universe. Every top-level entry, including an empty group, owns one
/// render item. Rows own slots in rendered order.
struct PickyDockProjection: Equatable {
    var items: [PickyDockRenderItem]
    var slots: [PickyDockSlot]

    /// Visible session rows in rendered order. `⌘1`…`⌘9` map onto this list,
    /// so members of a collapsed group take no number.
    var shortcutSessionIDs: [String] {
        let ids = slots.compactMap(\.sessionID)
        guard !worktrees.isEmpty else { return ids }
        let pending = Set(worktrees.map(\.id))
        return ids.filter { !pending.contains($0) }
    }

    var worktrees: [PickyDockWorktree] = []

    func shortcutNumber(forSessionID sessionID: String) -> Int? {
        guard let index = shortcutSessionIDs.firstIndex(of: sessionID) else { return nil }
        return PickyHUDDockInteractionPolicy.numberShortcutForSessionIndex(index)
    }

    /// Visible member rows of an expanded group, in persisted member order.
    func visibleMemberIDs(inGroup groupID: String) -> [String] {
        slots.compactMap { slot in
            guard case .session(let id, .group(groupID, _)) = slot.target else { return nil }
            return id
        }
    }

    /// The rendered row that represents a session: its own row, or the header
    /// of the collapsed group that hides it.
    func scrollTargetID(forSessionID sessionID: String) -> String? {
        if slots.contains(where: { $0.sessionID == sessionID }) { return "session:\(sessionID)" }
        for item in items {
            guard case .group(let group) = item,
                  group.memberSessionIDs.contains(sessionID)
            else { continue }
            return "group:\(group.id)"
        }
        return nil
    }
}

enum PickyDockProjector {
    /// Build the list plan. A collapsed group contributes only its header; an
    /// expanded group also contributes one row per visible member. Member
    /// containers address the FULL stored member list (including archived
    /// members kept for restore), because `move`/`insertSession` interpret
    /// `memberIndex` against `memberSessionIDs`.
    static func project(
        layout: PickyDockLayout,
        visibleSessionIDs: [String]
    ) -> PickyDockProjection {
        let visibleSet = Set(visibleSessionIDs)
        var items: [PickyDockRenderItem] = []
        var slots: [PickyDockSlot] = []
        var seen: Set<String> = []
        var slotIndex = 0

        for (layoutIndex, entry) in layout.entries.enumerated() {
            switch entry {
            case .session(let id):
                guard visibleSet.contains(id) else { continue }
                items.append(.session(id: id))
                slots.append(PickyDockSlot(
                    target: .session(id: id, container: .topLevel(index: layoutIndex)),
                    visibleIndex: slotIndex
                ))
                seen.insert(id)
                slotIndex += 1
            case .group(let group):
                items.append(.group(group))
                slots.append(PickyDockSlot(target: .group(id: group.id), visibleIndex: slotIndex))
                slotIndex += 1
                for (memberIndex, id) in group.memberSessionIDs.enumerated() where visibleSet.contains(id) {
                    seen.insert(id)
                    guard !group.isCollapsed else { continue }
                    slots.append(PickyDockSlot(
                        target: .session(id: id, container: .group(id: group.id, memberIndex: memberIndex)),
                        visibleIndex: slotIndex
                    ))
                    slotIndex += 1
                }
            }
        }

        // Brand-new sessions not yet reconciled into the layout land at the
        // bottom-end so the visual ordering matches the user expectation.
        for id in visibleSessionIDs where !seen.contains(id) {
            items.append(.session(id: id))
            slots.append(PickyDockSlot(
                target: .session(id: id, container: .topLevel(index: layout.entries.count)),
                visibleIndex: slotIndex
            ))
            slotIndex += 1
        }

        return PickyDockProjection(items: items, slots: slots)
    }

    /// Active Pickles in persisted dock order for the cycle shortcut. Groups
    /// contribute their stored member order, then active Pickles missing from
    /// the layout are appended in the caller's fallback order.
    static func cycleSessionIDs(layout: PickyDockLayout, activeSessionIDs: [String]) -> [String] {
        let activeSet = Set(activeSessionIDs)
        var result: [String] = []
        var seen: Set<String> = []
        func appendIfActive(_ id: String) {
            guard activeSet.contains(id), seen.insert(id).inserted else { return }
            result.append(id)
        }
        for entry in layout.entries {
            switch entry {
            case .session(let id): appendIfActive(id)
            case .group(let group): group.memberSessionIDs.forEach(appendIfActive)
            }
        }
        activeSessionIDs.forEach(appendIfActive)
        return result
    }
}

// MARK: - Drag drop resolution

/// Pure resolver for "where would the dragged Pickle land right now?" given the
/// frozen drag-start geometry. Extracted from the HUD so the drop decision —
/// including the group-edge escape behavior — can be unit-tested without the
/// SwiftUI view.
enum PickyDockDropResolver {
    /// A real (session) drop slot and its measured primary-axis center.
    struct SlotCandidate: Equatable {
        let container: PickyDockContainer
        let center: CGFloat
    }

    /// A top-level insertion boundary between two adjacent rendered entries.
    /// A group block (header plus any expanded members) exposes this boundary
    /// at its outer edge so a Pickle can leave or pass the group.
    struct TopLevelInsertionCandidate: Equatable {
        let topLevelIndex: Int
        let center: CGFloat
    }

    /// A group header row and its center. Dropping here inserts into that
    /// group's members.
    struct EmptyGroupCandidate: Equatable {
        let groupID: String
        /// Full stored member index, translated from the folder's visible
        /// insertion position so archived members keep their relative order.
        let memberIndex: Int
        let center: CGFloat
        /// Exact visible badge half extent on the rail's primary axis. `nil`
        /// retains the resolver fallback for non-rail callers and older tests.
        let halfExtent: CGFloat?
        /// Trailing edge of the whole group block (header and expanded
        /// members). Dragging past the last group escapes only beyond it, so
        /// its member rows stay drop targets. `nil` uses the header's edge.
        let blockTrailingEdge: CGFloat?

        init(
            groupID: String,
            memberIndex: Int = 0,
            center: CGFloat,
            halfExtent: CGFloat? = nil,
            blockTrailingEdge: CGFloat? = nil
        ) {
            self.groupID = groupID
            self.memberIndex = memberIndex
            self.center = center
            self.halfExtent = halfExtent
            self.blockTrailingEdge = blockTrailingEdge
        }
    }

    /// Resolve the prospective drop container for a Pickle dragged to
    /// `cursorAxis` (primary-axis position). Returns nil only when there are
    /// no candidates at all.
    ///
    /// The nearest candidate center wins. Group candidates are bounded to the
    /// rendered folder tile: crossing an edge folder's outer bound creates a
    /// top-level insertion before/after it instead of extending the folder drop
    /// zone infinitely beyond the dock.
    static func resolveDropContainer(
        draggedSessionID: String,
        cursorAxis: CGFloat,
        slotCandidates: [SlotCandidate],
        topLevelInsertionCandidates: [TopLevelInsertionCandidate] = [],
        emptyGroupCandidates: [EmptyGroupCandidate],
        nonEmptyGroupCandidates: [EmptyGroupCandidate] = [],
        layout: PickyDockLayout,
        slotPitch: CGFloat,
        groupDropHalfExtent: CGFloat? = nil,
        visibleSessionIDs: Set<String>
    ) -> PickyDockContainer? {
        // Archived Pickles keep their place in the layout, so the first or last stored entry can be one the dock does
        // not draw. The edges the pointer can reach are the first and last visible entries.
        let visibleEntries = layout.entries.filter { entry in
            guard case .session(let id) = entry else { return true }
            return visibleSessionIDs.contains(id)
        }
        let firstEntry = visibleEntries.first
        let lastEntry = visibleEntries.last
        var nearest: PickyDockContainer?
        var minDistance = CGFloat.infinity
        let groupCandidates = emptyGroupCandidates + nonEmptyGroupCandidates
        let resolvedGroupDropHalfExtent = max(0, groupDropHalfExtent ?? slotPitch * 0.5)
        func halfExtent(for candidate: EmptyGroupCandidate) -> CGFloat {
            max(0, candidate.halfExtent ?? resolvedGroupDropHalfExtent)
        }
        func trailingEdge(of candidate: EmptyGroupCandidate) -> CGFloat {
            max(candidate.center + halfExtent(for: candidate), candidate.blockTrailingEdge ?? -.infinity)
        }

        for candidate in slotCandidates {
            let distance = abs(candidate.center - cursorAxis)
            if distance < minDistance {
                minDistance = distance
                nearest = candidate.container
            }
        }

        for candidate in topLevelInsertionCandidates {
            let distance = abs(candidate.center - cursorAxis)
            if distance < minDistance {
                minDistance = distance
                nearest = .topLevel(index: candidate.topLevelIndex)
            }
        }

        // The visible folder badge is an explicit acceptance surface. Once the
        // pointer is inside it, grouping wins over a nearby linear boundary so
        // the target does not flip at the badge edge.
        var containedGroup: (candidate: EmptyGroupCandidate, distance: CGFloat)?
        for candidate in groupCandidates {
            let distance = abs(candidate.center - cursorAxis)
            guard distance <= halfExtent(for: candidate) else { continue }
            if containedGroup == nil || distance < containedGroup!.distance {
                containedGroup = (candidate, distance)
            }
        }
        if let containedGroup {
            minDistance = containedGroup.distance
            nearest = .group(
                id: containedGroup.candidate.groupID,
                memberIndex: containedGroup.candidate.memberIndex
            )
        }

        // Expanded groups expose member rows; their first/last edges accept an
        // insertion at the group's start/end. Headers are `EmptyGroupCandidate`s.
        if let edgeInsertion = resolveGroupEdgeInsertion(
            draggedSessionID: draggedSessionID,
            cursorAxis: cursorAxis,
            slotCandidates: slotCandidates,
            layout: layout,
            firstEntry: firstEntry,
            lastEntry: lastEntry,
            edgeMargin: slotPitch * 0.4
        ) {
            nearest = edgeInsertion
        }

        let realCenters = slotCandidates.map(\.center)
        let minCenter = realCenters.min()
        let maxCenter = realCenters.max()
        let escapeMargin = slotPitch * 0.6

        switch firstEntry {
        case .group(let group):
            if let candidate = groupCandidates.first(where: { $0.groupID == group.id }),
               cursorAxis < candidate.center - halfExtent(for: candidate) {
                nearest = .topLevel(index: 0)
            } else if groupCandidates.first(where: { $0.groupID == group.id }) == nil,
                      let minCenter,
                      cursorAxis < minCenter - escapeMargin,
                      canEscapePastEdge(firstEntry, draggedSessionID: draggedSessionID) {
                nearest = .topLevel(index: 0)
            }
        case .session, nil:
            if let minCenter,
               cursorAxis < minCenter - escapeMargin,
               canEscapePastEdge(firstEntry, draggedSessionID: draggedSessionID) {
                nearest = .topLevel(index: 0)
            }
        }

        switch lastEntry {
        case .group(let group):
            if let candidate = groupCandidates.first(where: { $0.groupID == group.id }),
               cursorAxis > trailingEdge(of: candidate) {
                nearest = .topLevel(index: layout.entries.count)
            } else if groupCandidates.first(where: { $0.groupID == group.id }) == nil,
                      let maxCenter,
                      cursorAxis > maxCenter + escapeMargin,
                      canEscapePastEdge(lastEntry, draggedSessionID: draggedSessionID) {
                nearest = .topLevel(index: layout.entries.count)
            }
        case .session, nil:
            if let maxCenter,
               cursorAxis > maxCenter + escapeMargin,
               canEscapePastEdge(lastEntry, draggedSessionID: draggedSessionID) {
                nearest = .topLevel(index: layout.entries.count)
            }
        }

        return nearest
    }

    private static func resolveGroupEdgeInsertion(
        draggedSessionID: String,
        cursorAxis: CGFloat,
        slotCandidates: [SlotCandidate],
        layout: PickyDockLayout,
        firstEntry: PickyDockEntry?,
        lastEntry: PickyDockEntry?,
        edgeMargin: CGFloat
    ) -> PickyDockContainer? {
        struct GroupSlot {
            let memberIndex: Int
            let center: CGFloat
        }

        var slotsByGroupID: [String: [GroupSlot]] = [:]
        for candidate in slotCandidates {
            guard case .group(let groupID, let memberIndex) = candidate.container else { continue }
            slotsByGroupID[groupID, default: []].append(.init(
                memberIndex: memberIndex,
                center: candidate.center
            ))
        }

        var best: (container: PickyDockContainer, distance: CGFloat)?
        func consider(_ container: PickyDockContainer, distance: CGFloat) {
            guard distance >= 0 else { return }
            if best == nil || distance < best!.distance {
                best = (container, distance)
            }
        }

        for (groupID, slots) in slotsByGroupID {
            guard let group = layout.group(withID: groupID) else { continue }
            let sorted = slots.sorted { $0.center < $1.center }
            guard let first = sorted.first, let last = sorted.last else { continue }
            let isDraggedMember = group.memberSessionIDs.contains(draggedSessionID)
            let isFirstEntry = isGroup(firstEntry, id: groupID)
            let isLastEntry = isGroup(lastEntry, id: groupID)

            if cursorAxis < first.center,
               cursorAxis >= first.center - edgeMargin || (isFirstEntry && !isDraggedMember) {
                consider(.group(id: groupID, memberIndex: 0), distance: first.center - cursorAxis)
            }

            if cursorAxis > last.center,
               cursorAxis <= last.center + edgeMargin || (isLastEntry && !isDraggedMember) {
                consider(
                    .group(id: groupID, memberIndex: last.memberIndex + 1),
                    distance: cursorAxis - last.center
                )
            }
        }

        return best?.container
    }

    private static func isGroup(_ entry: PickyDockEntry?, id: String) -> Bool {
        guard case .group(let group) = entry else { return false }
        return group.id == id
    }

    /// Whether dragging past `entry` (the first or last dock entry) should
    /// escape to the top level. True when the edge is an ungrouped session, or
    /// when it is a group the dragged Pickle is being extracted from. False
    /// when the edge is a group the dragged Pickle is being dropped into.
    static func canEscapePastEdge(_ entry: PickyDockEntry?, draggedSessionID: String) -> Bool {
        guard let entry else { return true }
        switch entry {
        case .session:
            return true
        case .group(let group):
            return group.memberSessionIDs.contains(draggedSessionID)
        }
    }
}
