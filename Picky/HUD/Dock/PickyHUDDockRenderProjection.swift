//
//  PickyHUDDockRenderProjection.swift
//  Picky
//
//  What the dock rail draws: the persisted projection with the drag in flight
//  laid over it.
//

import Foundation

struct PickyHUDDockRenderProjection: Equatable {
    /// Everything the result depends on.
    struct Inputs: Equatable {
        var layout: PickyDockLayout
        var baseProjection: PickyDockProjection
        var sessions: [PickyHUDDockSession]
        var draggingSessionID: String?
        var pendingDropContainer: PickyDockContainer?
        var draggingGroupID: String?
        var pendingGroupTopLevelIndex: Int?
    }

    let projection: PickyDockProjection
    /// `⌘1`…`⌘9` by session id, the same numbers as `PickyDockProjection.shortcutNumber(forSessionID:)`.
    let shortcutNumbers: [String: Int]

    /// Top-level and expanded-group destinations move the dragged row's clear
    /// placeholder; a dragged group moves as a block. Nothing is persisted
    /// until release.
    static func resolve(_ inputs: Inputs) -> PickyHUDDockRenderProjection {
        let projection = projection(for: inputs)
        var shortcutNumbers: [String: Int] = [:]
        for (index, id) in projection.shortcutSessionIDs.enumerated() where shortcutNumbers[id] == nil {
            guard let number = PickyHUDDockInteractionPolicy.numberShortcutForSessionIndex(index) else { break }
            shortcutNumbers[id] = number
        }
        return PickyHUDDockRenderProjection(projection: projection, shortcutNumbers: shortcutNumbers)
    }

    private static func projection(for inputs: Inputs) -> PickyDockProjection {
        func project(_ preview: PickyDockLayout) -> PickyDockProjection {
            PickyDockProjector.project(layout: preview, visibleSessionIDs: inputs.sessions.map(\.id),
                                       worktrees: inputs.baseProjection.worktrees)
        }
        let layout = inputs.layout
        if let draggingSessionID = inputs.draggingSessionID, let destination = inputs.pendingDropContainer {
            let preview = PickyHUDDockRenderPolicy.sessionPreviewLayout(
                layout: layout,
                draggedSessionID: draggingSessionID,
                destination: destination
            )
            if preview != layout { return project(preview) }
        }
        if let draggingGroupID = inputs.draggingGroupID,
           let target = inputs.pendingGroupTopLevelIndex,
           layout.entries.firstIndex(where: {
               guard case let .group(group) = $0 else { return false }
               return group.id == draggingGroupID
           }) != target {
            let preview = PickyHUDDockRenderPolicy.groupPreviewLayout(
                layout: layout,
                draggedGroupID: draggingGroupID,
                toTopLevelIndex: target
            )
            return project(preview)
        }
        return inputs.baseProjection
    }
}

/// Keeps the last result. One rail body asks for the projection once per row
/// and per group, and with a few hundred archived Pickles still in the layout
/// each answer walks all of them (2026-11 dock drag case in
/// `docs/perf-profiling.md`). The inputs are the key, so an answer can never
/// outlive what it was computed from.
@MainActor
final class PickyHUDDockRenderProjectionCache {
    private var last: (inputs: PickyHUDDockRenderProjection.Inputs, value: PickyHUDDockRenderProjection)?

    func value(for inputs: PickyHUDDockRenderProjection.Inputs) -> PickyHUDDockRenderProjection {
        if let last, last.inputs == inputs {
            // Keep the caller's arrays: comparing an array with itself is free,
            // comparing equal arrays in different buffers walks them.
            self.last?.inputs = inputs
            return last.value
        }
        let value = PickyHUDDockRenderProjection.resolve(inputs)
        last = (inputs, value)
        return value
    }
}
